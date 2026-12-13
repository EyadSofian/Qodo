/**
 * One-off reminders: «فكّرني بكرة الساعة ١٠ أراجع الكورس», or «مساعد» on a
 * message about a meeting. At the time, Mosaed writes to the person in their
 * Mosaed chat (here and in the «مساعد» app, which rings their phone):
 * «⏰ فكرتك: …».
 *
 *   agentReminders   { id, userId, at (ISO, UTC), local ('YYYY-MM-DD HH:MM', Cairo),
 *                      text, from?, createdAt, sentAt | null, cancelledAt | null }
 *
 * The send is claimed before it goes out (createIfAbsent on agentReminderSends),
 * so two instances or a restart never send one twice. A reminder whose time
 * passed while the server was down is still sent, saying it is late. No model
 * is called at send time.
 */

import crypto from 'node:crypto';
import { create, createIfAbsent, find, findOne, getStore } from '../store.js';
import { hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { sendAsAssistant, TIMEZONE } from './checkins.js';

export const REMINDERS = 'agentReminders';
const SENDS = 'agentReminderSends';
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;
const MAX_AHEAD_DAYS = 366;
const MAX_OPEN = 50;
/** Late by more than this and the message says so. */
const LATE_MS = 10 * 60_000;

/** The parts of `date` on Cairo's wall clock. */
function partsIn(date, timeZone = TIMEZONE) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/**
 * 'YYYY-MM-DD HH:MM' on Cairo's clock → the instant. Egypt changes its clocks
 * (summer time), so the offset is read for that very day, not assumed.
 */
export function cairoInstant(local, timeZone = TIMEZONE) {
  const match = LOCAL.exec(String(local || '').trim());
  if (!match) return null;
  const [, y, mo, d, h, mi] = match.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  let guess = wanted;
  for (let pass = 0; pass < 3; pass += 1) {
    const shown = partsIn(new Date(guess), timeZone);
    const [, sy, smo, sd, sh, smi] = LOCAL.exec(shown).map(Number);
    const drift = Date.UTC(sy, smo - 1, sd, sh, smi) - wanted;
    if (drift === 0) break;
    guess -= drift;
  }
  const at = new Date(guess);
  return partsIn(at, timeZone) === `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}` ? at : null;
}

const clip = (text, max) => {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

/** A reminder for `user` at `when` (Cairo wall clock). Throws a short code on bad input. */
export async function createReminder(user, { text, when, from } = {}, { now = new Date() } = {}) {
  const words = clip(text, 400);
  if (!words) throw Object.assign(new Error('reminder_text_required'), { code: 'reminder_text_required' });
  const at = cairoInstant(when);
  if (!at) throw Object.assign(new Error('Give "when" as YYYY-MM-DD HH:MM on Cairo time.'), { code: 'reminder_bad_time' });
  if (at.getTime() < now.getTime() - 60_000) throw Object.assign(new Error(`${partsIn(at)} has already passed (now ${partsIn(now)}).`), { code: 'reminder_in_past' });
  if (at.getTime() > now.getTime() + MAX_AHEAD_DAYS * 86_400_000) throw Object.assign(new Error('More than a year ahead.'), { code: 'reminder_too_far' });
  const open = await find(REMINDERS, (item) => item.userId === user.id && !item.sentAt && !item.cancelledAt);
  if (open.length >= MAX_OPEN) throw Object.assign(new Error('Too many reminders waiting; cancel some first.'), { code: 'reminder_limit' });
  const doc = {
    id: crypto.randomUUID(),
    userId: user.id,
    at: at.toISOString(),
    local: partsIn(at),
    text: words,
    ...(from ? { from: clip(from, 120) } : {}),
    createdAt: now.toISOString(),
    sentAt: null,
    cancelledAt: null,
  };
  await create(REMINDERS, doc);
  return doc;
}

export async function upcomingReminders(user) {
  const open = await find(REMINDERS, (item) => item.userId === user.id && !item.sentAt && !item.cancelledAt);
  return open.sort((a, b) => a.at.localeCompare(b.at)).map(({ id, local, text, from }) => ({ id, when: local, text, ...(from ? { from } : {}) }));
}

export async function cancelReminder(user, id) {
  const doc = await findOne(REMINDERS, (item) => item.id === id && item.userId === user.id);
  if (!doc || doc.sentAt || doc.cancelledAt) return false;
  const store = await getStore();
  await store.update(REMINDERS, doc.id, { cancelledAt: new Date().toISOString() });
  return true;
}

/** The message at the time: a template, no model. */
export function reminderText(doc, { late = false } = {}) {
  return [`⏰ فكرتك${late ? ` (كان ميعادها ${doc.local.slice(11)})` : ''}: ${doc.text}`, doc.from ? `— من «${doc.from}»` : ''].filter(Boolean).join('\n');
}

export function createOneOffReminderEngine({ chat, log = console, deps = {} } = {}) {
  const deliver = deps.deliver ?? ((user, body, meta) => sendAsAssistant(chat, user, body, meta));
  const clock = deps.now ?? (() => new Date());

  async function tick() {
    const now = clock();
    const due = await find(REMINDERS, (item) => !item.sentAt && !item.cancelledAt && Date.parse(item.at) <= now.getTime());
    let sent = 0;
    for (const doc of due) {
      const { created } = await createIfAbsent(SENDS, { id: doc.id, userId: doc.userId, at: now.toISOString() });
      if (!created) continue;
      const store = await getStore();
      await store.update(REMINDERS, doc.id, { sentAt: now.toISOString() });
      const user = await findOne('users', (candidate) => candidate.id === doc.userId);
      if (!user || !isActiveUser(user) || hrWorkspaceOnly(user)) continue;
      try {
        await deliver(user, reminderText(doc, { late: now.getTime() - Date.parse(doc.at) > LATE_MS }), { oneOffReminder: doc.id });
        sent += 1;
      } catch (error) {
        log.warn('[reminders] one-off send failed —', error?.message);
      }
    }
    return { sent };
  }

  return { tick };
}

/** Every 30 seconds (server/index.js). Costs one read while nothing is due. */
export function startOneOffReminders({ chat, log = console, ...options } = {}) {
  const engine = createOneOffReminderEngine({ chat, log, ...options });
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await engine.tick();
    } catch (error) {
      log.warn('[reminders] one-off pass failed —', error?.message);
    } finally {
      running = false;
    }
  }, 30_000);
  timer.unref?.();
  return { ...engine, stop: () => clearInterval(timer) };
}

