/**
 * The daily check-in: Qodo asks each person for their plan a few minutes after
 * their first fingerprint punch, records it, and asks how it went at the end
 * of their day.
 *
 *   punch ──(+5 min)──▶ morning message ──▶ person replies ──▶ plan recorded
 *         ──(+7.5 h, or they leave after 6 h, or their own time)──▶ evening
 *         message ──▶ person replies ──▶ updates recorded, day closed
 *   next morning: anything unfinished is carried over and asked about.
 *
 * Messages go out as Qodo Assistant in the person's private assistant chat
 * (push notification included); replies are answered by the Qodo agent
 * (./chatAgent.js), which records the plan and the updates with the check-in
 * tools (./checkinTools.js).
 *
 * Who: people whose HR file is linked to their workspace account (explicit
 * link or company e-mail) and whose fingerprint code matches that file.
 *
 *   AGENT_CHECKINS                off (default) | on | a pilot list of e-mails,
 *                                 user ids, department or sub-team ids
 *   AGENT_CHECKIN_DELAY_MIN       minutes after the first punch (default 5)
 *   AGENT_CHECKIN_MORNING_WINDOW_MIN  no morning message later than this after
 *                                 the first punch (default 120)
 *   AGENT_CHECKIN_EVENING_AFTER_MIN   evening message this long after the first
 *                                 punch (default 450 = 7.5 h)
 *   AGENT_CHECKIN_EVENING_DEFAULT evening time when there is no punch (16:30)
 *   AGENT_CHECKIN_LATEST          never message after this time (21:30)
 *
 * Every send is claimed in the store first (create-if-absent / compare-and-set),
 * so two server instances or a restart never send the same message twice.
 */

import { activeTelegram } from '../telegram.js';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { createIfAbsent, find, getStore } from '../store.js';
import { organizationState } from '../hrModule.js';
import { comparableCode } from '../hr/odooPeople.js';
import { punchesToday } from '../hr/attendance.js';
import { hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import { DEFAULT_DEPARTMENT, getDepartment, getJobRole, getSubteam, isSettledStage } from '../../shared/departments.js';
import { isAssignee } from '../../shared/workflow.js';
import { chatUser } from '../chat/adapters/qodo.js';
import { CHAT_BRIDGE_AUDIENCE, signBridgeRequest } from '../chat/bridge.js';
import { agentConfig, createChatModel, withLiteFallback } from './model.js';
import { playbookFor } from './playbooks.js';
import { biboAiConfig, biboDay, biboPersonFor } from '../biboAi.js';
import { assistantAllows } from '../notificationPrefs.js';

export const COLLECTION = 'agentCheckins';
export const TIMEZONE = process.env.DIGEST_TIMEZONE || 'Africa/Cairo';

/** Item statuses that are still open, and come back the next morning. */
export const OPEN_STATUSES = new Set(['planned', 'progress', 'blocked', 'not_started']);
export const ITEM_STATUSES = ['planned', 'done', 'progress', 'blocked', 'not_started', 'dropped'];

/* ── configuration ─────────────────────────────────────────────── */

const minutesOf = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback);
const clockOf = (value, fallback) => (/^\d{1,2}:\d{2}$/.test(String(value || '')) ? String(value) : fallback);

export function checkinConfig(env = process.env) {
  const raw = String(env.AGENT_CHECKINS || '').trim();
  const lower = raw.toLowerCase();
  const mode = !raw || lower === 'off' || lower === 'false' ? 'off' : lower === 'on' || lower === 'true' ? 'on' : 'pilot';
  return {
    mode,
    pilot: mode === 'pilot' ? new Set(lower.split(',').map((part) => part.trim()).filter(Boolean)) : null,
    delayMinutes: minutesOf(env.AGENT_CHECKIN_DELAY_MIN, 5),
    morningWindowMinutes: minutesOf(env.AGENT_CHECKIN_MORNING_WINDOW_MIN, 120),
    eveningAfterMinutes: minutesOf(env.AGENT_CHECKIN_EVENING_AFTER_MIN, 450),
    leftAfterMinutes: minutesOf(env.AGENT_CHECKIN_LEFT_AFTER_MIN, 360),
    minGapMinutes: minutesOf(env.AGENT_CHECKIN_MIN_GAP_MIN, 120),
    eveningDefault: clockOf(env.AGENT_CHECKIN_EVENING_DEFAULT, '16:30'),
    latest: clockOf(env.AGENT_CHECKIN_LATEST, '21:30'),
    timeZone: TIMEZONE,
  };
}

