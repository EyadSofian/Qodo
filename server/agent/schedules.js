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
 * kind 'message' sends a chat message the person wrote to the people they
 * named («ابعت لهاني بكرة ٩ الصبح: …»), and kind 'task' creates a task
 * («كل حد الساعة ١٠ اعمل لعمر تاسك يراجع التقارير») — both fixed when the
 * person set them (who, what), run as that person with their own rights, no
 * model at send time; `repeat.every: 'once'` (or `at`) is a single time.
 *
 * A 'report' with `template` (one of ./fixedReports) runs that set report
 * instead: figures computed in code, sent as pictures, no model.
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
import { findPeople } from './people.js';
import { PERMISSIONS, can } from '../../shared/permissions.js';
import { FIXED_REPORT_IDS, FIXED_REPORT_NAMES } from './fixedReports/ids.js';

export const SCHEDULES = 'agentSchedules';
const RUNS = 'agentScheduleRuns';
const MAX_ACTIVE = 20;
const MAX_ACTIVE_REPORTS = 10;
/** Late by more than this and the message says so. */
const LATE_MS = 10 * 60_000;
/** Missed by more than this (server down) and the occurrence is skipped. */
const STALE_MS = 6 * 60 * 60_000;
/** A set report whose source did not answer: tried again this often, this many times. */
const HOLD_RETRY_MS = 20 * 60_000;
const HOLD_TRIES = 3;
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EVERY = new Set(['once', 'day', 'workdays', 'week', 'month']);
const KINDS = ['remind', 'report', 'message', 'task'];
const LOCAL_AT = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})$/;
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
    case 'once':
      return day === repeat.date;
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
  if (!EVERY.has(every)) throw fail('schedule_bad_repeat', 'every must be one of: once, day, workdays, week, month.');
  const match = TIME.exec(String(raw.time || '').trim());
  if (!match) throw fail('schedule_bad_time', 'Give "time" as HH:MM on Cairo time (24h).');
  const repeat = { every, time: `${match[1].padStart(2, '0')}:${match[2]}` };
  if (every === 'once') {
    const date = String(raw.date || '').trim();
    if (!DATE.test(date)) throw fail('schedule_bad_date', 'A one-time schedule needs "date" as YYYY-MM-DD.');
    repeat.date = date;
  }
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
    case 'once':
      return `يوم ${DAY_NAMES[weekday(repeat.date)]} ${repeat.date} ${at}`;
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

/** A message or task schedule's fixed action, checked and tidied. Throws a short code on bad input. */
export function normaliseAction(kind, { message, task } = {}) {
  if (kind === 'message') {
    const recipients = [...new Set((Array.isArray(message?.recipients) ? message.recipients : [message?.recipients]).map((value) => String(value || '').trim()).filter(Boolean))].slice(0, 20);
    if (!recipients.length) throw fail('schedule_recipients_required', 'A scheduled message needs "message.recipients" (who it goes to).');
    const body = String(message?.body || '').trim().slice(0, 2000);
    if (!body) throw fail('schedule_body_required', 'A scheduled message needs "message.body" (the text to send, as they want it sent).');
    return { message: { recipients, body, ...(message?.asAssistant === false ? { asAssistant: false } : message?.asAssistant === true ? { asAssistant: true } : {}) } };
  }
  if (kind === 'task') {
    const title = clip(task?.title, 200);
    if (!title) throw fail('schedule_task_title_required', 'A scheduled task needs "task.title".');
    const dueInDays = task?.dueInDays === undefined || task?.dueInDays === null || task?.dueInDays === '' ? null : Number(task.dueInDays);
    if (dueInDays !== null && (!Number.isInteger(dueInDays) || dueInDays < 0 || dueInDays > 60)) throw fail('schedule_bad_due', '"task.dueInDays" is 0–60 (0 = due the day it is created).');
    const priority = ['low', 'normal', 'high', 'urgent'].includes(task?.priority) ? task.priority : null;
    return {
      task: {
        title,
        ...(task?.description ? { description: clip(task.description, 1000) } : {}),
        ...(task?.assigneeEmail ? { assigneeEmail: String(task.assigneeEmail).trim().toLowerCase() } : {}),
        ...(task?.assigneeName ? { assigneeName: clip(task.assigneeName, 120) } : {}),
        ...(dueInDays !== null ? { dueInDays } : {}),
        ...(priority ? { priority } : {}),
      },
    };
  }
  return {};
}

