/**
 * «تفاصيل إياد» / «إياد بيعمل إيه النهارده» / «ملخص مي امبارح» — one person's
 * brief for the owner, instantly and with no model:
 *
 *   1. BiBo first (the priority): the day BiBo already analysed — summary,
 *      score, active / focus / idle, what they worked on (a coloured
 *      `work` block: activities by kind, no links or screenshots),
 *      highlights and concerns.
 *   2. Then HR: in today or not (first punch), on leave, the month's late days
 *      and absences, leave left, leave coming up or waiting for approval.
 *
 * Both are read straight from their sources in parallel (BiBo answers in
 * well under a second, ready-made) and written from a template, so the reply
 * is fast and costs no tokens. Only for the owner (role admin): BiBo is
 * the owner's alone, as for the agent's BiBo tools. Anything this does not
 * recognise — or a name it cannot place — goes to the agent as before.
 */

import { findPeople } from './people.js';
import { organizationState } from '../hrModule.js';
import { organizationOf } from '../../shared/organization.js';
import { employeeSnapshot, searchPeople } from '../hr/attendance.js';
import { biboAiConfig, biboDay, biboPersonFor, biboTeam } from '../biboAi.js';
import { matchPeople } from '../../shared/personMatch.js';
import { closingAmounts } from '../../shared/payrollClosing.js';
import { PERMISSIONS, can } from '../../shared/permissions.js';
import { find } from '../store.js';
import { wallClock } from './checkins.js';
import { arabicNameOf, nameDirectory, personByName } from './names.js';