/** Is this person in the check-in (everyone, or the pilot list)? */
export function inScope(user, config) {
  if (config.mode === 'on') return true;
  if (config.mode !== 'pilot') return false;
  return [user.email, user.id, user.department, user.subteam]
    .filter(Boolean)
    .some((key) => config.pilot.has(String(key).toLowerCase()));
}

/* ── time (wall clock in Cairo; the service reports punches that way) ── */

export function wallClock(date = new Date(), timeZone = TIMEZONE) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'long',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    time: `${parts.hour}:${parts.minute}`,
    weekday: parts.weekday,
  };
}

/** The current time — replaceable in tests, so a whole day can be played in milliseconds. */
let currentTime = () => new Date();
export const nowClock = () => wallClock(currentTime());
export const currentDay = () => nowClock().day;

export const toMinutes = (clock) => {
  const [hours, minutes] = String(clock).split(':').map(Number);
  return hours * 60 + minutes;
};

function shiftDay(day, delta) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/** Morning: a few minutes after the first punch, and not hours later. */
export function morningDue({ first, now, config }) {
  const firstMinutes = toMinutes(first);
  return now >= firstMinutes + config.delayMinutes && now - firstMinutes <= config.morningWindowMinutes && now <= toMinutes(config.latest);
}

/**
 * Evening: the person's own time if they set one; otherwise a working day
 * after the first punch, or a few minutes after they leave once they have put
 * in a real day. Never within two hours of the morning message, never late at
 * night.
 */
export function eveningDue({ doc, person, prefs, now, config }) {
  if (now > toMinutes(config.latest)) return false;
  if (doc.morning?.time && now < toMinutes(doc.morning.time) + config.minGapMinutes) return false;
  if (prefs?.eveningAt) return now >= toMinutes(prefs.eveningAt);
  if (!doc.firstPunch) return now >= toMinutes(config.eveningDefault);
  const first = toMinutes(doc.firstPunch);
  if (now >= first + config.eveningAfterMinutes) return true;
  if (person && !person.inOffice && person.last) {
    const last = toMinutes(person.last);
    return last >= first + config.leftAfterMinutes && now >= last + config.delayMinutes;
  }
  return false;
}

/* ── storage ───────────────────────────────────────────────────── */

export const dayId = (userId, day) => `checkin:${userId}:${day}`;
const indexId = (day) => `checkin-index:${day}`;
const prefsId = (userId) => `checkin-prefs:${userId}`;

async function getDoc(id) {
  const store = await getStore();
  return store.get(COLLECTION, id);
}

/**
 * Read-modify-write with compare-and-set: `change(current)` returns a patch
 * (or null for "nothing to do"); a concurrent write makes it try again.
 */
export async function mutate(id, change, attempts = 6) {
  const store = await getStore();
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const current = await store.get(COLLECTION, id);
    if (!current) return null;
    const patch = change(structuredClone(current));
    if (!patch) return current;
    const next = await store.update(COLLECTION, id, patch, current);
    if (next) return next;
  }
  throw Object.assign(new Error('checkin_busy'), { code: 'checkin_busy' });
}

async function addToIndex(day, userId) {
  await createIfAbsent(COLLECTION, { id: indexId(day), kind: 'index', day, userIds: [] });
  await mutate(indexId(day), (index) => (index.userIds.includes(userId) ? null : { userIds: [...index.userIds, userId] }));
}

export async function dayUserIds(day) {
  return (await getDoc(indexId(day)))?.userIds ?? [];
}

export const getDay = (userId, day) => getDoc(dayId(userId, day));

/** Today's record for a person, created if it is not there yet. */
export async function ensureDay(user, day, fields = {}) {
  const { doc, created } = await createIfAbsent(COLLECTION, {
    id: dayId(user.id, day),
    kind: 'day',
    userId: user.id,
    organizationId: organizationOf(user),
    day,
    state: 'awaiting_plan',
    plan: [],
    ...fields,
  });
  if (created) await addToIndex(day, user.id);
  return { doc, created };
}

export async function getPrefs(userId) {
  return (await getDoc(prefsId(userId))) ?? { enabled: true, eveningAt: null };
}

export async function setPrefs(userId, patch) {
  await createIfAbsent(COLLECTION, { id: prefsId(userId), kind: 'prefs', userId, enabled: true, eveningAt: null });
  return mutate(prefsId(userId), () => patch);
}

