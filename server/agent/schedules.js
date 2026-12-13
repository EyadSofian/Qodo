/**
 * Recurring schedules: «فكّرني كل يوم ١١ أراجع الإيميلات», «ابعتلي تقرير
 * المبيعات كل يوم ١١ الصبح», «كل حد الساعة ٩ ابعتلي ملخص مهام الفريق».
 *
 *   agentSchedules  { id, userId, kind: 'remind' | 'report', text,
 *                     repeat: { every: 'day' | 'workdays' | 'week' | 'month', time: 'HH:MM',
 *                               days?: [0..6] (0 = Sunday), dayOfMonth?: 1..31 },
 *                     until?: 'YYYY-MM-DD', nextAt (ISO, UTC), nextLocal ('YYYY-MM-DD HH:MM', Cairo),
 *                     lastRunAt, lastStatus, runs, createdAt, cancelledAt | null }
 *
 * kind 'remind' sends a template («⏰ فكرتك: …»), no model. kind 'report' runs
 * Mosaed in the background, as that person — the same tools and the same
 * permissions as when they ask in chat — but read-only: nobody is watching to
 * say yes, so a background run never creates, sends or changes anything. Its
 * answer lands in their Mosaed chat and rings their phone.
 *
 * Each occurrence is claimed before it runs (createIfAbsent on
 * agentScheduleRuns, keyed by schedule and time), and the next time is written
 * before the work starts, so a restart or a second instance never runs one
 * twice. An occurrence missed while the server was down is still run if it is
 * at most a few hours late (saying so); older ones are skipped.
 */

import crypto from 'node:crypto';
import { create, createIfAbsent, find, findOne, getStore } from '../store.js';
import { hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { sendAsAssistant, TIMEZONE } from './checkins.js';
import { cairoInstant } from './reminders.js';

export const SCHEDULES = 'agentSchedules';
const RUNS = 'agentScheduleRuns';
const MAX_ACTIVE = 20;
const MAX_ACTIVE_REPORTS = 10;
/** Late by more than this and the message says so. */
const LATE_MS = 10 * 60_000;
/** Missed by more than this (server down) and the occurrence is skipped. */
const STALE_MS = 6 * 60 * 60_000;
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EVERY = new Set(['day', 'workdays', 'week', 'month']);
/** Egypt's working week: Sunday to Thursday. */
const WORKDAYS = [0, 1, 2, 3, 4];
export const DAY_NAMES = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];

const fail = (code, message = code) => Object.assign(new Error(message), { code });

