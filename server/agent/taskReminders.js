/**
 * Task reminders: at the times a person chose in the Qodo Chat app's settings
 * (none, or up to four a day), Qodo Assistant sends them their open tasks —
 * overdue first, then due today, then the rest.
 *
 * The message is a fixed template filled from the task board: no language
 * model is called, so a reminder costs no AI tokens however many people turn
 * them on. A person with nothing open gets no message.
 *
 *   appReminders       { id: userId, times: ['10:00', '15:00'], weekend: false }
 *   appReminderSends   one claim per person, day and time — created before the
 *                      send, so two instances or a restart never send twice
 *
 * Working days only (Friday and Saturday off) unless the person asked for the
 * weekend too.
 */

import { createIfAbsent, find, findOne, getStore } from '../store.js';
import { hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { firstName, openTasksFor, sendAsAssistant, wallClock } from './checkins.js';

export const PREFS = 'appReminders';
const SENDS = 'appReminderSends';
export const MAX_TIMES = 4;
/** A tick that ran late still sends a reminder up to this many minutes after its time. */
const CATCH_UP_MIN = 10;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKEND = new Set(['Friday', 'Saturday']);

const toMinutes = (clock) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** Times as "HH:MM", sorted, unique, at most four, between 07:00 and 22:00. */
export function cleanTimes(times) {
  const list = (Array.isArray(times) ? times : [])
    .map((value) => String(value ?? '').trim())
    .map((value) => (/^\d:\d{2}$/.test(value) ? `0${value}` : value))
    .filter((value) => CLOCK.test(value) && toMinutes(value) >= 7 * 60 && toMinutes(value) <= 22 * 60);
  return [...new Set(list)].sort().slice(0, MAX_TIMES);
}

export async function getReminderPrefs(userId) {
  const doc = await findOne(PREFS, (item) => item.id === userId);
  return { times: doc?.times ?? [], weekend: Boolean(doc?.weekend) };
}

export async function setReminderPrefs(user, { times, weekend } = {}) {
  const next = { times: cleanTimes(times), weekend: Boolean(weekend) };
  const store = await getStore();
  const { created, doc } = await createIfAbsent(PREFS, { id: user.id, userId: user.id, ...next });
  if (!created) await store.update(PREFS, doc.id, next);
  return next;
}

const dueText = (task, day) => (task.overdue ? `متأخرة (كانت ${task.due})` : task.due === day ? 'النهارده' : task.due ? `لحد ${task.due}` : 'من غير ميعاد');

/** The reminder text: a fixed template, no model. */
export function reminderMessage(user, tasks, day) {
  const name = firstName(user);
  const overdue = tasks.filter((task) => task.overdue).length;
  const head = overdue
    ? `تذكير بمهامك يا ${name} — عندك ${overdue} متأخرة:`
    : `تذكير بمهامك يا ${name}:`;
  const lines = tasks.map((task) => `• ${task.title} — ${dueText(task, day)}`);
  return [head, ...lines, 'لو خلّصت حاجة علّمها من تبويب «المهام».'].join('\n');
}

/** Whose reminder is due right now: times that passed in the last few minutes. */
export function dueTimes(times, nowMinutes) {
  return times.filter((time) => {
    const delta = nowMinutes - toMinutes(time);
    return delta >= 0 && delta <= CATCH_UP_MIN;
  });
}

export function createReminderEngine({ chat, log = console, deps = {} } = {}) {
  const deliver = deps.deliver ?? ((user, body, meta) => sendAsAssistant(chat, user, body, meta));
  const clock = deps.clock ?? (() => wallClock());
  const tasksFor = deps.tasksFor ?? ((user, day) => openTasksFor(user, day, 6));

  async function tick() {
    const now = clock();
    const prefs = await find(PREFS, (item) => Array.isArray(item.times) && item.times.length > 0);
    let sent = 0;
    for (const pref of prefs) {
      if (WEEKEND.has(now.weekday) && !pref.weekend) continue;
      for (const time of dueTimes(pref.times, now.minutes)) {
        const { created } = await createIfAbsent(SENDS, { id: `${pref.userId}:${now.day}:${time}`, userId: pref.userId, day: now.day, time });
        if (!created) continue;
        const user = await findOne('users', (candidate) => candidate.id === pref.userId);
        if (!user || !isActiveUser(user) || hrWorkspaceOnly(user)) continue;
        const tasks = await tasksFor(user, now.day);
        if (!tasks.length) continue;
        try {
          await deliver(user, reminderMessage(user, tasks, now.day), { reminder: time, day: now.day });
          sent += 1;
        } catch (error) {
          log.warn('[reminders] send failed —', error?.message);
        }
      }
    }
    return { sent };
  }

  return { tick };
}

/** The minute clock (server/index.js). Costs nothing while nobody has times set. */
export function startTaskReminders({ chat, log = console, ...options } = {}) {
  const engine = createReminderEngine({ chat, log, ...options });
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await engine.tick();
    } catch (error) {
      log.warn('[reminders] pass failed —', error?.message);
    } finally {
      running = false;
    }
  }, 60_000);
  timer.unref?.();
  return { ...engine, stop: () => clearInterval(timer) };
}
