/**
 * Answers that need no model: the three questions people ask Qodo Assistant
 * most about themselves — "my tasks", "my leave balance", "my attendance" —
 * when that is ALL the message says («مهامي»، «رصيد اجازاتي كام»، «بصمتي
 * النهارده»). They are read straight from the same sources the app's tabs
 * use and written from a template, so they cost no tokens and arrive at once.
 *
 * Deliberately strict: every word of the message must be one of the intent's
 * words or plain filler, and short. Anything more («مهامي المتأخرة في مشروع
 * كذا», «خلّي مي تعمل…») goes to the agent as before. "التاسكات" without "my"
 * is not matched either: from an owner or a manager it means the team's.
 */

import { myTasks } from '../selfTasks.js';
import { myAttendance, myLeave } from '../hr/selfService.js';
import { bareName, briefIntent, employeeBrief } from './employeeBrief.js';

const normalise = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

const FILLER = new Set([
  'ايه', 'اي', 'ايش', 'عندي', 'عليا', 'ورايا', 'بتاعتي', 'بتاعي', 'بتوعي', 'هي', 'هو', 'النهارده', 'انهارده', 'دلوقتي', 'كام', 'باقي', 'باقيلي', 'فاضل', 'فاضلي',
  'ليا', 'لي', 'من', 'في', 'يا', 'كودو', 'بوت', 'لو', 'سمحت', 'فضلك', 'وريني', 'اعرض', 'هات', 'شوف', 'قولي', 'قلي', 'ممكن', 'اعرف', 'عايز', 'عاوز', 'كده', 'بقي',
  'الشهر', 'ده', 'دا', 'يوم', 'ايام', 'الايام', 'امتي', 'حاليا', 'و', 'ال',
  'qodo', 'my', 'show', 'me', 'what', 'whats', 'are', 'is', 'the', 'today', 'please', 'how', 'many', 'left', 'do', 'i', 'have', 'this', 'month', 'days', 'list',
]);
const POSSESSIVE = new Set(['بتاعتي', 'بتاعي', 'بتوعي', 'عليا', 'ورايا', 'عندي', 'ليا', 'فاضلي', 'باقيلي', 'my', 'i']);

const INTENTS = {
  tasks: { own: ['مهامي', 'مهماتي', 'تاسكاتي', 'مهمتي', 'تاسكي'], generic: ['مهام', 'المهام', 'تاسكات', 'التاسكات', 'tasks', 'task'] },
  leave: { own: ['اجازاتي', 'اجازتي', 'رصيدي'], generic: ['اجازات', 'الاجازات', 'اجازه', 'الاجازه', 'رصيد', 'الرصيد', 'leave', 'leaves', 'balance', 'vacation', 'vacations'] },
  attendance: { own: ['حضوري', 'بصمتي', 'بصماتي', 'غيابي', 'تاخيري', 'غياباتي'], generic: ['حضور', 'الحضور', 'بصمه', 'البصمه', 'البصمات', 'بصمات', 'attendance', 'غياب', 'الغياب', 'تاخير', 'التاخير'] },
};

/** Which self question this message is, or null. */
export function quickIntent(text) {
  const words = normalise(text);
  if (words.length === 0 || words.length > 7) return null;
  for (const [intent, { own, generic }] of Object.entries(INTENTS)) {
    const mine = words.some((word) => own.includes(word));
    const general = words.some((word) => generic.includes(word));
    const possessive = words.some((word) => POSSESSIVE.has(word));
    if (!mine && !(general && possessive)) continue;
    if (words.every((word) => own.includes(word) || generic.includes(word) || FILLER.has(word))) return intent;
  }
  return null;
}

const plural = (count, one, many) => (count === 1 ? one : many);
const num = (value) => (Number.isInteger(value) ? String(value) : Number(value).toFixed(1));
const clock = (value) => (value === null || value === undefined ? null : typeof value === 'number' ? `${Math.floor(value / 60)}:${String(Math.round(value % 60)).padStart(2, '0')}` : String(value).slice(0, 5));

async function tasksReply(user) {
  const data = await myTasks(user);
  if (data.open.length === 0) return { text: 'مفيش مهام مفتوحة عليك دلوقتي 👌' };
  const due = (task) => (task.overdue ? `متأخرة (كانت ${task.dueDate})` : task.dueToday ? 'النهارده' : task.dueDate ? `لحد ${task.dueDate}` : 'من غير ميعاد');
  const shown = data.open.slice(0, 6);
  const lines = [
    `عندك **${data.counts.open}** ${plural(data.counts.open, 'مهمة مفتوحة', 'مهام مفتوحة')}${data.counts.overdue ? ` — منهم **${data.counts.overdue}** متأخرة` : ''}:`,
    ...shown.map((task) => `• ${task.title} — ${due(task)}${task.state === 'submitted' ? ' (في المراجعة)' : ''}`),
  ];
  if (data.open.length > shown.length) lines.push(`و${data.open.length - shown.length} كمان في تبويب «المهام».`);
  return {
    text: lines.join('\n'),
    blocks: [{ type: 'stats', items: [{ label: 'مفتوحة', value: String(data.counts.open) }, { label: 'متأخرة', value: String(data.counts.overdue) }, { label: 'النهارده', value: String(data.counts.dueToday) }, { label: 'في المراجعة', value: String(data.counts.inReview) }] }],
  };
}