/** The most recent earlier day (within a week) and what is still open from it. */
export async function carryOver(userId, day) {
  for (let back = 1; back <= 7; back += 1) {
    const previous = await getDay(userId, shiftDay(day, -back));
    if (!previous) continue;
    const open = (previous.plan ?? []).filter((item) => OPEN_STATUSES.has(item.status));
    return { day: previous.day, items: open };
  }
  return { day: null, items: [] };
}

/* ── context the messages are written from ──────────────────────── */

export function firstName(user) {
  return String(user.name || '').trim().split(/\s+/)[0] || '';
}

export function personContext(user) {
  const department = getDepartment(user.department ?? DEFAULT_DEPARTMENT);
  const subteam = getSubteam(user.department, user.subteam);
  const role = getJobRole(user.department, user.subteam, user.jobRole);
  return {
    firstName: firstName(user),
    fullName: user.name,
    department: department?.ar ?? '',
    subteam: subteam?.ar ?? '',
    role: role?.ar ?? '',
    title: user.title ?? '',
  };
}

/** Their open tasks, most pressing first: overdue, due today, due soon. */
export async function openTasksFor(user, day, limit = 6) {
  const tasks = await find(
    'tasks',
    (task) =>
      organizationOf(task) === organizationOf(user) &&
      isAssignee(user, task) &&
      !task.deletedAt &&
      !task.archivedAt &&
      !isSettledStage(task.department ?? DEFAULT_DEPARTMENT, task.stage)
  );
  const rank = (task) => (!task.dueDate ? 3 : task.dueDate < day ? 0 : task.dueDate === day ? 1 : 2);
  return tasks
    .sort((a, b) => rank(a) - rank(b) || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')))
    .slice(0, limit)
    .map((task) => ({
      id: task.id,
      number: task.number ?? null,
      title: task.title,
      due: task.dueDate ?? null,
      overdue: Boolean(task.dueDate && task.dueDate < day),
      dueToday: task.dueDate === day,
    }));
}

/** Tasks of theirs finished today (Cairo), newest first. */
export async function doneTodayFor(user, day, limit = 5) {
  const tasks = await find(
    'tasks',
    (task) =>
      organizationOf(task) === organizationOf(user) &&
      isAssignee(user, task) &&
      !task.deletedAt &&
      task.completedAt &&
      wallClock(new Date(task.completedAt)).day === day
  );
  return tasks
    .sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)))
    .slice(0, limit)
    .map((task) => ({ id: task.id, number: task.number ?? null, title: task.title }));
}

/**
 * Their own day in BiBo, for the end-of-day summary: a few facts for the
 * message (top activities and their time) and the «what you worked on» card.
 * Never the score's verdict or the concerns — those are the manager's.
 */
export async function biboDayFor(user, day, { deps = {} } = {}) {
  if (!(deps.config ?? biboAiConfig)().enabled) return null;
  const who = await (deps.personFor ?? biboPersonFor)({ email: user.email, names: [user.name] });
  if (!who || who.ambiguous || !who.user_id) return null;
  const today = await (deps.day ?? biboDay)(who.user_id, day === wallClock().day ? {} : { date: day });
  const metrics = today?.metrics ?? {};
  if (!today || !metrics.active_hours || metrics.verdict === 'insufficient_data') return null;
  const tasks = (today.work?.tasks ?? []).filter((task) => Number(task.minutes) > 0).sort((a, b) => b.minutes - a.minutes);
  if (!tasks.length) return null;
  const facts = {
    activeHours: Math.round(Number(metrics.active_hours) * 10) / 10,
    top: tasks.slice(0, 3).map((task) => ({ title: task.title, minutes: Math.round(task.minutes) })),
  };
  const block = {
    type: 'work',
    title: 'يومك في BiBo',
    ...(today.analysis?.summary ? { summary: String(today.analysis.summary).slice(0, 470) } : {}),
    tags: [`ساعات نشاط ${facts.activeHours} س`],
    items: tasks.slice(0, 6).map((task) => ({
      title: String(task.title).slice(0, 68),
      minutes: Math.round(task.minutes),
      kind: task.relation,
      ...(task.first ? { from: String(task.first).slice(0, 5), to: String(task.last || task.first).slice(0, 5) } : {}),
      ...(task.detail ? { detail: String(task.detail).slice(0, 250) } : {}),
    })),
    highlights: (today.analysis?.highlights ?? []).slice(0, 2).map((line) => String(line).slice(0, 190)),
  };
  return { facts, blocks: [block] };
}