const clip = (text, max) => {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

/** 'YYYY-MM-DD' of `date` on Cairo's calendar. */
function dayIn(date, timeZone = TIMEZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
}

function addDays(day, count) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

const weekday = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();
const lastDayOfMonth = (day) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** Whether `day` is one of the repeat's days. */
function onDay(repeat, day) {
  switch (repeat.every) {
    case 'day':
      return true;
    case 'workdays':
      return WORKDAYS.includes(weekday(day));
    case 'week':
      return repeat.days.includes(weekday(day));
    case 'month': {
      const dom = Number(day.slice(8, 10));
      return dom === Math.min(repeat.dayOfMonth, lastDayOfMonth(day));
    }
    default:
      return false;
  }
}

/** Checks and tidies what the model passed. Throws a short code on bad input. */
export function normaliseRepeat(raw = {}) {
  const every = String(raw.every || '').trim();
  if (!EVERY.has(every)) throw fail('schedule_bad_repeat', 'every must be one of: day, workdays, week, month.');
  const match = TIME.exec(String(raw.time || '').trim());
  if (!match) throw fail('schedule_bad_time', 'Give "time" as HH:MM on Cairo time (24h).');
  const repeat = { every, time: `${match[1].padStart(2, '0')}:${match[2]}` };
  if (every === 'week') {
    const days = [...new Set((Array.isArray(raw.days) ? raw.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
    if (!days.length) throw fail('schedule_bad_days', 'A weekly schedule needs "days" (0 = Sunday … 6 = Saturday).');
    repeat.days = days;
  }
  if (every === 'month') {
    const dom = Number(raw.dayOfMonth);
    if (!Number.isInteger(dom) || dom < 1 || dom > 31) throw fail('schedule_bad_day_of_month', 'A monthly schedule needs "dayOfMonth" 1–31.');
    repeat.dayOfMonth = dom;
  }
  return repeat;
}

/** The first occurrence strictly after `after` (a Date), or null past `until` / a year ahead. */
export function nextOccurrence(repeat, after, { until = null, timeZone = TIMEZONE } = {}) {
  let day = dayIn(after, timeZone);
  for (let step = 0; step < 400; step += 1, day = addDays(day, 1)) {
    if (until && day > until) return null;
    if (!onDay(repeat, day)) continue;
    const at = cairoInstant(`${day} ${repeat.time}`, timeZone);
    if (at && at.getTime() > after.getTime()) return at;
  }
  return null;
}

function localOf(at, timeZone = TIMEZONE) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(at)
      .map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** «كل يوم ١١:٠٠» — how the repeat reads back to the person. */
export function describeRepeat(repeat) {
  const at = `الساعة ${repeat.time}`;
  switch (repeat.every) {
    case 'day':
      return `كل يوم ${at}`;
    case 'workdays':
      return `كل يوم شغل (الأحد–الخميس) ${at}`;
    case 'week':
      return `كل ${repeat.days.map((d) => DAY_NAMES[d]).join(' و')} ${at}`;
    case 'month':
      return `يوم ${repeat.dayOfMonth} من كل شهر ${at}`;
    default:
      return at;
  }
}

/** A schedule for `user`. Throws a short code on bad input. */
export async function createSchedule(user, { kind = 'remind', text, repeat, until, startDate } = {}, { now = new Date() } = {}) {
  const what = clip(text, 600);
  if (!what) throw fail('schedule_text_required', 'Say what to do or remind them of.');
  if (!['remind', 'report'].includes(kind)) throw fail('schedule_bad_kind', 'kind must be remind or report.');
  const rule = normaliseRepeat(repeat);
  const end = until ? String(until).trim() : null;
  if (end && !DATE.test(end)) throw fail('schedule_bad_until', 'Give "until" as YYYY-MM-DD.');
  const start = startDate ? String(startDate).trim() : null;
  if (start && !DATE.test(start)) throw fail('schedule_bad_start', 'Give "startDate" as YYYY-MM-DD.');
  const from = start ? new Date(Math.max(now.getTime(), (cairoInstant(`${start} 00:00`) ?? now).getTime() - 1)) : now;
  const nextAt = nextOccurrence(rule, from, { until: end });
  if (!nextAt) throw fail('schedule_never', 'That schedule has no time left before its end date.');

  const mine = await find(SCHEDULES, (item) => item.userId === user.id && !item.cancelledAt && item.nextAt);
  if (mine.length >= MAX_ACTIVE) throw fail('schedule_limit', `They already have ${MAX_ACTIVE} schedules; cancel one first.`);
  if (kind === 'report' && mine.filter((item) => item.kind === 'report').length >= MAX_ACTIVE_REPORTS) {
    throw fail('schedule_limit', `They already have ${MAX_ACTIVE_REPORTS} scheduled reports; cancel one first.`);
  }
  const doc = {
    id: crypto.randomUUID(),
    userId: user.id,
    kind,
    text: what,
    repeat: rule,
    ...(end ? { until: end } : {}),
    nextAt: nextAt.toISOString(),
    nextLocal: localOf(nextAt),
    lastRunAt: null,
    lastStatus: null,
    runs: 0,
    createdAt: now.toISOString(),
    cancelledAt: null,
  };
  await create(SCHEDULES, doc);
  return doc;
}

export function scheduleSummary(doc) {
  return {
    id: doc.id,
    kind: doc.kind,
    text: doc.text,
    repeat: describeRepeat(doc.repeat),
    next: doc.nextLocal ?? null,
    ...(doc.until ? { until: doc.until } : {}),
    ...(doc.lastRunAt ? { lastRun: localOf(new Date(doc.lastRunAt)), lastStatus: doc.lastStatus } : {}),
  };
}

export async function listSchedules(user) {
  const mine = await find(SCHEDULES, (item) => item.userId === user.id && !item.cancelledAt && item.nextAt);
  return mine.sort((a, b) => a.nextAt.localeCompare(b.nextAt)).map(scheduleSummary);
}

export async function cancelSchedule(user, id) {
  const doc = await findOne(SCHEDULES, (item) => item.id === id && item.userId === user.id);
  if (!doc || doc.cancelledAt) return false;
  const store = await getStore();
  await store.update(SCHEDULES, doc.id, { cancelledAt: new Date().toISOString() });
  return true;
}

/** The message a 'remind' schedule sends: a template, no model. */
export function scheduleReminderText(doc, { late = false, due } = {}) {
  return `⏰ فكرتك${late && due ? ` (كان ميعادها ${due.slice(11)})` : ''}: ${doc.text}\n— ${describeRepeat(doc.repeat)}`;
}

/** What Mosaed is told when a 'report' schedule comes due. */
export function reportPrompt(doc, { late = false, due } = {}) {
  return [
    `مهمة مجدولة طلبتها أنا (${describeRepeat(doc.repeat)}):`,
    `«${doc.text}»`,
    '',
    'نفّذها دلوقتي واكتبلي النتيجة نفسها على طول — التقرير أو الملخص بالأرقام اللي رجعت من الأدوات.',
    'ده تشغيل تلقائي في الخلفية: مفيش حد هيرد عليك، فمتسألنيش أسئلة ومتعرضش تعمل حاجة — لو في حاجة ناقصة قول ناقص إيه في سطر.',
    late && due ? `(الميعاد كان ${due.slice(11)} والسيرفر اتأخر — قول ده في أول سطر.)` : '',
  ].filter(Boolean).join('\n');
}

/**
 * The background runner. `runReport(user, prompt, doc)` → { text, blocks? }:
 * in production, Mosaed's own graph, read-only (server/agent/chatAgent.js).
 */
export function createScheduleEngine({ chat, runReport, log = console, deps = {} } = {}) {
  const deliver = deps.deliver ?? ((user, body, meta, files) => sendAsAssistant(chat, user, body, meta, { files }));
  const clock = deps.now ?? (() => new Date());
  const run = deps.runReport ?? runReport;

  async function advance(doc, now) {
    const next = nextOccurrence(doc.repeat, now, { until: doc.until ?? null });
    const store = await getStore();
    const patch = next ? { nextAt: next.toISOString(), nextLocal: localOf(next) } : { nextAt: null, nextLocal: null, endedAt: now.toISOString() };
    await store.update(SCHEDULES, doc.id, patch);
  }

  async function record(doc, patch) {
    const store = await getStore();
    await store.update(SCHEDULES, doc.id, patch);
  }

  async function tick() {
    const now = clock();
    const due = await find(SCHEDULES, (item) => !item.cancelledAt && item.nextAt && Date.parse(item.nextAt) <= now.getTime());
    let sent = 0;
    let skipped = 0;
    for (const doc of due) {
      const { created } = await createIfAbsent(RUNS, { id: `${doc.id}:${doc.nextAt}`, scheduleId: doc.id, userId: doc.userId, at: now.toISOString() });
      if (!created) continue;
      const dueLocal = doc.nextLocal;
      const lateBy = now.getTime() - Date.parse(doc.nextAt);
      // The next time is written before the work, so a crash mid-run never repeats it.
      await advance(doc, now);
      if (lateBy > STALE_MS) {
        skipped += 1;
        await record(doc, { lastStatus: 'skipped_late' });
        continue;
      }
      const user = await findOne('users', (candidate) => candidate.id === doc.userId);
      if (!user || !isActiveUser(user) || hrWorkspaceOnly(user)) {
        await record(doc, { lastStatus: 'user_inactive' });
        continue;
      }
      const late = lateBy > LATE_MS;
      try {
        if (doc.kind === 'report') {
          if (!run) throw new Error('report runner unavailable');
          const out = await run(user, reportPrompt(doc, { late, due: dueLocal }), doc);
          const body = [`📊 ${doc.text}`, String(out?.text || '').trim() || 'مقدرتش أجهّز التقرير المرة دي.'].join('\n\n');
          await deliver(user, body, { schedule: doc.id, ...(out?.blocks?.length ? { blocks: out.blocks } : {}) }, out?.files ?? []);
        } else {
          await deliver(user, scheduleReminderText(doc, { late, due: dueLocal }), { schedule: doc.id });
        }
        sent += 1;
        await record(doc, { lastRunAt: now.toISOString(), lastStatus: 'sent', runs: (doc.runs ?? 0) + 1 });
      } catch (error) {
        log.warn('[schedules] run failed —', error?.message);
        await record(doc, { lastRunAt: now.toISOString(), lastStatus: 'failed' });
        // Say so, rather than leave silence where a report was promised.
        if (doc.kind === 'report') {
          await deliver(user, `📊 ${doc.text}\n\nمقدرتش أجهّز التقرير المجدول المرة دي (حصلت مشكلة عندي). هحاول تاني في ميعاده الجاي، أو اطلبه مني دلوقتي.`, { schedule: doc.id }).catch(() => {});
        }
      }
    }
    return { sent, skipped };
  }

  return { tick };
}

/** Every 30 seconds (server/index.js). Costs one read while nothing is due. */
export function startSchedules({ chat, runReport, log = console, ...options } = {}) {
  const engine = createScheduleEngine({ chat, runReport, log, ...options });
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await engine.tick();
    } catch (error) {
      log.warn('[schedules] pass failed —', error?.message);
    } finally {
      running = false;
    }
  }, 30_000);
  timer.unref?.();
  return { ...engine, stop: () => clearInterval(timer) };
}

const REPEAT_SCHEMA = {
  type: 'object',
  description: 'When it repeats, on Cairo time.',
  properties: {
    every: { type: 'string', enum: ['day', 'workdays', 'week', 'month'], description: 'day = every day; workdays = Sunday–Thursday; week = on "days"; month = on "dayOfMonth".' },
    time: { type: 'string', description: 'HH:MM, 24h, Cairo («١١ الصبح» → 11:00, «٣ العصر» → 15:00, «٩ بالليل» → 21:00).' },
    days: { type: 'array', items: { type: 'integer' }, description: 'For every=week: 0 = Sunday (الأحد), 1 = Monday, … 4 = Thursday, 5 = Friday, 6 = Saturday.' },
    dayOfMonth: { type: 'integer', description: 'For every=month: 1–31 (a short month uses its last day).' },
  },
  required: ['every', 'time'],
  additionalProperties: false,
};

/** The agent's tools: set, list and cancel the person's own recurring schedules. */
export function scheduleTools() {
  return [
    {
      name: 'create_schedule',
      write: true,
      title: 'Schedule something that repeats',
      description:
        'Sets something that REPEATS for the signed-in person («كل يوم»، «كل أسبوع»، «كل حد»، «أول كل شهر»، «يوميًا»). ' +
        'kind "remind": at each time Mosaed writes «⏰ فكرتك: …» (e.g. «فكّرني كل يوم ١١ أراجع الإيميلات»). ' +
        'kind "report": at each time Mosaed itself runs in the background as this person and sends them the answer — a report, figures, a summary of tasks ' +
        '(e.g. «ابعتلي تقرير المبيعات كل يوم ١١ الصبح», «كل حد ٩ ابعتلي ملخص مهام فريقي»); "text" is then the request as Mosaed should carry it out — keep «PDF» / «صورة» in it when they want the report as a file. ' +
        'Background runs only read: never use a schedule to create tasks or send messages to others. ' +
        'One time only (no repeat) → create_reminder instead. No time given → ask «الساعة كام؟».',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['remind', 'report'] },
          text: { type: 'string', description: 'remind: what to remind them of, short, in their words. report: the request in full («تقرير المبيعات النهارده: التحصيل والأوردرات مقابل التارجت لكل وحدة»).' },
          repeat: REPEAT_SCHEMA,
          until: { type: 'string', description: 'Optional last day, YYYY-MM-DD («لحد آخر الشهر»).' },
          startDate: { type: 'string', description: 'Optional first day, YYYY-MM-DD («من الأسبوع الجاي»).' },
        },
        required: ['kind', 'text', 'repeat'],
        additionalProperties: false,
      },
      async run(args, { user }) {
        try {
          const doc = await createSchedule(user, args);
          return { set: true, id: doc.id, kind: doc.kind, repeat: describeRepeat(doc.repeat), first: doc.nextLocal, text: doc.text };
        } catch (error) {
          return { set: false, error: error.message };
        }
      },
    },
    {
      name: 'list_schedules',
      title: 'My schedules',
      description: "The signed-in person's repeating reminders and scheduled reports, with the next time each runs.",
      inputSchema: { type: 'object', properties: {} },
      async run(_args, { user }) {
        return { schedules: await listSchedules(user) };
      },
    },
    {
      name: 'cancel_schedule',
      write: true,
      title: 'Stop a schedule',
      description: 'Stops one of the person’s own repeating reminders or scheduled reports (id from list_schedules).',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      async run(args, { user }) {
        return { cancelled: await cancelSchedule(user, String(args.id || '')) };
      },
    },
  ];
}