async function leaveReply(user) {
  const data = await myLeave(user);
  if (data.linked === false) return { text: 'حسابك لسه مش مربوط بملفك في HR، فمش قادر أشوف رصيدك. اطلب من الـHR يربطوه.' };
  if (data.connected === false || data.inOdoo === false) return null;
  const lines = [];
  if (data.onLeaveToday) lines.push(`إنت في إجازة النهارده (${data.onLeaveToday.type}).`);
  if (data.balances.length === 0) lines.push('مفيش رصيد إجازات مسجّل ليك في Odoo لسه.');
  else {
    lines.push('رصيد إجازاتك:');
    for (const row of data.balances) lines.push(`• ${row.type}: **${num(row.remaining)}** متبقي من ${num(row.allocated)}${row.pending ? ` (و${num(row.pending)} مستنية موافقة)` : ''}`);
  }
  const waiting = data.requests.filter((leave) => leave.state === 'pending');
  if (waiting.length) lines.push(`عندك ${waiting.length} ${plural(waiting.length, 'طلب', 'طلبات')} مستنية موافقة.`);
  lines.push('تقدر تطلب إجازة من تبويب «الإجازات».');
  return {
    text: lines.join('\n'),
    blocks: data.balances.length ? [{ type: 'stats', items: data.balances.slice(0, 6).map((row) => ({ label: row.type, value: num(row.remaining) })) }] : [],
  };
}

async function attendanceReply(user) {
  const data = await myAttendance(user, {});
  if (data.linked === false) return { text: 'حسابك لسه مش مربوط بملفك في HR، فمش قادر أشوف بصماتك. اطلب من الـHR يربطوه.' };
  if (data.connected === false) return null;
  if (data.found === false) return { text: 'مفيش سجل بصمة على كودك لسه.' };
  const s = data.summary;
  const today = data.today;
  const lines = [];
  if (today?.first) lines.push(`النهارده بصمت الساعة **${clock(today.first)}**${today.last && today.last !== today.first ? ` وآخر بصمة ${clock(today.last)}` : ''}${today.late ? ` (متأخر ${Math.round(today.late)} دقيقة)` : ''}.`);
  else lines.push('لسه مفيش بصمة ليك النهارده.');
  lines.push(`الشهر ده: حضرت ${s.presentDays ?? 0} ${plural(s.presentDays ?? 0, 'يوم', 'أيام')}، اتأخرت ${s.lateDays ?? 0}، وغياب من غير إذن ${s.absentDays ?? 0}.`);
  lines.push('التفاصيل يوم بيوم في تبويب «الحضور».');
  return {
    text: lines.join('\n'),
    blocks: [{ type: 'stats', items: [{ label: 'حضور', value: String(s.presentDays ?? 0) }, { label: 'تأخير', value: String(s.lateDays ?? 0) }, { label: 'غياب', value: String(s.absentDays ?? 0) }, ...(s.attendanceRate !== null ? [{ label: 'نسبة الحضور', value: `${Math.round(s.attendanceRate * 100)}%` }] : [])] }],
  };
}

const REPLIES = { tasks: tasksReply, leave: leaveReply, attendance: attendanceReply };

/** `{ intent, text, blocks }`, or null to let the agent answer. Never throws. */
export async function quickReply(user, text, { log = console } = {}) {
  // The owner asking about one person («تفاصيل إياد»): BiBo's ready analysis + HR, no model (./employeeBrief.js).
  if (user?.role === 'admin' && (briefIntent(text) || bareName(text))) {
    try {
      const brief = await employeeBrief(user, text, { log });
      if (brief) return { intent: 'brief', blocks: [], ...brief };
    } catch (error) {
      log.warn?.('[agent] employee brief failed — the agent answers instead:', error?.message);
    }
  }
  const intent = quickIntent(text);
  if (!intent) return null;
  try {
    const out = await REPLIES[intent](user);
    return out ? { intent, blocks: [], ...out } : null;
  } catch (error) {
    log.warn?.(`[agent] quick ${intent} reply failed — the agent answers instead:`, error?.message);
    return null;
  }
}