const itemForModel = (item) => ({
  id: item.id,
  title: item.title,
  kind: item.kind,
  expected: item.expected,
  status: item.status,
  ...(item.progress !== null && item.progress !== undefined ? { progress: item.progress } : {}),
  ...(item.note ? { note: item.note } : {}),
  ...(item.blocker ? { blocker: item.blocker } : {}),
  ...(item.nextStep ? { nextStep: item.nextStep } : {}),
  ...(item.startedOn && item.startedOn !== item.day ? { startedOn: item.startedOn } : {}),
});

/* ── writing the messages ──────────────────────────────────────── */

const COMPOSER_RULES = `You write ONE chat message from Mosaed («مساعد») — Engosoft's internal AI assistant — to an employee, in their private «مساعد» chat. The input JSON says whether it is the morning check-in or the end-of-day check-in, and holds the only facts you may use.

Style
- Egyptian Arabic, warm and natural, like a helpful colleague — not a bot, not a manager.
- Plain text: no markdown, no asterisks, no headings. "•" for a short list. Short lines. At most one emoji.
- Use their first name.
- Never judge arrival time: never say late, early or on time, never mention punctuality or attendance records. Never invent tasks, names or numbers.

Morning (3 to 8 short lines)
- Start with «أهلاً بيك يا <first name>» (or «أهلاً بيكي» for a woman when the name makes it obvious) and ask how they are.
- If "punchTime" is given, say once, neutrally, that their fingerprint was recorded at that time («بصمتك اتسجّلت 9:05»).
- If "openTasks" has items, list up to 4 by name as «النهارده عندك:» (overdue first, saying «متأخرة»; then due today, saying «النهارده»; then the rest with their date). If it is empty, say there is nothing open on them in Qodo.
- If "carriedOver" has items, mention up to 3 by name and ask if they are continuing them today; for ongoing work mention where it reached.
- Ask what they plan to work on today, phrased for their kind of work ("askFor").
- Say you'll note their plan and check in with them at the end of the day.
- If "firstTime" is true, add one light line: every working day you'll greet them after they clock in and send a summary of their day at the end of it.

Evening (the end-of-day summary, 4 to 10 short lines)
- Open with «مساء الخير يا <first name>» and one line that this is their day's summary.
- If "bibo" is given: one or two lines on what they worked on today from it — the top 2 or 3 activities by name with their time (e.g. «اشتغلت أكتر على تطوير صفحة الدفع (2 س) ومراجعة الكود (45 د)»). Never comment on scores, focus or idle time.
- If "doneToday" has items: «خلّصت النهارده:» and list up to 3.
- If "openTasks" has items: «لسه مفتوح عليك:» up to 3, overdue first (say «متأخرة»), as a gentle reminder.
- If "plan" has items, ask for a quick update on each: done, still in progress (and how far), or stuck. For ongoing / multi-day work ask how far it moved and what is next — never imply it should be finished. If there is no plan, ask what they got done and what is still in progress.
- Say they can answer in one message.

Output only the message text.`;

/** Text out of a model message (string, or content blocks). */
export function messageText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((block) => (typeof block === 'string' ? block : block?.type === 'text' ? block.text ?? '' : '')).join('');
  return '';
}