const norm = (text) =>
  String(text || '')
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/[؟?!.،,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// «تفاصيل X», «اي اخبار X», «ايه الاخبار مع X», «عايز اعرف اخبار X», «طمني على X».
const LEAD = /^(?:(?:ممكن|عايز|عاوز|هات|هاتلي|اديني|وريني|قولي|قلي|شوف|شوفلي)\s+)?(?:(?:اعرف|تقولي|تشوف|تجيب|تجيبلي)\s+)?(?:(?:اي|ايه)\s+)?(?:ال)?(?:تفاصيل|ملخص|سمري|سامري|summary|تقرير|اخبار|يوم|بيانات|نشاط|شغل|موقف)\s+(.+)$/i;
const CHECK_ON = /^(?:(?:ممكن|عايز|عاوز)\s+)?(?:طمني|طمنى|تطمني|طمنا|اسال|اسأل|سؤال)\s+(?:على|علي|عن)\s+(.+)$/i;
const TAIL = /^(.+?)\s+(?:بيعمل|بتعمل|عمل|عملت|عامل|عامله|بيشتغل|بتشتغل|اشتغل|اشتغلت|كان بيعمل|كانت بتعمل)\s+(?:ايه|اي|على ايه|علي ايه|ازاي)(?:\s+(?:النهارده|انهارده|امبارح|دلوقتي|اليوم))?$/i;
// «X اخباره ايه», «X ايه اخباره النهارده».
const NEWS_TAIL = /^(.+?)\s+(?:(?:ايه|اي)\s+)?(?:اخباره|اخبارها|اخبارهم|موقفه|موقفها)(?:\s+(?:ايه|اي))?(?:\s+(?:النهارده|انهارده|امبارح|دلوقتي|اليوم))?$/i;
const WHEN = /\s*(?:النهارده|انهارده|امبارح|دلوقتي|اليوم|today|yesterday)\s*$/i;
// Words around the name that are not part of it: «اخبار محمد ايه», «تفاصيل عن محمد».
const TRAIL = /\s+(?:ايه|اي|كده|بقى|بقي|لو سمحت|من فضلك|please)$/i;
const ABOUT = /^(?:عن|مع|بتاع|بتاعة|بتاعت|على|علي)\s+/;
const FILLER_NAME = /^(?:ال)?(?:موظف|زميل|استاذ|أستاذ|بشمهندس|م)\s+/;
const NOT_A_NAME = /(?:^|\s)(?:ازيك|ازيكم|ازيكو|اهلا|هاي|هلو|السلام|سلام|صباح|مساء|مساعد|mosaed|انت|انتي|انتو|انتم|احنا|انا|الدنيا|الحال|الاحوال|الجو|يا|يابا|يسطا|حبيبي|حبيبتي|حضرتك|بقولك)(?:\s|$)/i;

/**
 * Just a name («Abdel-Rahman Tarek», «سلاف علي»): one to four words, letters
 * only. Answered as a brief only when Qodo's directory knows exactly one such
 * person (see employeeBrief) — so «تمام» or «مهامي» never become one.
 */
export function bareName(text) {
  const value = String(text || '').replace(/[؟?!.،,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!value || value.length > 60 || !/^[\p{L}\-' ]+$/u.test(value)) return null;
  const words = value.split(' ');
  if (words.length > 4) return null;
  return { name: norm(value), raw: value, day: 'today', bare: true };
}

/** `{ name, raw, day: 'today' | 'yesterday' }` when the message asks for one person's brief, else null. `raw` keeps the spelling typed (BiBo's search tells «إياد» from «اياد»). */
export function briefIntent(text) {
  const original = String(text || '').replace(/[؟?!.،,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const value = norm(text);
  if (!value || value.length > 80) return null;
  const day = /امبارح|yesterday/i.test(value) ? 'yesterday' : 'today';
  const strict = value.match(LEAD) ?? value.match(CHECK_ON);
  const found = strict ?? value.match(TAIL) ?? value.match(NEWS_TAIL);
  let name = found?.[1] ?? null;
  if (!name) return null;
  // Peel what sits around the name, in any order: «اخبار محمد عطيه النهارده ايه».
  for (let before = ''; before !== name; ) {
    before = name;
    name = name.replace(WHEN, '').replace(TRAIL, '').replace(ABOUT, '').replace(FILLER_NAME, '').trim();
  }
  // A name is one to four words, not a sentence or a thing («تفاصيل المشروع الجديد بتاع الحملات»).
  if (!name || name.split(' ').length > 4 || /مشروع|حمل|تاسك|مهم|كورس|فريق|قسم|شركه|شركة|مبيعات|الشهر|السنه|شغل|الدنيا|الموضوع|السيستم|العملا|التارجت|البيع|الاداره|الادارة/.test(name)) return null;
  // A greeting, or talking to Mosaed itself, is not a name: «ازيك يا مساعد عامل ايه», «انت عامل ايه», «الحال ايه».
  if (NOT_A_NAME.test(name)) return null;
  // The same words as typed: normalising keeps the word count, so the name sits at the same place.
  const words = value.split(' ');
  const typed = original.replace(/[ـ]/g, '').split(' ');
  const parts = name.split(' ');
  const at = words.findIndex((_, index) => parts.every((part, offset) => words[index + offset] === part));
  const raw = at >= 0 && typed.length === words.length ? typed.slice(at, at + parts.length).join(' ') : name;
  // «X عامل ايه» / «X اخباره ايه» are loose: when nobody is called X, Mosaed answers, not «مش لاقي حد».
  return { name, raw, day, ...(strict ? {} : { loose: true }) };
}

/* ── wording ──────────────────────────────────────────────────────── */

const VERDICT = { good: 'كويس', on_track: 'ماشي كويس', excellent: 'ممتاز', watch: 'محتاج متابعة', needs_attention: 'محتاج متابعة', low: 'ضعيف', poor: 'ضعيف', insufficient_data: 'مفيش بيانات كفاية' };
const VERDICT_TONE = { good: 'good', on_track: 'good', excellent: 'good', watch: 'warning', needs_attention: 'warning', low: 'bad', poor: 'bad' };
const PATTERN = { deep_focus: 'تركيز عميق', communicator: 'تواصل كتير', fragmented: 'شغل متقطّع', steady: 'ثابت', light_day: 'يوم خفيف', mixed: 'مختلط' };
const MATCH = { matches: 'شغله مطابق لوظيفته', partly: 'شغله مطابق لوظيفته جزئيًا', does_not_match: 'شغله مش مطابق لوظيفته', not_enough_data: '' };
const STATUS = { ontime: 'حاضر في الموعد', present: 'حاضر', in: 'موجود دلوقتي', late: 'حاضر ومتأخر', excused: 'متأخر بإذن', incomplete: 'بصمة ناقصة', absent: 'غايب', pending: 'لسه ماجاش', leave: 'في إجازة', away: 'مأمورية / من البيت', off: 'إجازة أسبوعية', holiday: 'عطلة', extra: 'يوم إضافي', exempt: 'غير ملزم ببصمة' };

const hours = (value) => (Number.isFinite(Number(value)) ? `${Math.round(Number(value) * 10) / 10} س` : '—');
const pct = (value) => (Number.isFinite(Number(value)) ? `${Math.round(Number(value))}%` : '—');
const clock = (value) => (value ? String(value).slice(0, 5) : null);
const clip = (value, max) => (String(value).length > max ? `${String(value).slice(0, max - 1)}…` : String(value));

/* ── the two halves ───────────────────────────────────────────────── */

/**
 * Was the person off on `day`? Odoo first: approved leave covering the day
 * (an «away» type — mission, from home — is not off), then a leave request
 * still waiting for approval, then the fingerprint's own verdict for today
 * (weekly day off, public holiday), then Egypt's weekend (Friday, Saturday).
 * An idle day in BiBo is read against this before anyone is called idle.
 */
export function offOn(snapshot, day, { today = wallClock().day } = {}) {
  const timeOff = snapshot?.timeOff ?? {};
  const reportRequest = timeOff.reportDay === day ? timeOff.onReportDay : null;
  const approved = [reportRequest?.approved ? reportRequest : null, timeOff.onLeaveToday, ...(timeOff.takenThisYear ?? []), ...(timeOff.upcoming ?? [])].filter(Boolean);
  const covers = (leave) => leave.from && leave.to && leave.from <= day && leave.to >= day;
  const leave = approved.find((entry) => covers(entry) && !entry.away && !entry.partial);
  if (leave) return { kind: 'leave', type: leave.type, from: leave.from, to: leave.to };
  const away = approved.find((entry) => covers(entry) && entry.away && !entry.partial);
  if (away) return { kind: 'away', type: away.type, from: away.from, to: away.to };
  if (reportRequest?.approved && reportRequest.partial) return { kind: 'partial', type: reportRequest.type };
  const pending = reportRequest && !reportRequest.approved ? reportRequest : (timeOff.pending ?? []).find(covers);
  if (pending) return { kind: 'pending', type: pending.type, from: pending.from, to: pending.to };
  const effective = day === today ? snapshot?.attendance?.today?.effective : null;
  if (effective === 'leave') return { kind: 'leave', type: '' };
  if (effective === 'away') return { kind: 'away', type: '' };
  if (effective === 'holiday') return { kind: 'holiday' };
  if (effective === 'off') return { kind: 'weekend' };
  if (effective && snapshot?.attendance?.today?.date === day) return null;
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (weekday === 5 || weekday === 6) return { kind: 'weekend' };
  return null;
}

const range = (off) => (off.from && off.to && off.to !== off.from ? ` (${off.from} → ${off.to})` : '');

/** What an empty BiBo day means, once Odoo has been asked. */
function idleReason(off, label, { checked }) {
  const when = label === 'النهارده' ? 'النهارده' : `يوم ${label}`;
  if (off?.kind === 'leave') return `• BiBo ${label}: مفيش شغل على الجهاز — وده طبيعي: **في إجازة ${when}**${off.type ? ` (${off.type})` : ''}${range(off)} حسب Odoo.`;
  if (off?.kind === 'pending') return `• BiBo ${label}: مفيش شغل على الجهاز — وعنده **طلب إجازة لليوم ده لسه مستني موافقة** في Odoo${off.type ? ` (${off.type})` : ''}${range(off)}.`;
  if (off?.kind === 'partial') return `• BiBo ${label}: مفيش نشاط كفاية على الجهاز — وفيه **إجازة أو إذن جزئي معتمد**${off.type ? ` (${off.type})` : ''} في Odoo.`;
  if (off?.kind === 'away') return `• BiBo ${label}: مفيش شغل على الجهاز — ومسجّل له **${off.type || 'مأمورية / من البيت'}** ${when} في Odoo.`;
  if (off?.kind === 'holiday') return `• BiBo ${label}: مفيش شغل على الجهاز — ${when} **عطلة رسمية**.`;
  if (off?.kind === 'weekend') return `• BiBo ${label}: مفيش شغل على الجهاز — ${when} **إجازة أسبوعية**.`;
  return `• BiBo ${label}: مفيش نشاط كفاية على الجهاز${checked ? ` — **ومش متسجّل له إجازة ${when} في Odoo**` : ''}.`;
}

/** An app worked in, by name: never a page, a link or a screen. */
const appsOf = (task) => [...new Set((Array.isArray(task.evidence) ? task.evidence : []).filter((item) => !item.url && item.kind === 'app').map((item) => item.source || item.title).filter(Boolean))].slice(0, 3);

/**
 * BiBo's half: the headline above the cards, then one `work` block — the
 * summary, what kind of day it was, the time split by how it relates to the
 * job, each activity (when, what, in which app) and the highlights. What they
 * worked on only: no links and no screenshots (the owner's call, 2026-12-09).
 */
function biboPart(day, { off = null, checked = false } = {}) {
  const lines = [];
  const blocks = [];
  if (!day) return { lines: ['• BiBo: مش موجود في BiBo (مفيش جهاز متتبَّع بالاسم أو الإيميل ده).'], blocks };
  const metrics = day.metrics ?? {};
  const work = day.work ?? null;
  const analysis = day.analysis ?? null;
  const verdict = metrics.verdict;
  const label = day.day === wallClock().day ? 'النهارده' : day.day;
  // Idle all day: before saying so, Odoo is asked whether they were off (offOn).
  const idleDay = verdict === 'insufficient_data' || !metrics.active_hours || Number(metrics.active_hours) < 0.5 || (Number(metrics.idle_pct) >= 85 && Number(metrics.active_hours) < 2);
  if (idleDay && (off || checked)) {
    lines.push(`${idleReason(off, label, { checked })}${!off && label === 'النهارده' ? ' (تقدر تسأل عن «امبارح»)' : ''}`);
    return { lines, blocks };
  }
  if (idleDay) {
    if (label === 'النهارده' && !day.final) {
      lines.push(`• BiBo ${label}: مفيش نشاط كفاية على الجهاز لسه. (تقدر تسأل عن «امبارح»)`);
    } else {
      lines.push(`${idleReason(null, label, { checked })}${label === 'النهارده' ? ' (تقدر تسأل عن «امبارح»)' : ''}`);
    }
    return { lines, blocks };
  }
  const window = metrics.first_activity ? ` · من ${clock(metrics.first_activity)} لـ ${clock(metrics.last_activity)}` : '';
  // The headline sits above the cards (the chat draws them under the first paragraph).
  const headline = `BiBo ${label}${day.final ? '' : ' (لحد دلوقتي)'}${window} — **${VERDICT[verdict] ?? verdict ?? ''}**`;
  blocks.push({
    type: 'stats',
    items: [
      { label: 'الدرجة', value: metrics.score === null || metrics.score === undefined ? '—' : `${metrics.score}/100` },
      { label: 'ساعات نشاط', value: hours(metrics.active_hours) },
      { label: 'تركيز', value: pct(metrics.focus_pct) },
      { label: 'خمول', value: pct(metrics.idle_pct) },
    ],
  });
  const tasks = (work?.tasks ?? []).filter((task) => Number(task.minutes) > 0).sort((a, b) => b.minutes - a.minutes).slice(0, 6);
  const tags = [
    work?.match && MATCH[work.match] ? MATCH[work.match] : null,
    day.behavior?.pattern && PATTERN[day.behavior.pattern] ? `نمط اليوم: ${PATTERN[day.behavior.pattern]}` : null,
    metrics.core_hours ? `شغل أساسي ${hours(metrics.core_hours)}` : null,
    metrics.non_work_hours >= 0.25 ? `مش شغل ${hours(metrics.non_work_hours)}` : null,
  ].filter(Boolean);
  const highlights = (analysis?.highlights ?? []).slice(0, 3).map((item) => clip(item, 190));
  if (tasks.length) {
    blocks.push({
      type: 'work',
      title: label === 'النهارده' ? 'اشتغل على إيه النهارده' : `اشتغل على إيه يوم ${label}`,
      ...(analysis?.summary ? { summary: clip(analysis.summary, 470) } : {}),
      tags,
      items: tasks.map((task) => ({
        title: clip(task.title, 68),
        minutes: Math.round(task.minutes),
        kind: task.relation,
        ...(task.first ? { from: clock(task.first), to: clock(task.last) ?? clock(task.first) } : {}),
        ...(task.detail ? { detail: clip(task.detail, 250) } : {}),
        apps: appsOf(task),
      })),
      highlights,
    });
  } else {
    if (analysis?.summary) lines.push(clip(analysis.summary, 420));
    if (tags.length) lines.push(`• ${tags.join(' · ')}`);
    for (const item of highlights) lines.push(`• ${item}`);
  }
  const concerns = (analysis?.concerns ?? []).slice(0, 2);
  if (off?.kind === 'leave' || off?.kind === 'pending') {
    // Worked on a day off: say that, not «low score».
    blocks.push({ type: 'note', tone: 'info', text: off.kind === 'leave' ? `اليوم ده مسجّل له إجازة في Odoo${off.type ? ` (${off.type})` : ''} — والجهاز عليه شغل.` : `عنده طلب إجازة لليوم ده لسه مستني موافقة في Odoo — والجهاز عليه شغل.` });
  } else if (concerns.length) blocks.push({ type: 'note', tone: 'warning', text: clip(concerns.join(' — '), 380) });
  else if (VERDICT_TONE[verdict] === 'bad') blocks.push({ type: 'note', tone: 'bad', text: `درجة اليوم ${VERDICT[verdict]}.` });
  return { headline, lines, blocks };
}

function hrPart(snapshot) {
  if (!snapshot) return { lines: ['• مفيش ملف HR مربوط بالاسم ده.'], blocks: [] };
  const lines = [];
  const attendance = snapshot.attendance ?? {};
  const timeOff = snapshot.timeOff ?? {};
  const today = attendance.today ?? null;
  const onLeave = timeOff.onLeaveToday;
  if (onLeave && !onLeave.away) lines.push(`• النهارده: **في إجازة** (${onLeave.type}${onLeave.to && onLeave.to !== onLeave.from ? ` لحد ${onLeave.to}` : ''}).`);
  else if (today) {
    const status = STATUS[today.effective] ?? today.effective;
    lines.push(`• النهارده: **${status}**${today.first ? ` — أول بصمة ${clock(today.first)}${today.last && today.last !== today.first ? `، آخر بصمة ${clock(today.last)}` : ''}` : ''}${today.late ? ` (متأخر ${Math.round(today.late)} د)` : ''}.`);
  } else if (attendance.found === false) lines.push('• النهارده: مفيش سجل بصمة على الكود ده.');
  if (attendance.presentDays !== undefined) {
    lines.push(`• الشهر ده: حضر ${attendance.presentDays ?? 0} يوم، اتأخر ${attendance.lateDays ?? 0}، غياب من غير إذن ${attendance.unexcusedAbsences ?? 0}${attendance.leaveDays ? `، إجازة ${attendance.leaveDays}` : ''}.`);
  }
  const balances = (timeOff.balances ?? []).filter((row) => row.allocated > 0 && Math.round(row.remaining * 10) !== 0).slice(0, 3);
  if (balances.length) lines.push(`• رصيد الإجازات: ${balances.map((row) => `${row.type} ${Math.round(row.remaining * 10) / 10}`).join('، ')}.`);
  const upcoming = (timeOff.upcoming ?? []).slice(0, 2);
  if (upcoming.length) lines.push(`• إجازات جاية: ${upcoming.map((leave) => `${leave.type} ${leave.from}${leave.to !== leave.from ? ` → ${leave.to}` : ''}`).join('، ')}.`);
  const pending = timeOff.pending ?? [];
  if (pending.length) lines.push(`• مستني موافقة: ${pending.length} ${pending.length === 1 ? 'طلب' : 'طلبات'} (${pending.slice(0, 2).map((leave) => `${leave.type} ${leave.from}`).join('، ')}).`);
  return { lines, blocks: [] };
}

const money = (value) => (Number.isFinite(Number(value)) ? `${Math.round(Number(value)).toLocaleString('en-US')} ج.م` : '—');

/**
 * The salary, for those who may see payroll: the payroll sheet's base, KPI
 * part and total, then the latest monthly closing that holds this person —
 * its net and what was taken off or added.
 */
export async function payrollPart(viewer, code, { deps = {} } = {}) {
  if (!code || !can(viewer, PERMISSIONS.HR_PAYROLL)) return null;
  const organizationId = organizationOf(viewer);
  const [state, runs] = await Promise.all([
    (deps.organizationState ?? organizationState)(organizationId).catch(() => null),
    (deps.find ?? find)('payrollClosings', (run) => run.organizationId === organizationId && run.rows?.some((row) => String(row.employeeCode) === String(code))).catch(() => []),
  ]);
  const sheet = state?.profiles?.get?.(String(code))?.payroll ?? null;
  const run = [...runs].sort((a, b) => String(b.period).localeCompare(String(a.period)))[0] ?? null;
  const row = run?.rows.find((item) => String(item.employeeCode) === String(code)) ?? null;
  if (!sheet && !row) return { lines: ['• مفيش بيانات مرتب ليه في شيت المرتبات ولا في تقفيل الشهر.'], blocks: [] };
  const lines = [];
  const items = [];
  if (sheet && Number.isFinite(Number(sheet.totalSalary))) {
    const parts = [Number(sheet.baseSalary) ? `أساسي ${money(sheet.baseSalary)}` : null, Number(sheet.kpiAmount) ? `KPI ${money(sheet.kpiAmount)}` : null].filter(Boolean);
    lines.push(`• المرتب في الشيت: **${money(sheet.totalSalary)}**${parts.length ? ` (${parts.join(' + ')})` : ''}${sheet.kpiContract ? ' · عقده بـ KPI' : ''}.`);
    if (Number(sheet.baseSalary)) items.push({ label: 'الأساسي', value: money(sheet.baseSalary) });
    items.push({ label: 'إجمالي المرتب', value: money(sheet.totalSalary) });
  }
  if (row) {
    const label = `تقفيل ${run.period} (${run.status === 'approved' ? 'معتمد' : 'مسودة'})`;
    if (row.excluded) lines.push(`• ${label}: مستبعد${row.reason ? ` — ${clip(row.reason, 80)}` : ''}.`);
    else {
      const amounts = run.status === 'approved' && row.lockedAmounts ? row.lockedAmounts : closingAmounts(row);
      const off = [
        ['غياب', amounts.absence], ['تأخير', amounts.lateness], ['بصمة ناقصة', amounts.missingPunch], ['ساعات ناقصة', amounts.shortHours],
        ['خصم إداري', amounts.administrative], ['تأمين طبي', amounts.medical], ['تأمينات', amounts.social],
      ].filter(([, value]) => Number(value) > 0);
      const plus = [['إضافي', amounts.overtime], ['إضافة', amounts.addition]].filter(([, value]) => Number(value) > 0);
      lines.push(`• ${label}: صافي **${money(amounts.net)}**${off.length ? ` — خصومات: ${off.map(([what, value]) => `${what} ${money(value)}`).join('، ')}` : ''}${plus.length ? ` — إضافات: ${plus.map(([what, value]) => `${what} ${money(value)}`).join('، ')}` : ''}.`);
      if (amounts.net !== null && amounts.net !== undefined) items.push({ label: `صافي ${run.period}`, value: money(amounts.net) });
    }
  }
  return { lines, blocks: items.length ? [{ type: 'stats', items }] : [] };
}

/* ── who ───────────────────────────────────────────────────────────── */

async function hrCodeFor(viewer, person, name) {
  if (person) {
    const state = await organizationState(organizationOf(viewer)).catch(() => null);
    const linked = state ? [...state.profiles.values()].find((profile) => profile.linkedUserId === person.id) : null;
    if (linked) return linked.employeeCode;
  }
  const found = await searchPeople(viewer, name, 3).catch(() => ({ matches: [] }));
  const best = found.matches?.[0];
  return best && best.score >= 70 && (found.matches.length === 1 || found.matches[1].score < best.score) ? best.employeeCode : null;
}

/**
 * `{ text, blocks }` for one person's brief, `{ text }` asking which one when
 * the name fits several, or null to let the agent answer.
 */
export async function employeeBrief(viewer, text, { deps = {}, log = console } = {}) {
  if (viewer?.role !== 'admin') return null;
  const intent = briefIntent(text) ?? bareName(text);
  if (!intent) return null;
  const bibo = deps.bibo ?? { config: biboAiConfig(), personFor: biboPersonFor, day: biboDay, team: () => biboTeam() };
  const { matches, ambiguous } = await (deps.findPeople ?? findPeople)(viewer, intent.raw);
  // A bare name is a brief only when it is plainly one person Qodo knows.
  if (intent.bare && (ambiguous || matches.length !== 1)) return null;
  if (ambiguous && matches.length > 1) {
    return { text: `عندك أكتر من حد بالاسم ده — تقصد مين؟\n${matches.slice(0, 6).map((match) => `• ${match.user.name}${match.user.title ? ` — ${match.user.title}` : ''}`).join('\n')}` };
  }
  const person = matches[0]?.user ?? null;
  const date = intent.day === 'yesterday' ? shiftDay(wallClock().day, -1) : undefined;
  const askedDay = date ?? wallClock().day;
  const snapshotFor = (code) => (deps.employeeSnapshot ?? employeeSnapshot)(viewer, code, { reportDay: askedDay });
  // Each person's Arabic and English names (./names.js): BiBo is searched by the English one.
  const directory = await (deps.nameDirectory ?? nameDirectory)(viewer).catch(() => null);
  const known = person ? personByName(directory, { userId: person.id }) : personByName(directory, { name: intent.raw });

  const [biboResult, snapshot] = await Promise.all([
    bibo.config.enabled
      ? (async () => {
          // The full name Qodo knows comes first, so «مي» does not land on another Mai in BiBo.
          const names = [person?.name, known?.en, known?.ar, intent.raw].filter(Boolean);
          const who = await bibo.personFor({ email: person?.email ?? known?.emails?.[0], names: [...new Set(names)] });
          if (who?.ambiguous) return { who: null, day: null, ambiguous: who.ambiguous };
          if (!who) return { who: null, day: null };
          return { who, day: await bibo.day(who.user_id, { date }) };
        })().catch((error) => {
          log.warn?.('[agent] BiBo brief failed —', error?.message);
          return { error: true };
        })
      : Promise.resolve({ off: true }),
    (async () => {
      const code = await (deps.hrCodeFor ?? hrCodeFor)(viewer, person, intent.raw);
      return code ? snapshotFor(code) : null;
    })().catch((error) => {
      log.warn?.('[agent] HR brief failed —', error?.message);
      return null;
    }),
  ]);

  // Several people by that name in BiBo, and Qodo could not say which: ask, never guess.
  if (!person && biboResult.ambiguous?.length) {
    return { text: `فيه أكتر من حد بالاسم ده — تقصد مين؟\n${biboResult.ambiguous.map((row) => `• ${arabicNameOf(directory, { biboId: row.user_id, email: row.email, name: row.name }, row.name_ar || row.name)}${row.job ? ` — ${row.job}` : ''}${row.department ? ` (${row.department})` : ''}`).join('\n')}\nاكتب الاسم بالكامل.` };
  }
  // Nobody by that name anywhere. A full name (two words or more) is clearly
  // a person: say so at once and offer the closest names. One word may not be
  // a person at all («تفاصيل الاجتماع») — the agent answers that.
  if (!person && !biboResult.who && !snapshot) {
    if (intent.raw.split(' ').length < 2 || intent.loose) return null;
    const close = await (deps.suggest ?? suggestNames)(viewer, intent.raw, bibo).catch(() => []);
    return {
      text: `مش لاقي حد اسمه «${intent.raw}» في BiBo ولا في ملفات HR.${close.length ? `\nيمكن تقصد:\n${close.map((name) => `• ${name}`).join('\n')}` : '\nاكتب الاسم زي ما هو متسجّل.'}`,
    };
  }

  // HR could not tell which one from the name typed, but BiBo found the person: their full name or e-mail settles it.
  let hrSnapshot = snapshot;
  if (!hrSnapshot && biboResult.who) {
    const who = biboResult.who;
    for (const name of [who.email, who.name_ar, who.name].filter(Boolean)) {
      const code = await (deps.hrCodeFor ?? hrCodeFor)(viewer, null, name).catch(() => null);
      if (!code) continue;
      hrSnapshot = await snapshotFor(code).catch(() => null);
      if (hrSnapshot) break;
    }
  }
  const salary = hrSnapshot ? await (deps.payrollPart ?? payrollPart)(viewer, hrSnapshot.employeeCode).catch(() => null) : null;

  const employee = biboResult.day?.employee ?? biboResult.who ?? null;
  // The heading: the person's Arabic name as HR (or the owner) spells it — never BiBo's guess when HR knows better.
  const spelled =
    known ??
    personByName(directory, { biboId: employee?.user_id, email: employee?.email }) ??
    (hrSnapshot?.employeeCode ? personByName(directory, { code: hrSnapshot.employeeCode }) : null);
  const arabic = spelled?.ar || hrSnapshot?.name?.arabic || (/[\u0600-\u06ff]/.test(person?.name ?? '') ? person.name : '') || employee?.name_ar || '';
  const english = spelled?.en || hrSnapshot?.name?.english || employee?.name || (person?.name && !/[\u0600-\u06ff]/.test(person.name) ? person.name : '');
  const name = arabic || english || person?.name || intent.name;
  const otherName = arabic && english && arabic !== english ? english : '';
  const role = [employee?.job || person?.title || hrSnapshot?.job?.title, employee?.department || hrSnapshot?.job?.department].filter(Boolean).join(' · ');
  const manager = employee?.manager || hrSnapshot?.job?.manager;
  const head = `**${name}**${otherName ? ` · ${otherName}` : ''}${role ? ` — ${role}` : ''}`;

  // Before an idle day is called idle: was this person off that day in Odoo?
  const off = hrSnapshot ? offOn(hrSnapshot, askedDay) : null;
  const biboHalf = biboResult.off
    ? { lines: ['• BiBo مش متوصّل هنا.'], blocks: [] }
    : biboResult.error
      ? { lines: ['• BiBo مش بيرد دلوقتي — جرّب كمان شوية.'], blocks: [] }
      : biboPart(biboResult.day, { off, checked: Boolean(hrSnapshot?.timeOff?.connected) });
  const hrHalf = hrPart(hrSnapshot);
  // Paragraph 1 (name, BiBo headline) → the cards and the chart → the summary and points → attendance and leave.
  const first = [head, biboHalf.headline ?? biboHalf.lines.shift()].filter(Boolean).join('\n');
  const textOut = [
    first,
    biboHalf.lines.join('\n'),
    ['**الحضور والإجازات:**', ...hrHalf.lines, ...(manager ? [`• المدير المباشر: ${manager}`] : [])].join('\n'),
    salary ? ['**المرتب:**', ...salary.lines].join('\n') : '',
  ].filter(Boolean).join('\n\n');
  // The person in BiBo, for the video of their day offered (or sent) after the brief (./biboVideo.js).
  const video = biboResult.who && biboResult.day?.metrics ? { biboId: biboResult.who.user_id, name, date: biboResult.day.day ?? askedDay, final: biboResult.day.final === true } : null;
  return { text: textOut, blocks: [...biboHalf.blocks, ...hrHalf.blocks, ...(salary?.blocks ?? [])].slice(0, 6), ...(video ? { video } : {}) };
}

/** Up to four real names close to one nobody has: by each word of it, in Qodo and in BiBo. */
async function suggestNames(viewer, raw, bibo) {
  const words = raw.split(' ').filter((word) => word.length >= 3 && !/^(عبد|ابو|أبو|بن|الله|الرحمن|الدين)$/.test(word));
  const names = new Map();
  const add = (name) => {
    const key = String(name || '').trim();
    if (key && !names.has(key.toLowerCase())) names.set(key.toLowerCase(), key);
  };
  // The family name narrows best: try the last word first.
  for (const word of [...words].reverse()) {
    const [qodo, team] = await Promise.all([
      findPeople(viewer, word).catch(() => ({ matches: [] })),
      bibo.team ? bibo.team().catch(() => []) : Promise.resolve([]),
    ]);
    for (const match of qodo.matches ?? []) add(match.user?.name);
    const inTeam = matchPeople(word, team.map((row) => ({ ...row, names: [row.name, row.name_ar].filter(Boolean) }))).matches;
    for (const row of inTeam) add(row.name_ar || row.name);
    // The first word that finds anyone (the family name, tried first) is the answer; further words only add noise.
    if (names.size) break;
  }
  return [...names.values()].slice(0, 4);
}

function shiftDay(day, delta) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}