/** What a message / task schedule does, in a line for lists and confirmations. */
function actionText(kind, action) {
  if (kind === 'message') return `رسالة لـ ${action.message.recipients.join('، ')}: «${clip(action.message.body, 140)}»`;
  if (kind === 'task') return `تاسك${action.task.assigneeName || action.task.assigneeEmail ? ` لـ ${action.task.assigneeName || action.task.assigneeEmail}` : ''}: «${action.task.title}»`;
  return '';
}

/** A schedule for `user`. Throws a short code on bad input. */
export async function createSchedule(user, { kind = 'remind', text, repeat, at, until, startDate, message, task, template } = {}, { now = new Date() } = {}) {
  if (!KINDS.includes(kind)) throw fail('schedule_bad_kind', 'kind must be remind, report, message or task.');
  const fixed = template ? String(template).trim() : null;
  if (fixed && (kind !== 'report' || !FIXED_REPORT_IDS.includes(fixed))) throw fail('schedule_bad_template', `template is for kind "report", one of: ${FIXED_REPORT_IDS.join(', ')}.`);
  if (fixed && !text) text = FIXED_REPORT_NAMES[fixed];
  if (kind === 'task' && !can(user, PERMISSIONS.TASKS_CREATE)) throw fail('schedule_task_not_allowed', 'This person cannot create tasks, so a scheduled task would fail.');
  const action = normaliseAction(kind, { message, task });
  const what = clip(text, 600) || actionText(kind, action);
  if (!what) throw fail('schedule_text_required', 'Say what to do or remind them of.');
  // «بكرة الساعة ٩» once: `at` is the short way to say repeat { every: 'once' }.
  let wanted = repeat;
  if (!wanted && at) {
    const parts = LOCAL_AT.exec(String(at).trim());
    if (!parts) throw fail('schedule_bad_at', 'Give "at" as "YYYY-MM-DD HH:MM" (Cairo).');
    wanted = { every: 'once', date: parts[1], time: parts[2] };
  }
  if (!wanted) throw fail('schedule_when_required', 'Say when: "repeat" for something that repeats, or "at" for one time.');
  const rule = normaliseRepeat(wanted);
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
    ...action,
    ...(fixed ? { template: fixed } : {}),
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
    ...(doc.template ? { template: doc.template } : {}),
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

function addDaysTo(day, count) {
  return addDays(day, count);
}

/**
 * Carry out a message or task schedule as the person: `runAction(user, tool,
 * args)` is their own tool (chat_send_message, create_task), with their own
 * rights. Returns { ok, line } — the line the person reads about it.
 */
async function runFixedAction(doc, user, runAction, now) {
  if (doc.kind === 'message') {
    const out = await runAction(user, 'chat_send_message', { recipients: doc.message.recipients, body: doc.message.body, ...(doc.message.asAssistant !== undefined ? { asAssistant: doc.message.asAssistant } : {}) });
    const sent = Array.isArray(out?.sent) ? out.sent : [];
    const failed = Array.isArray(out?.failed) ? out.failed : [];
    if (out?.error || !sent.length) return { ok: false, line: `⚠️ الرسالة المجدولة لـ ${doc.message.recipients.join('، ')} ما اتبعتتش${out?.error ? `: ${clip(out.error, 160)}` : failed.length ? `: ${failed.map((item) => `${item.to} (${item.error})`).join('، ')}` : '.'}` };
    return { ok: !failed.length, line: `✅ بعتّ رسالتك المجدولة لـ ${sent.join('، ')}${failed.length ? ` — وما وصلتش لـ ${failed.map((item) => item.to).join('، ')}` : ''}.` };
  }
  const today = dayIn(now);
  const out = await runAction(user, 'create_task', {
    title: doc.task.title,
    ...(doc.task.description ? { description: doc.task.description } : {}),
    ...(doc.task.assigneeEmail ? { assigneeEmail: doc.task.assigneeEmail } : doc.task.assigneeName ? { assigneeName: doc.task.assigneeName } : {}),
    ...(doc.task.dueInDays !== undefined ? { dueDate: addDaysTo(today, doc.task.dueInDays) } : {}),
    ...(doc.task.priority ? { priority: doc.task.priority } : {}),
    // One task per occurrence, even if this run is retried.
    externalRef: `schedule:${doc.id}:${doc.nextAt ?? today}`.slice(0, 160),
  });
  if (!out?.created && !out?.duplicate) return { ok: false, line: `⚠️ التاسك المجدول «${doc.task.title}» ما اتعملش${out?.error ? `: ${clip(out.error, 160)}` : '.'}` };
  const who = doc.task.assigneeName || doc.task.assigneeEmail;
  return { ok: true, line: `✅ عملت التاسك المجدول «${doc.task.title}»${who ? ` لـ ${who}` : ''}.` };
}

/**
 * The background runner. `runReport(user, prompt, doc)` → { text, blocks? }:
 * in production, Mosaed's own graph, read-only (server/agent/chatAgent.js).
 * `runAction(user, tool, args)` → the tool's result, for message and task
 * schedules (chatAgent.js createScheduledActionRunner).
 */
export function createScheduleEngine({ chat, runReport, runAction, log = console, deps = {}, background = false } = {}) {
  const deliver = deps.deliver ?? ((user, body, meta, files) => sendAsAssistant(chat, user, body, meta, { files }));
  const clock = deps.now ?? (() => new Date());
  const run = deps.runReport ?? runReport;
  const act = deps.runAction ?? runAction;
  // A set report: computed in code, its pictures sent as files (./fixedReports).
  const runFixed =
    deps.runFixed ??
    (async (user, doc, now) => {
      const { runFixedReport, runFixedReportVideo } = await import('./fixedReports/index.js');
      const { wantsVideo } = await import('./reportVideo/render.js');
      // REPORT_VIDEOS=sales,leads: those go as a video, when every figure checks out.
      if (wantsVideo(doc.template)) return runFixedReportVideo(doc.template, { user, now, chat });
      return runFixedReport(doc.template, { user, now, chat });
    });
  // A video that fell back to pictures because a figure did not check out: whoever looks after the reports hears why.
  const alertFailedChecks =
    deps.alertFailedChecks ??
    (async (doc, user, out) => {
      const emails = String(process.env.REPORT_ALERT_EMAILS || '').split(/[\s,]+/).map((email) => email.trim().toLowerCase()).filter(Boolean);
      const lines = (out.failed ?? []).map((check) => `• ${check.detail}`).join('\n');
      log.warn(`[schedules] ${doc.template} video held back for ${user.id} — ${(out.failed ?? []).map((check) => check.id).join(', ') || out.videoError}`);
      for (const email of emails) {
        const watcher = await findOne('users', (candidate) => String(candidate.email || '').toLowerCase() === email);
        if (!watcher) continue;
        const why = out.held ? `مصدر البيانات ما ردّش:\n${lines}` : out.failed?.length ? `أرقام ما اتطابقتش:\n${lines}` : `الفيديو ما اتعملش: ${out.videoError}`;
        const what = out.held ? 'اتأجل — ما اتبعتش حاجة لسه' : 'ما اتبعتش — اتبعتت الصور بداله';
        await deliver(watcher, `⚠️ فيديو «${FIXED_REPORT_NAMES[doc.template] ?? doc.text}» لـ ${user.name} ${what}.\n${why}`, { schedule: doc.id }).catch(() => {});
      }
    });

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

  let slow = Promise.resolve();

  /** One set report: built, checked, sent (or held, or failed) and recorded. → true when sent. */
  async function runTemplate(doc, user, now, { late, dueLocal }) {
    try {
      const out = await runFixed(user, doc, now);
      if (out?.held) {
        // A source did not answer: send nothing now, try again in 20 minutes (three times), and say so to whoever looks after the reports.
        const tries = (doc.heldFor === doc.nextAt ? doc.heldTries ?? 0 : 0) + 1;
        const retry = tries <= HOLD_TRIES ? new Date(now.getTime() + HOLD_RETRY_MS) : null;
        await record(doc, { lastRunAt: now.toISOString(), lastStatus: 'held', heldFor: retry ? retry.toISOString() : null, heldTries: retry ? tries : 0, ...(retry ? { nextAt: retry.toISOString(), nextLocal: localOf(retry) } : {}) });
        await alertFailedChecks(doc, user, { ...out, failed: [...(out.failed ?? []), { id: 'retry', detail: retry ? `هحاول تاني ${localOf(retry).slice(11)} (محاولة ${tries} من ${HOLD_TRIES})` : 'وقفت المحاولات النهارده — التقرير ما اتبعتش' }] }).catch(() => {});
        return false;
      }
      // A video is not «(صورتين)»: the name without the picture count.
      const name = String(FIXED_REPORT_NAMES[doc.template] ?? doc.text).replace(out?.video ? /\s*\([^)]*صور[^)]*\)\s*$/ : /$^/, '');
      const head = `${out?.video ? '🎬' : '📊'} ${name}${late && dueLocal ? ` (كان ميعاده ${dueLocal.slice(11)})` : ''}`;
      await deliver(user, [head, String(out?.text || '').trim()].filter(Boolean).join('\n\n'), { schedule: doc.id }, out?.files ?? []);
      if (out && out.video === false) await alertFailedChecks(doc, user, out).catch(() => {});
      await record(doc, { lastRunAt: now.toISOString(), lastStatus: 'sent', runs: (doc.runs ?? 0) + 1 });
      return true;
    } catch (error) {
      log.warn('[schedules] set report failed —', error?.message);
      await record(doc, { lastRunAt: now.toISOString(), lastStatus: 'failed' }).catch(() => {});
      await deliver(user, `📊 ${doc.text}\n\nمقدرتش أجهّز التقرير المجدول المرة دي (حصلت مشكلة عندي). هحاول تاني في ميعاده الجاي، أو اطلبه مني دلوقتي.`, { schedule: doc.id }).catch(() => {});
      return false;
    }
  }

  async function tick() {
    let queued = 0;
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
        if (doc.kind === 'message' || doc.kind === 'task') {
          if (!act) throw new Error('action runner unavailable');
          const done = await runFixedAction(doc, user, act, now);
          // A one-time one is confirmed; a repeating one speaks up only when it failed.
          if (!done.ok || doc.repeat.every === 'once') {
            await deliver(user, `${done.line}${late && dueLocal ? ` (كان ميعادها ${dueLocal.slice(11)})` : ''}`, { schedule: doc.id }).catch(() => {});
          }
          if (!done.ok) {
            await record(doc, { lastRunAt: now.toISOString(), lastStatus: 'failed' });
            continue;
          }
          sent += 1;
          await record(doc, { lastRunAt: now.toISOString(), lastStatus: 'sent', runs: (doc.runs ?? 0) + 1 });
          continue;
        }
        if (doc.kind === 'report' && doc.template) {
          // A set report can take minutes (a video): in production it runs on its own queue,
          // so everyone else's reminders and messages are not kept waiting behind it.
          const job = () => runTemplate(doc, user, now, { late, dueLocal });
          if (background) {
            slow = slow.then(job, job);
            queued += 1;
          } else if (await job()) sent += 1;
          continue;
        } else if (doc.kind === 'report') {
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
        } else if (doc.kind === 'message' || doc.kind === 'task') {
          await deliver(user, `⚠️ ${doc.kind === 'message' ? 'الرسالة المجدولة' : 'التاسك المجدول'} (${doc.text}) ما اتنفذش المرة دي — حصلت مشكلة عندي.`, { schedule: doc.id }).catch(() => {});
        }
      }
    }
    return { sent, skipped, ...(queued ? { queued } : {}) };
  }

  return { tick };
}