/** Chat text: no headings, fences or tables; bold kept only where the chat renders it (the assistant's answers). */
export function toChatText(text, limit = 7800, { keepBold = false } = {}) {
  const clean = String(text || '')
    .replace(/```[a-z]*\n?([\s\S]*?)```/gi, '$1')
    .replace(/\*\*(.+?)\*\*/g, keepBold ? '**$1**' : '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^(\s*)[-*]\s+/gm, '$1• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

export function fallbackMessage(kind, context) {
  const name = context.person.firstName;
  if (kind === 'morning') {
    const tasks = (context.openTasks ?? []).slice(0, 4).map((task) => `• ${task.title}${task.overdue ? ' (متأخرة)' : task.dueToday ? ' (النهارده)' : ''}`).join('\n');
    return [
      `أهلاً بيك يا ${name} ☀️ أخبارك إيه؟`,
      context.punchTime ? `بصمتك اتسجّلت ${context.punchTime}.` : '',
      tasks ? `النهارده عندك:\n${tasks}` : '',
      'قولّي ناوي تشتغل على إيه النهارده، وأنا هسجّلهولك وأسألك عليه آخر اليوم.',
    ].filter(Boolean).join('\n');
  }
  const plan = (context.plan ?? []).map((item) => `• ${item.title}`).join('\n');
  const done = (context.doneToday ?? []).slice(0, 3).map((task) => `• ${task.title}`).join('\n');
  const open = (context.openTasks ?? []).slice(0, 3).map((task) => `• ${task.title}${task.overdue ? ' (متأخرة)' : ''}`).join('\n');
  const summary = [done ? `خلّصت النهارده:\n${done}` : '', open ? `لسه مفتوح عليك:\n${open}` : ''].filter(Boolean).join('\n');
  if (summary) {
    return `مساء الخير يا ${name} — ده ملخص يومك:\n${summary}\n${plan ? `وطمّني على خطة النهارده:\n${plan}` : 'قولّي إيه اللي خلص وإيه اللي لسه شغال عليه.'}`;
  }
  return plan
    ? `مساء الخير يا ${name}\nيومك كان عامل إيه؟ طمّني على اللي كان في خطة النهارده:\n${plan}\nخلص، لسه شغال عليه ووصل لفين، ولا فيه حاجة واقفة؟ ممكن ترد في رسالة واحدة.`
    : `مساء الخير يا ${name}\nيومك كان عامل إيه؟ قولّي إيه اللي خلص النهارده، وإيه اللي لسه شغال عليه ووصل لفين.`;
}

export async function composeMessage(kind, context, { model } = {}) {
  // A short greeting: the lite model when one is set (AGENT_LITE_MODEL), low effort either way.
  const prompt = [new SystemMessage(COMPOSER_RULES), new HumanMessage(JSON.stringify({ kind, ...context }))];
  const response = model ? await model.invoke(prompt) : await withLiteFallback((config) => createChatModel(config).invoke(prompt), { effort: 'low' });
  const text = toChatText(messageText(response));
  if (!text) throw new Error('empty_message');
  return text;
}

/* ── the engine ────────────────────────────────────────────────── */

/** fingerprint code → workspace user, through the linked HR file. */
async function linkedPeople() {
  const users = (await find('users', isActiveUser)).filter((user) => !hrWorkspaceOnly(user));
  const byId = new Map(users.map((user) => [user.id, user]));
  const map = new Map();
  for (const organizationId of new Set(users.map(organizationOf))) {
    const state = await organizationState(organizationId);
    for (const profile of state.profiles.values()) {
      const user = profile.linkedUserId ? byId.get(profile.linkedUserId) : null;
      if (user && organizationOf(user) === organizationId) map.set(comparableCode(profile.employeeCode), user);
    }
  }
  return map;
}

/**
 * Post as Qodo Assistant in the person's assistant chat — the chat inside Qodo,
 * and the standalone Qodo Chat app when one is linked (CHAT_STANDALONE_URL, the
 * shared SSO_SECRET), so the message reaches whichever one they use. Succeeds
 * when either took it.
 */
export async function sendAsAssistant(chat, user, body, meta, { files = [], fetchImpl = globalThis.fetch, env = process.env } = {}) {
  const results = await Promise.allSettled([
    (async () => {
      if (!chat?.db?.isAvailable?.()) throw new Error('workspace chat unavailable');
      const identity = chatUser(user);
      const conversationId = await chat.service.ensureAssistantConversation(identity);
      // A report file (PNG/PDF) is stored in their own Mosaed chat, then attached.
      const fileIds = [];
      for (const file of files) fileIds.push((await chat.files.upload(identity, conversationId, { bytes: file.bytes, name: file.name, type: file.mime })).id);
      const message = await chat.service.sendMessage(identity, conversationId, { body, ...(fileIds.length ? { fileIds } : {}) }, { asAssistant: true, internal: true, meta });
      return { conversationId, messageId: message.id };
    })(),
    (async () => {
      if (!env.CHAT_STANDALONE_URL || !env.SSO_SECRET || !user.email) throw new Error('standalone chat not linked');
      const wire = files.map((file) => ({ name: file.name, mime: file.mime, data: Buffer.from(file.bytes).toString('base64') }));
      const request = await signBridgeRequest(env.SSO_SECRET, { audience: CHAT_BRIDGE_AUDIENCE, email: user.email, payload: { body, meta, ...(wire.length ? { files: wire } : {}) } });
      const response = await fetchImpl(new URL('/api/chat/bridge/assistant', env.CHAT_STANDALONE_URL), {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal: AbortSignal.timeout(wire.length ? 60_000 : 20_000),
      });
      if (!response.ok) throw new Error(`standalone chat answered HTTP ${response.status}`);
      return { standalone: true, ...(await response.json()) };
    })(),
  ]);
  // A linked Telegram gets it too (server/telegram.js) — best effort, never in place of the app.
  const telegram = activeTelegram();
  if (telegram) await telegram.deliver(user, body, { files, blocks: meta?.blocks ?? [] }).catch(() => {});
  const delivered = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  if (!delivered.length) throw new Error(results.map((result) => result.reason?.message).join('; '));
  return { ...delivered[0], channels: delivered.map((entry) => (entry.standalone ? 'standalone' : 'workspace')) };
}

export function createCheckinEngine({ chat, config = checkinConfig(), log = console, deps = {} } = {}) {
  const punches = deps.punches ?? (() => punchesToday({ refresh: true }));
  const compose = deps.compose ?? composeMessage;
  const deliver = deps.deliver ?? ((user, body, meta) => sendAsAssistant(chat, user, body, meta));
  const clock = deps.clock ?? (() => currentTime());
  const users = deps.users ?? ((ids) => find('users', (user) => ids.has(user.id)));

  // The code → person map changes when HR links someone; ten minutes is fresh enough.
  let people = { at: 0, map: null };
  async function codeMap() {
    if (deps.people) return deps.people();
    if (!people.map || Date.now() - people.at > 10 * 60_000) people = { at: Date.now(), map: await linkedPeople() };
    return people.map;
  }

  const ready = () =>
    config.mode !== 'off' && (deps.compose || agentConfig().enabled) && (deps.deliver || chat?.db?.isAvailable?.() || process.env.CHAT_STANDALONE_URL);

  async function write(kind, user, context) {
    try {
      return await compose(kind, context);
    } catch (error) {
      log.warn(`[checkins] ${kind} message fell back to the template —`, error?.message);
      return fallbackMessage(kind, context);
    }
  }

  async function morning(user, punch, now) {
    const { doc, created } = await ensureDay(user, now.day, {
      employeeCode: punch.code,
      firstPunch: punch.first,
      state: 'morning_sending',
    });
    if (!created) {
      // Someone else sent it, or the person wrote first; retry only a failed send.
      if (doc.state !== 'morning_failed' || (doc.attempts ?? 0) >= 3) return false;
      const claimed = await mutate(doc.id, (current) => (current.state === 'morning_failed' ? { state: 'morning_sending' } : null));
      if (claimed?.state !== 'morning_sending') return false;
    }
    try {
      const [openTasks, carried, prefs] = await Promise.all([openTasksFor(user, now.day), carryOver(user.id, now.day), getPrefs(user.id)]);
      const playbook = playbookFor(user);
      const body = await write('morning', user, {
        person: personContext(user),
        weekday: now.weekday,
        work: playbook.label,
        askFor: playbook.plan,
        punchTime: punch.first ? String(punch.first).slice(0, 5) : null,
        openTasks,
        carriedOver: carried.items.map(itemForModel),
        firstTime: !prefs.introducedAt,
      });
      const sent = await deliver(user, body, { checkin: 'morning', day: now.day });
      await mutate(doc.id, (current) => ({
        state: current.plan?.length ? 'planned' : 'awaiting_plan',
        conversationId: sent.conversationId,
        morning: { at: new Date().toISOString(), time: now.time, messageId: sent.messageId, text: body },
        carriedFrom: carried.day,
      }));
      if (!prefs.introducedAt) await setPrefs(user.id, { introducedAt: new Date().toISOString() });
      log.log(`[checkins] morning → ${user.id}`);
      return true;
    } catch (error) {
      log.warn('[checkins] morning message failed —', error?.message);
      await mutate(doc.id, (current) => ({ state: 'morning_failed', attempts: (current.attempts ?? 0) + 1 })).catch(() => {});
      return false;
    }
  }

  async function evening(user, doc, now) {
    const claimed = await mutate(doc.id, (current) => (['awaiting_plan', 'planned'].includes(current.state) ? { state: 'evening_sending' } : null));
    if (claimed?.state !== 'evening_sending') return false;
    try {
      const playbook = playbookFor(user);
      const plan = (claimed.plan ?? []).filter((item) => item.status !== 'dropped');
      // The day as Qodo and BiBo saw it: tasks finished today, what is still open, and BiBo's own analysis.
      const [openTasks, doneToday, bibo] = await Promise.all([
        openTasksFor(user, now.day, 5),
        doneTodayFor(user, now.day),
        (deps.biboDay ?? biboDayFor)(user, now.day).catch(() => null),
      ]);
      const body = await write('evening', user, {
        person: personContext(user),
        work: playbook.label,
        askFor: playbook.evening,
        plan: plan.map(itemForModel),
        openTasks,
        doneToday,
        ...(bibo?.facts ? { bibo: bibo.facts } : {}),
      });
      const sent = await deliver(user, body, { checkin: 'evening', day: now.day, ...(bibo?.blocks?.length ? { blocks: bibo.blocks } : {}) });
      await mutate(doc.id, () => ({
        state: 'awaiting_update',
        conversationId: sent.conversationId,
        evening: { at: new Date().toISOString(), time: now.time, messageId: sent.messageId, text: body },
      }));
      log.log(`[checkins] evening → ${user.id}`);
      return true;
    } catch (error) {
      log.warn('[checkins] evening message failed —', error?.message);
      await mutate(doc.id, () => ({ state: claimed.plan?.length ? 'planned' : 'awaiting_plan' })).catch(() => {});
      return false;
    }
  }

  /** A send that died with the process (deploy, crash) is released after ten minutes. */
  async function unstick(doc) {
    if (!doc || !['morning_sending', 'evening_sending'].includes(doc.state)) return doc;
    if (Date.now() - Date.parse(doc.updatedAt || 0) < 10 * 60_000) return doc;
    return mutate(doc.id, (current) => {
      if (current.state === 'morning_sending') return { state: 'morning_failed', attempts: (current.attempts ?? 0) + 1 };
      if (current.state === 'evening_sending') return { state: current.plan?.length ? 'planned' : 'awaiting_plan' };
      return null;
    });
  }

  /** One pass: morning messages due now, then evening messages due now. */
  async function tick() {
    if (!ready()) return { morning: 0, evening: 0, skipped: true };
    const now = wallClock(clock(), config.timeZone);
    const sent = { morning: 0, evening: 0 };
    const snapshot = await punches();
    const today = snapshot?.day === now.day ? snapshot.people : [];
    const byCode = new Map(today.map((punch) => [comparableCode(punch.code), punch]));
    const map = today.length ? await codeMap() : new Map();

    for (const punch of today) {
      const user = map.get(comparableCode(punch.code));
      if (!user || !inScope(user, config)) continue;
      if (!morningDue({ first: punch.first, now: now.minutes, config })) continue;
      const existing = await unstick(await getDay(user.id, now.day));
      if (existing && existing.state !== 'morning_failed') continue;
      if ((await getPrefs(user.id)).enabled === false) continue;
      // Turned the morning message off (Settings → notifications): the day is still kept, so the evening summary comes.
      if (!(await (deps.allows ?? assistantAllows)(user.id, 'morning'))) {
        if (!existing) await ensureDay(user, now.day, { employeeCode: punch.code, firstPunch: punch.first, state: 'awaiting_plan' });
        continue;
      }
      if (await morning(user, punch, now)) sent.morning += 1;
    }

    const ids = await dayUserIds(now.day);
    if (ids.length) {
      const people = new Map((await users(new Set(ids))).map((user) => [user.id, user]));
      for (const userId of ids) {
        const user = people.get(userId);
        if (!user || !isActiveUser(user) || !inScope(user, config)) continue;
        const doc = await unstick(await getDay(userId, now.day));
        if (!doc || !['awaiting_plan', 'planned'].includes(doc.state)) continue;
        // A day the person started in chat (no morning message) still gets its evening.
        const prefs = await getPrefs(userId);
        if (prefs.enabled === false) continue;
        const person = doc.employeeCode ? byCode.get(comparableCode(doc.employeeCode)) : null;
        if (!eveningDue({ doc, person, prefs, now: now.minutes, config })) continue;
        if (!(await (deps.allows ?? assistantAllows)(userId, 'evening'))) continue;
        if (await evening(user, doc, now)) sent.evening += 1;
      }
    }
    return sent;
  }

  return { tick, config };
}

/** Start the minute clock (server/index.js). Off unless AGENT_CHECKINS is set. */
export function startDailyCheckins({ chat, log = console, ...options } = {}) {
  const engine = createCheckinEngine({ chat, log, ...options });
  if (engine.config.mode === 'off') return { ...engine, stop() {} };
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await engine.tick();
    } catch (error) {
      log.warn('[checkins] pass failed —', error?.message);
    } finally {
      running = false;
    }
  }, 60_000);
  timer.unref?.();
  log.log(`[checkins] daily check-ins ${engine.config.mode === 'on' ? 'on for everyone' : `on for a pilot (${engine.config.pilot.size})`}`);
  return { ...engine, stop: () => clearInterval(timer) };
}

