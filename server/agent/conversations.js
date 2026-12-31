/**
 * «محادثات مساعد» — the administrators' view of every conversation with
 * Mosaed: who was written to, who answered, what was said, and who opened Qodo
 * or the app that day. Administrators only.
 *
 * Sources: the chat inside Qodo, Telegram and the in-app panel (this
 * database), and the standalone «مساعد» app (its own database, over the signed
 * bridge). When the app cannot be reached the rest is still shown and the
 * answer says so — a gap must never read as "nobody answered".
 *
 * Every read is written to the chat's append-only audit log BEFORE anything is
 * returned; if that cannot be written, nothing is.
 */

import { find, findOne } from '../store.js';
import { isActiveUser } from '../../shared/permissions.js';
import { DEFAULT_ORGANIZATION_ID, organizationOf } from '../../shared/organization.js';
import { DEPARTMENTS, getDepartment } from '../../shared/departments.js';
import { chatUser } from '../chat/adapters/qodo.js';
import { OVERSIGHT_BRIDGE_AUDIENCE, signBridgeRequest } from '../chat/bridge.js';
import { cairoDay } from '../chat/oversight.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAME_SEND_MS = 3 * 60_000;
const LIST_AUDIT_EVERY_MS = 10 * 60_000;
export const PERIODS = [1, 7, 30];

const problem = (code, status) => Object.assign(new Error(code), { code, status });
const emailOf = (value) => String(value || '').trim().toLowerCase();
const validDay = (day) => DAY.test(String(day || '')) && !Number.isNaN(Date.parse(`${day}T12:00:00Z`)) && new Date(`${day}T12:00:00Z`).toISOString().startsWith(day);

function shiftDay(day, delta) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/**
 * One line per message. What Mosaed sends on its own goes to Qodo, the app and
 * Telegram at once: the same words to the same person within three minutes from
 * different places are one message that arrived in several.
 */
export function mergeMessages(list) {
  const merged = [];
  const recent = new Map();
  for (const { source, ...message } of [...list].sort((a, b) => a.at.localeCompare(b.at))) {
    const key = `${message.userId}|${message.text.replace(/\s+/g, ' ').trim().slice(0, 150)}`;
    const twin = message.pushed && message.text ? recent.get(key) : null;
    if (twin && !twin.sources.includes(source) && Date.parse(message.at) - Date.parse(twin.at) <= SAME_SEND_MS) {
      twin.sources.push(source);
      if (message.read !== null) twin.read = Boolean(twin.read || message.read);
      twin.checkin ??= message.checkin;
      twin.cards ||= message.cards;
      if (!twin.files.length) twin.files = message.files;
      continue;
    }
    const entry = { ...message, sources: [source] };
    merged.push(entry);
    if (message.pushed) recent.set(key, entry);
  }
  return merged;
}

/** A person's day in a few facts, from their merged messages. */
export function summarise(messages) {
  const pushed = messages.filter((message) => message.pushed);
  const theirs = messages.filter((message) => message.fromPerson);
  const last = messages.at(-1);
  const words = theirs.filter((message) => !message.deleted).at(-1);
  const at = (kind) => pushed.find((message) => message.checkin === kind)?.at ?? null;
  const reads = pushed.map((message) => message.read).filter((read) => read !== null);
  return {
    messages: messages.length,
    sent: pushed.length,
    wrote: theirs.length,
    morningAt: at('morning'),
    eveningAt: at('evening'),
    // Unknown (null) when everything went where reading is not reported.
    read: reads.length ? reads.some(Boolean) : null,
    replied: Boolean(pushed.length && theirs.some((message) => message.at > pushed[0].at)),
    sources: [...new Set(messages.flatMap((message) => message.sources))],
    last: last ? { at: last.at, fromPerson: last.fromPerson, text: (last.text || last.cards || last.files[0] || '').slice(0, 160), template: last.template, deleted: last.deleted } : null,
    // What they last said themselves, even when Mosaed spoke after it.
    said: words ? { at: words.at, text: (words.text || words.files[0] || '').slice(0, 160), voice: Boolean(words.voice) } : null,
  };
}

/**
 * Whether someone opened an app that day: true / false, or null when it was
 * not being recorded for the whole of that day.
 */
function presenceOf(record, row, day) {
  if (row) return { opened: true, first: row.first, last: row.last };
  return { opened: record?.since && day > record.since ? false : null, first: null, last: null };
}