/** Every 30 seconds (server/index.js). Costs one read while nothing is due. */
export function startSchedules({ chat, runReport, runAction, log = console, ...options } = {}) {
  const engine = createScheduleEngine({ chat, runReport, runAction, log, background: true, ...options });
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
    every: { type: 'string', enum: ['once', 'day', 'workdays', 'week', 'month'], description: 'once = one time on "date"; day = every day; workdays = Sunday–Thursday; week = on "days"; month = on "dayOfMonth".' },
    date: { type: 'string', description: 'For every=once: YYYY-MM-DD (from the list of next days).' },
    time: { type: 'string', description: 'HH:MM, 24h, Cairo («١١ الصبح» → 11:00, «٣ العصر» → 15:00, «٩ بالليل» → 21:00).' },
    days: { type: 'array', items: { type: 'integer' }, description: 'For every=week: 0 = Sunday (الأحد), 1 = Monday, … 4 = Thursday, 5 = Friday, 6 = Saturday.' },
    dayOfMonth: { type: 'integer', description: 'For every=month: 1–31 (a short month uses its last day).' },
  },
  required: ['every', 'time'],
  additionalProperties: false,
};

/**
 * Who a scheduled message or task is for, checked now — not at send time,
 * when nobody is there to say which «مي». Names become the exact name (or
 * e-mail) the directory holds. Returns { action } or { error, ambiguous? }.
 */
