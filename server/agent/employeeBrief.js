/**
 * «تفاصيل إياد» / «إياد بيعمل إيه النهارده» / «ملخص مي امبارح» — one person's
 * brief for the owner, instantly and with no model:
 *
 *   1. BiBo first (the priority): the day BiBo already analysed — summary,
 *      score, active / focus / idle, what they worked on (a bar chart),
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
import { biboAiConfig, biboDay, biboPersonFor, biboScreenshots, biboTeam } from '../biboAi.js';
import { matchPeople } from '../../shared/personMatch.js';
import { closingAmounts } from '../../shared/payrollClosing.js';
import { PERMISSIONS, can } from '../../shared/permissions.js';
import { find } from '../store.js';
import { wallClock } from './checkins.js';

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
  const found = value.match(LEAD) ?? value.match(CHECK_ON) ?? value.match(TAIL) ?? value.match(NEWS_TAIL);
  let name = found?.[1] ?? null;
  if (!name) return null;
  // Peel what sits around the name, in any order: «اخبار محمد عطيه النهارده ايه».
  for (let before = ''; before !== name; ) {
    before = name;
    name = name.replace(WHEN, '').replace(TRAIL, '').replace(ABOUT, '').replace(FILLER_NAME, '').trim();
  }
  // A name is one to four words, not a sentence or a thing («تفاصيل المشروع الجديد بتاع الحملات»).
  if (!name || name.split(' ').length > 4 || /مشروع|حمل|تاسك|مهم|كورس|فريق|قسم|شركه|شركة|مبيعات|الشهر|السنه|شغل|الدنيا|الموضوع|السيستم|العملا|التارجت|البيع|الاداره|الادارة/.test(name)) return null;
  // The same words as typed: normalising keeps the word count, so the name sits at the same place.
  const words = value.split(' ');
  const typed = original.replace(/[ـ]/g, '').split(' ');
  const parts = name.split(' ');
  const at = words.findIndex((_, index) => parts.every((part, offset) => words[index + offset] === part));
  const raw = at >= 0 && typed.length === words.length ? typed.slice(at, at + parts.length).join(' ') : name;
  return { name, raw, day };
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

const RELATION = { core: 'شغل أساسي', supporting: 'بيساعد في شغله', non_work: 'مش شغل', unclear: 'مش واضح' };

/** What opens under a bar: BiBo's description, when, how it relates to the job, and the pages behind it. */
/** Unix seconds of HH:MM on a Cairo day (Egypt's offset, summer time included). */
export function cairoUnix(day, clockText = '00:00') {
  const [year, month, date] = day.split('-').map(Number);
  const [hours, minutes] = String(clockText).slice(0, 5).split(':').map(Number);
  const asUtc = Date.UTC(year, month - 1, date, hours || 0, minutes || 0) / 1000;
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', timeZoneName: 'shortOffset' }).formatToParts(new Date(asUtc * 1000)).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT+2';
  const match = zone.match(/GMT([+-]\d+)(?::(\d+))?/);
  const offset = match ? Number(match[1]) * 60 + Math.sign(Number(match[1])) * Number(match[2] || 0) : 120;
  return asUtc - offset * 60;
}

const cairoClock = (unix) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(unix * 1000));
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * The screenshots that belong to one activity: first the shots BiBo took as a
 * page of this activity opened (same site as its evidence), then — only when
 * there are none — periodic shots from inside its time window, labelled as
 * such (a periodic shot shows whatever was on screen at that minute).
 */
export function shotsFor(task, shots, day) {
  if (!task.first || !shots?.length) return [];
  const from = cairoUnix(day, task.first) - 60;
  const to = cairoUnix(day, task.last || task.first) + 120;
  const inWindow = shots.filter((shot) => shot.ts >= from && shot.ts <= to);
  const hosts = new Set((task.evidence ?? []).map((item) => hostOf(item.url) || String(item.source || '').replace(/^www\./, '')).filter(Boolean));
  const pages = inWindow.filter((shot) => shot.trigger === 'page' && hosts.has(hostOf(shot.page_url)));
  if (pages.length) {
    return spread(pages, 4).map((shot) => ({ url: shot.image_url, caption: `${cairoClock(shot.ts)} · ${clip(shot.page_title || hostOf(shot.page_url), 40)}` }));
  }
  const periodic = inWindow.filter((shot) => shot.trigger !== 'page');
  return spread(periodic, 3).map((shot) => ({ url: shot.image_url, caption: `${cairoClock(shot.ts)} · لقطة دورية` }));
}

/** `count` items spread evenly over a list in time order — first, last and between — not the first few. */
export function spread(list, count) {
  if (list.length <= count) return list;
  return Array.from({ length: count }, (_, index) => list[Math.round((index * (list.length - 1)) / (count - 1))]);
}