/* ── what the agent is told about today's check-in ─────────────── */

/** How to run the check-in: the same for everyone (on Wakeelk, part of the agent's fixed instructions). */
export const CHECKIN_RULES = `How to run it
1. When they tell you what they will work on, record it right away with checkin_record_plan — one item per piece of work, titled as a short label ("شاشة تسجيل الدخول — ربط الـ API", "bug الدفع"), not their sentence. Long work (an app, a campaign, a hiring round) is kind "ongoing" with expected "progress". If it continues an item from an earlier day, pass that id as "continues". Link an item to a Qodo task (taskId) only when search_tasks finds a clear match. Then confirm in one or two lines and say you'll ask at the end of the day — don't read the whole list back.
2. When they give updates, record them with checkin_record_update: done / progress (with progress 0-100 for ongoing work and the next step) / blocked (what blocks it and who it waits on) / not_started / dropped. Work they did that was not in the plan is recorded too.
3. Multi-day work is never "failed" for not being finished: ask how far it moved and what is next.
4. If something is blocked, ask one short question about what would unblock it, and offer — never push — to message the person it waits on or to create a task (those go through their confirmation).
5. When every item has an update, close the day with checkin_record_update (close: true and a one-line summary), and thank them briefly. At most one follow-up question per message; never interrogate.
6. If they want fewer messages, a different end-of-day time, or no check-ins, use checkin_set_preferences.
7. Never comment on arrival times, punctuality or attendance. If asked who sees check-ins: the person, the organisation's admins, and the reviewers of their department, in Qodo.`;