export async function resolveActionPeople(user, kind, action, { lookup = findPeople } = {}) {
  const resolveOne = async (name) => {
    if (/^[^\s@]+@[^\s@]+$/.test(name)) return { value: name.toLowerCase() };
    const { matches, ambiguous } = await lookup(user, name);
    if (!matches.length) return { error: `Nobody you can reach goes by «${name}».` };
    if (ambiguous && matches.length > 1) return { error: `«${name}» fits more than one person: ${matches.slice(0, 5).map((match) => match.user.name).join('، ')} — ask which one.`, ambiguous: true };
    return { value: matches[0].user.email || matches[0].user.name, name: matches[0].user.name };
  };
  if (kind === 'message') {
    const recipients = [];
    const names = [];
    for (const name of action.message.recipients) {
      const found = await resolveOne(name);
      if (found.error) return found;
      recipients.push(found.value);
      names.push(found.name ?? found.value);
    }
    return { action: { message: { ...action.message, recipients } }, names };
  }
  if (kind === 'task' && (action.task.assigneeName || action.task.assigneeEmail)) {
    const found = await resolveOne(action.task.assigneeEmail || action.task.assigneeName);
    if (found.error) return found;
    const { assigneeName: _name, assigneeEmail: _email, ...rest } = action.task;
    return { action: { task: { ...rest, ...(found.value.includes('@') ? { assigneeEmail: found.value } : {}), assigneeName: found.name ?? found.value } }, names: [found.name ?? found.value] };
  }
  return { action, names: [] };
}