export function createConversations({ chat, fetchImpl = globalThis.fetch, env = process.env, log = console, clock = () => new Date() }) {
  const listed = new Map();

  function admit(viewer) {
    if (!isActiveUser(viewer) || viewer.role !== 'admin') throw problem('forbidden', 403);
    if (!chat?.db?.isAvailable?.()) throw problem('chat_storage_unavailable', 503);
    return chatUser(viewer);
  }

  /** The standalone app's side. Never throws: { status: 'ok' | 'off' | 'error', … }. */
  async function fromApp(viewer, payload) {
    // The app is one organisation's; nobody else's administrators may read it.
    if (!env.CHAT_STANDALONE_URL || !env.SSO_SECRET || !viewer.email || organizationOf(viewer) !== DEFAULT_ORGANIZATION_ID) return { status: 'off' };
    try {
      const request = await signBridgeRequest(env.SSO_SECRET, { audience: OVERSIGHT_BRIDGE_AUDIENCE, email: viewer.email, payload });
      const response = await fetchImpl(new URL('/api/chat/bridge/oversight', env.CHAT_STANDALONE_URL), { method: 'POST', headers: request.headers, body: request.body, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { status: 'ok', ...(await response.json()) };
    } catch (error) {
      log.warn('[conversations] the app did not answer —', error?.message);
      return { status: 'error' };
    }
  }

  async function day(viewer, { day: asked, department } = {}) {
    const identity = admit(viewer);
    const today = cairoDay(clock());
    const date = validDay(asked) && asked <= today ? asked : today;
    const scope = DEPARTMENTS.some((entry) => entry.id === department) ? department : null;

    // The list shows a line of each conversation, so opening it is logged too — once per ten minutes, not per refresh.
    const key = `${viewer.id}|${date}`;
    if (clock().getTime() - (listed.get(key) ?? 0) > LIST_AUDIT_EVERY_MS) {
      await chat.service.audit(identity, 'assistant.day_read', { meta: { day: date } });
      if (listed.size > 1000) listed.clear();
      listed.set(key, clock().getTime());
    }

    const orgId = identity.orgId;
    const [users, own, presence, telegramSince, app] = await Promise.all([
      find('users', (user) => organizationOf(user) === orgId && isActiveUser(user)),
      chat.oversight.messages({ orgId, from: date, to: date, source: 'qodo', limit: 20_000, textLimit: 200 }),
      chat.oversight.presence({ orgId, day: date }),
      chat.oversight.channelSince(orgId, 'telegram'),
      fromApp(viewer, { op: 'day', day: date }),
    ]);

    const byEmail = new Map(users.filter((user) => user.email).map((user) => [emailOf(user.email), user.id]));
    const unlinked = new Map();
    const messages = [...own.messages];
    for (const { email, name, ...message } of app.messages ?? []) {
      const userId = byEmail.get(emailOf(email));
      if (userId) messages.push({ ...message, userId });
      else unlinked.set(emailOf(email), name || email);
    }
    const perPerson = new Map();
    for (const message of mergeMessages(messages)) {
      if (!perPerson.has(message.userId)) perPerson.set(message.userId, []);
      perPerson.get(message.userId).push(message);
    }
    const inQodo = new Map(presence.people.map((row) => [row.userId, row]));
    const inApp = new Map((app.presence?.people ?? []).map((row) => [byEmail.get(emailOf(row.email)), row]));

    const people = users
      .filter((user) => !scope || user.department === scope)
      .map((user) => ({
        id: user.id,
        name: user.name,
        title: user.title ?? '',
        department: getDepartment(user.department)?.ar ?? user.department ?? '',
        qodo: presenceOf(presence, inQodo.get(user.id), date),
        app: presenceOf(app.presence, inApp.get(user.id), date),
        ...summarise(perPerson.get(user.id) ?? []),
      }))
      // Waiting for an answer first, then whoever spoke last.
      .sort((a, b) => Number(b.sent > 0 && !b.replied) - Number(a.sent > 0 && !a.replied) || String(b.last?.at ?? '').localeCompare(String(a.last?.at ?? '')) || a.name.localeCompare(b.name, 'ar'));

    const count = (test) => people.filter(test).length;
    const known = (field) => people.some((person) => person[field].opened !== null);
    return {
      day: date,
      today,
      department: scope,
      departments: DEPARTMENTS.map(({ id, ar, en }) => ({ id, ar, en })),
      people,
      totals: {
        people: people.length,
        sent: count((person) => person.sent > 0),
        replied: count((person) => person.replied),
        waiting: count((person) => person.sent > 0 && !person.replied),
        wrote: count((person) => person.wrote > 0),
        openedQodo: known('qodo') ? count((person) => person.qodo.opened) : null,
        openedApp: known('app') ? count((person) => person.app.opened) : null,
      },
      appStatus: app.status,
      telegramSince,
      presenceSince: presence.since,
      truncated: Boolean(own.truncated || app.truncated),
      unlinked: scope ? [] : [...unlinked.values()],
    };
  }

  async function thread(viewer, userId, { day: asked, days } = {}) {
    const identity = admit(viewer);
    const person = await findOne('users', (user) => user.id === userId && organizationOf(user) === identity.orgId);
    if (!person) throw problem('not_found', 404);
    const today = cairoDay(clock());
    const to = validDay(asked) && asked <= today ? asked : today;
    const span = PERIODS.includes(Number(days)) ? Number(days) : 1;
    const from = shiftDay(to, 1 - span);

    await chat.service.audit(identity, 'assistant.thread_read', { targetId: person.id, meta: { from, to } });

    const [own, app, reads] = await Promise.all([
      chat.oversight.messages({ orgId: identity.orgId, from, to, userId: person.id, source: 'qodo' }),
      person.email ? fromApp(viewer, { op: 'thread', email: person.email, from, to }) : { status: 'off' },
      chat.db.rows(
        `SELECT actor_id, max(created_at) AS at FROM qodo_chat.audit
          WHERE org_id = $1 AND action = 'assistant.thread_read' AND target_id = $2 GROUP BY actor_id ORDER BY at DESC LIMIT 10`,
        [identity.orgId, person.id]
      ),
    ]);
    const readers = new Set(reads.map((row) => row.actor_id));
    const names = new Map((await find('users', (user) => readers.has(user.id))).map((user) => [user.id, user.name]));
    return {
      person: { id: person.id, name: person.name, title: person.title ?? '', department: getDepartment(person.department)?.ar ?? '' },
      from,
      to,
      days: span,
      messages: mergeMessages([...own.messages, ...(app.messages ?? []).map(({ email: _email, name: _name, ...message }) => ({ ...message, userId: person.id }))]).map(({ userId: _id, ...message }) => message),
      truncated: Boolean(own.truncated || app.truncated),
      appStatus: app.status,
      readers: reads.map((row) => ({ name: names.get(row.actor_id) ?? row.actor_id, at: new Date(row.at).toISOString() })),
    };
  }

  return { day, thread };
}