/**
 * `rules: false` leaves CHECKIN_RULES out, and `clock: false` the minute of
 * the day — both for Wakeelk, where the rules sit in the agent's instructions
 * and the time travels with the message (server/agent/wakeelk/brain.js).
 */
export async function checkinPromptSection(user, { now = nowClock(), rules = true, clock = true } = {}) {
  const [doc, carried, prefs] = await Promise.all([getDay(user.id, now.day), carryOver(user.id, now.day), getPrefs(user.id)]);
  const playbook = playbookFor(user);
  const lines = [
    '## Daily check-in',
    'You run a daily check-in with this person: a few minutes after they arrive you ask for their plan for the day, and near the end of their day you ask how it went. You record both with the check-in tools so they, and their managers, can follow the work.',
    `- Their work: ${playbook.label}. Planning: ${playbook.plan}`,
    `- End of day: ${playbook.evening}`,
    clock ? `- Today: ${now.day} (${now.weekday}), now ${now.time} Cairo time.` : `- Today: ${now.day} (${now.weekday}); the time now is in this message's context (now).`,
    `- Their preferences: check-ins ${prefs.enabled === false ? 'OFF' : 'on'}${prefs.eveningAt ? `, end-of-day check-in at ${prefs.eveningAt}` : ''}.`,
  ];
  if (doc) {
    lines.push(`- Today's state: ${doc.state}.`);
    if (doc.morning?.text) lines.push(`- Your morning message (${doc.morning.time}): «${doc.morning.text}»`);
    if (doc.evening?.text) lines.push(`- Your end-of-day message (${doc.evening.time}): «${doc.evening.text}»`);
    lines.push(
      doc.plan?.length
        ? `- Today's plan (recorded):\n${doc.plan.map((item) => `  ${JSON.stringify(itemForModel(item))}`).join('\n')}`
        : '- No plan recorded yet today.'
    );
    if (doc.summary) lines.push(`- Day closed with: ${doc.summary}`);
  } else {
    lines.push('- No check-in yet today.');
  }
  if (carried.items.length) {
    lines.push(`- Still open from ${carried.day} (use the id as "continues" when they carry it on):\n${carried.items.map((item) => `  ${JSON.stringify(itemForModel(item))}`).join('\n')}`);
  }
  if (rules) lines.push(`\n${CHECKIN_RULES}`);
  return lines.join('\n');
}

export const __test = {
  shiftDay,
  setNow(fn) {
    currentTime = fn ?? (() => new Date());
  },
};