/** The agent's tools: set, list and cancel the person's own recurring schedules. */
export function scheduleTools() {
  return [
    {
      name: 'create_schedule',
      write: true,
      title: 'Schedule a message, a task, a reminder or a report',
      description:
        'Sets something to happen LATER at a set time — once («بكرة الساعة ٩»: at) or repeating («كل يوم»، «كل حد»، «أول كل شهر»: repeat). ' +
        'kind "message": at that time Mosaed sends a chat message to the people named, as this person (e.g. «ابعت لهاني بكرة ٩ الصبح: متنساش الاجتماع», «كل خميس ٤ ابعت للفريق يسلّموا التقارير») — message.recipients (names as said, or e-mails), message.body (the text to send, written as it should arrive). ' +
        'kind "task": at that time a task is created (e.g. «كل حد الساعة ١٠ اعمل لعمر تاسك يراجع تقارير الأسبوع», «يوم ١ في الشهر اعملي تاسك أقفل المرتبات») — task.title, task.assigneeName (or nobody = themselves), task.dueInDays (0 = due that same day). ' +
        'kind "remind": «⏰ فكرتك: …» to the person themselves on a repeat (one time → create_reminder). ' +
        'kind "report": Mosaed runs in the background as this person and sends them the answer — figures, a summary of tasks ' +
        '(e.g. «ابعتلي تقرير المبيعات كل يوم ١١ الصبح»); "text" is then the request in full — keep «PDF» / «صورة» in it when they want a file. A report only reads. ' +
        'Who and what are fixed now: names are checked now, and a name that fits several people comes back as a question. Something to send or create RIGHT NOW is chat_send_message / create_task, not this. No time given → ask «الساعة كام؟».',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['message', 'task', 'remind', 'report'] },
          template: {
            type: 'string',
            enum: FIXED_REPORT_IDS,
            description: `kind "report" only: one of the set daily reports, sent as pictures with figures computed in code (no "text" needed) — ${FIXED_REPORT_IDS.map((id) => `${id} = ${FIXED_REPORT_NAMES[id]}`).join('; ')}. Use it whenever the report they want is one of these.`,
          },
          text: { type: 'string', description: 'remind: what to remind them of, short, in their words. report: the request in full («تقرير المبيعات النهارده: التحصيل والأوردرات مقابل التارجت لكل وحدة»). message/task: optional, a short label.' },
          at: { type: 'string', description: 'One time: "YYYY-MM-DD HH:MM" on Cairo time (dates from the list of next days).' },
          repeat: REPEAT_SCHEMA,
          message: {
            type: 'object',
            description: 'For kind "message".',
            properties: {
              recipients: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20, description: 'Each person by name as they said it, or work e-mail.' },
              body: { type: 'string', description: 'The message exactly as it should arrive, in the recipients\' language.' },
              asAssistant: { type: 'boolean', description: 'Admins: send as Mosaed (default) or false to send as themselves.' },
            },
            required: ['recipients', 'body'],
            additionalProperties: false,
          },
          task: {
            type: 'object',
            description: 'For kind "task".',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              assigneeName: { type: 'string', description: 'Who it is for, as they said it; leave out for themselves.' },
              dueInDays: { type: 'integer', description: 'Due this many days after it is created (0 = the same day).' },
              priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] },
            },
            required: ['title'],
            additionalProperties: false,
          },
          until: { type: 'string', description: 'Optional last day, YYYY-MM-DD («لحد آخر الشهر»).' },
          startDate: { type: 'string', description: 'Optional first day, YYYY-MM-DD («من الأسبوع الجاي»).' },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      async run(args, { user }) {
        try {
          let input = args;
          let names = [];
          if (args.kind === 'message' || args.kind === 'task') {
            const resolved = await resolveActionPeople(user, args.kind, normaliseAction(args.kind, args));
            if (resolved.error) return { set: false, error: resolved.error, ...(resolved.ambiguous ? { ambiguous: true } : {}) };
            input = { ...args, ...resolved.action };
            names = resolved.names;
          }
          const doc = await createSchedule(user, input);
          return {
            set: true,
            id: doc.id,
            kind: doc.kind,
            ...(doc.template ? { template: doc.template } : {}),
            repeat: describeRepeat(doc.repeat),
            first: doc.nextLocal,
            text: doc.text,
            ...(names.length ? { to: names } : {}),
            ...(doc.repeat.every === 'once' ? { note: 'One time: they get a ✅ line in their Mosaed chat when it is done.' } : {}),
          };
        } catch (error) {
          return { set: false, error: error.message };
        }
      },
    },
    {
      name: 'list_schedules',
      title: 'My schedules',
      description: "The signed-in person's scheduled messages and tasks, repeating reminders and scheduled reports, with the next time each runs.",
      inputSchema: { type: 'object', properties: {} },
      async run(_args, { user }) {
        return { schedules: await listSchedules(user) };
      },
    },
    {
      name: 'cancel_schedule',
      write: true,
      title: 'Stop a schedule',
      description: 'Stops one of the person’s own scheduled messages, tasks, repeating reminders or reports (id from list_schedules).',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      async run(args, { user }) {
        return { cancelled: await cancelSchedule(user, String(args.id || '')) };
      },
    },
  ];
}