/** The agent's tools: set, list and cancel the person's own reminders. */
export function reminderTools() {
  return [
    {
      name: 'create_reminder',
      write: true,
      title: 'Remind me',
      description:
        'Sets a reminder for the signed-in person: at "when" (Cairo time) Mosaed writes to them «⏰ فكرتك: …» and their phone rings. ' +
        'Use it for «فكّرني / ذكّرني …», a meeting or appointment («الاجتماع بكرة الساعة ١١» → 15 minutes before), a call to make at a time, ' +
        'or anything they want to be told about at a moment — not for work handed to someone (that is create_task). ' +
        'Only a day named and no hour → 09:00 that day. Nothing about when → ask «أفكرك إمتى؟».',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What to remind them of, short, in their words (e.g. «تراجع كورس PMP مع مارتن»).' },
          when: { type: 'string', description: 'YYYY-MM-DD HH:MM on Cairo time, worked out from "today" and the time now.' },
          from: { type: 'string', description: 'Optional: the chat it came from (e.g. «فريق المبيعات»).' },
        },
        required: ['text', 'when'],
        additionalProperties: false,
      },
      async run(args, { user }) {
        try {
          const doc = await createReminder(user, args);
          return { set: true, when: doc.local, text: doc.text };
        } catch (error) {
          return { set: false, error: error.message };
        }
      },
    },
    {
      name: 'list_reminders',
      title: 'My reminders',
      description: "The signed-in person's reminders that have not gone off yet.",
      inputSchema: { type: 'object', properties: {} },
      async run(_args, { user }) {
        return { reminders: await upcomingReminders(user) };
      },
    },
    {
      name: 'cancel_reminder',
      write: true,
      title: 'Cancel a reminder',
      description: 'Cancels one of the person’s own waiting reminders (id from list_reminders).',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      async run(args, { user }) {
        return { cancelled: await cancelReminder(user, String(args.id || '')) };
      },
    },
  ];
}