export function taskDetails(task, shots = [], day = null) {
  const evidence = Array.isArray(task.evidence) ? task.evidence : [];
  const apps = [...new Set(evidence.filter((item) => !item.url && item.kind === 'app').map((item) => item.source || item.title).filter(Boolean))].slice(0, 3);
  const meta = [
    task.first ? `من ${clock(task.first)} لـ ${clock(task.last) ?? clock(task.first)}` : null,
    RELATION[task.relation] ?? null,
    apps.length ? `برامج: ${apps.join('، ')}` : null,
  ].filter(Boolean).join(' · ');
  const links = evidence
    .filter((item) => typeof item.url === 'string' && item.url.startsWith('https://'))
    .sort((a, b) => Number(b.minutes || 0) - Number(a.minutes || 0))
    .slice(0, 5)
    .map((item) => ({ title: clip([item.title, item.source].filter(Boolean).filter((value, index, all) => all.indexOf(value) === index).join(' — '), 78), url: item.url, ...(Number(item.minutes) ? { caption: `${Math.round(Number(item.minutes))}د` } : {}) }));
  const images = day ? shotsFor(task, shots, day) : [];
  return task.detail || meta || links.length || images.length
    ? { ...(task.detail ? { text: clip(task.detail, 300) } : {}), ...(meta ? { meta } : {}), ...(links.length ? { links } : {}), ...(images.length ? { images } : {}) }
    : undefined;
}

/* ── the two halves ───────────────────────────────────────────────── */

function biboPart(day, shots = []) {
  const lines = [];
  const blocks = [];
  if (!day) return { lines: ['• BiBo: مش موجود في BiBo (مفيش جهاز متتبَّع بالاسم أو الإيميل ده).'], blocks };
  const metrics = day.metrics ?? {};
  const work = day.work ?? null;
  const analysis = day.analysis ?? null;
  const verdict = metrics.verdict;
  const label = day.day === wallClock().day ? 'النهارده' : day.day;
  if (verdict === 'insufficient_data' || !metrics.active_hours) {
    lines.push(`• BiBo ${label}: مفيش نشاط كفاية على الجهاز${day.final ? '' : ' لسه'}.${label === 'النهارده' ? ' (تقدر تسأل عن «امبارح»)' : ''}`);
    return { lines, blocks };
  }
  const window = metrics.first_activity ? ` · من ${clock(metrics.first_activity)} لـ ${clock(metrics.last_activity)}` : '';
  // The headline sits above the cards (the chat draws them under the first paragraph); the summary follows them.
  const headline = `BiBo ${label}${day.final ? '' : ' (لحد دلوقتي)'}${window} — **${VERDICT[verdict] ?? verdict ?? ''}**`;
  if (analysis?.summary) lines.push(clip(analysis.summary, 420));
  blocks.push({
    type: 'stats',
    items: [
      { label: 'الدرجة', value: metrics.score === null || metrics.score === undefined ? '—' : `${metrics.score}/100` },
      { label: 'ساعات نشاط', value: hours(metrics.active_hours) },
      { label: 'تركيز', value: pct(metrics.focus_pct) },
      { label: 'خمول', value: pct(metrics.idle_pct) },
    ],
  });
  const tasks = (work?.tasks ?? []).filter((task) => Number(task.minutes) > 0).sort((a, b) => b.minutes - a.minutes).slice(0, 7);
  if (tasks.length >= 2) {
    blocks.push({ type: 'bars', title: 'اشتغل على إيه (بالدقيقة) — اضغط على أي سطر للتفاصيل', items: tasks.map((task) => ({ label: clip(task.title, 34), value: Math.round(task.minutes), display: `${Math.round(task.minutes)}د`, details: taskDetails(task, shots, day.day) })) });
  } else if (tasks.length === 1) {
    lines.push(`• اشتغل على: ${tasks[0].title} (${Math.round(tasks[0].minutes)} دقيقة)`);
  }
  const facts = [];
  if (metrics.core_hours) facts.push(`شغل أساسي ${hours(metrics.core_hours)}`);
  if (metrics.non_work_hours >= 0.25) facts.push(`مش شغل ${hours(metrics.non_work_hours)}`);
  if (work?.match && MATCH[work.match]) facts.push(MATCH[work.match]);
  if (day.behavior?.pattern && PATTERN[day.behavior.pattern]) facts.push(`نمط اليوم: ${PATTERN[day.behavior.pattern]}`);
  if (facts.length) lines.push(`• ${facts.join(' · ')}`);
  for (const item of (analysis?.highlights ?? []).slice(0, 2)) lines.push(`• ${clip(item, 160)}`);
  const concerns = (analysis?.concerns ?? []).slice(0, 2);
  if (concerns.length) blocks.push({ type: 'note', tone: 'warning', text: clip(concerns.join(' — '), 380) });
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
  if (onLeave) lines.push(`• النهارده: **في إجازة** (${onLeave.type}${onLeave.to && onLeave.to !== onLeave.from ? ` لحد ${onLeave.to}` : ''}).`);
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

  const [biboResult, snapshot] = await Promise.all([
    bibo.config.enabled
      ? (async () => {
          // The full name Qodo knows comes first, so «مي» does not land on another Mai in BiBo.
          const who = await bibo.personFor({ email: person?.email, names: person ? [person.name, intent.raw] : [intent.raw] });
          if (who?.ambiguous) return { who: null, day: null, ambiguous: who.ambiguous };
          if (!who) return { who: null, day: null };
          // The day's analysis and its screenshots (BiBo backend, signed links) together.
          const dayText = date ?? wallClock().day;
          const [day, shots] = await Promise.all([
            bibo.day(who.user_id, { date }),
            (bibo.screenshots ?? biboScreenshots)(who.user_id, { from: cairoUnix(dayText, '00:00'), to: cairoUnix(dayText, '23:59') + 59 }).catch(() => []),
          ]);
          return { who, day, shots };
        })().catch((error) => {
          log.warn?.('[agent] BiBo brief failed —', error?.message);
          return { error: true };
        })
      : Promise.resolve({ off: true }),
    (async () => {
      const code = await (deps.hrCodeFor ?? hrCodeFor)(viewer, person, intent.raw);
      return code ? (deps.employeeSnapshot ?? employeeSnapshot)(viewer, code) : null;
    })().catch((error) => {
      log.warn?.('[agent] HR brief failed —', error?.message);
      return null;
    }),
  ]);

  // Several people by that name in BiBo, and Qodo could not say which: ask, never guess.
  if (!person && biboResult.ambiguous?.length) {
    return { text: `فيه أكتر من حد بالاسم ده — تقصد مين؟\n${biboResult.ambiguous.map((row) => `• ${row.name_ar || row.name}${row.job ? ` — ${row.job}` : ''}${row.department ? ` (${row.department})` : ''}`).join('\n')}\nاكتب الاسم بالكامل.` };
  }
  // Nobody by that name anywhere. A full name (two words or more) is clearly
  // a person: say so at once and offer the closest names. One word may not be
  // a person at all («تفاصيل الاجتماع») — the agent answers that.
  if (!person && !biboResult.who && !snapshot) {
    if (intent.raw.split(' ').length < 2) return null;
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
      hrSnapshot = await (deps.employeeSnapshot ?? employeeSnapshot)(viewer, code).catch(() => null);
      if (hrSnapshot) break;
    }
  }
  const salary = hrSnapshot ? await (deps.payrollPart ?? payrollPart)(viewer, hrSnapshot.employeeCode).catch(() => null) : null;

  const employee = biboResult.day?.employee ?? biboResult.who ?? null;
  const name = person?.name || employee?.name_ar || employee?.name || hrSnapshot?.name?.arabic || hrSnapshot?.name?.english || intent.name;
  const role = [employee?.job || person?.title || hrSnapshot?.job?.title, employee?.department || hrSnapshot?.job?.department].filter(Boolean).join(' · ');
  const manager = employee?.manager || hrSnapshot?.job?.manager;
  const head = `**${name}**${role ? ` — ${role}` : ''}`;

  const biboHalf = biboResult.off
    ? { lines: ['• BiBo مش متوصّل هنا.'], blocks: [] }
    : biboResult.error
      ? { lines: ['• BiBo مش بيرد دلوقتي — جرّب كمان شوية.'], blocks: [] }
      : biboPart(biboResult.day, biboResult.shots ?? []);
  const hrHalf = hrPart(hrSnapshot);
  // Paragraph 1 (name, BiBo headline) → the cards and the chart → the summary and points → attendance and leave.
  const first = [head, biboHalf.headline ?? biboHalf.lines.shift()].filter(Boolean).join('\n');
  const textOut = [
    first,
    biboHalf.lines.join('\n'),
    ['**الحضور والإجازات:**', ...hrHalf.lines, ...(manager ? [`• المدير المباشر: ${manager}`] : [])].join('\n'),
    salary ? ['**المرتب:**', ...salary.lines].join('\n') : '',
  ].filter(Boolean).join('\n\n');
  return { text: textOut, blocks: [...biboHalf.blocks, ...hrHalf.blocks, ...(salary?.blocks ?? [])].slice(0, 6) };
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
