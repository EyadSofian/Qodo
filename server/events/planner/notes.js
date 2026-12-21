/**
 * The plan's own answers, written beside what they are about: why a round is on
 * its date, what to do with a clash, which series are not planned, and how
 * often operations' sheet would run each department. The page, Mosaed and the
 * workbook all read these, so they never disagree.
 */

import { NOT_A_PERSON, dayOf, familyOf, live, overlaps, toDay, toIso, weekday } from './engine.js';

const MONTH = 30.44; // the sheet's own days per month
const one = (x) => Math.round(x * 10) / 10;
const last = (list) => list[list.length - 1];

/** The sheet counts every shift of an Interior package as one department. */
export const departmentOf = (series) => series.replace(/ - .*/, '');
/** Fewest and most clients that suit a round, as the sheet sets them. */
export const clientLimits = (department) => (['Automotive', 'Interior Offline'].includes(department) ? { min: 15, max: 20 } : { min: 25, max: 50 });

/**
 * The sheet's second table: how fast clients register, hence how many months
 * gather a round's worth. rate = clients of every round but the first ÷ months
 * between the first and last; suggested = months for the middle of the limits,
 * to the nearest half. Beside it, what the plan does and what that would bring.
 */
export function rates(p) {
  const groups = new Map();
  for (const [series, rows] of p.rounds) {
    if (!p.state.has(series)) continue;
    const key = departmentOf(series);
    if (!groups.has(key)) groups.set(key, { series: [], rows: [] });
    groups.get(key).series.push(series);
    // A round that began in the last three weeks is still filling.
    groups.get(key).rows.push(...rows.filter((e) => dayOf(e.begin) >= toDay(`${p.year - 1}-01-01`) && dayOf(e.begin) <= p.today - 21));
  }
  const out = [];
  for (const [department, g] of groups) {
    const rows = g.rows.sort((a, b) => a.begin - b.begin);
    const months = rows.length > 1 ? (dayOf(last(rows).begin) - dayOf(rows[0].begin)) / MONTH : 0;
    const rate = months ? rows.slice(1).reduce((n, e) => n + e.reg, 0) / months : 0;
    if (!rate) continue;
    const { min, max } = clientLimits(department);
    const suggested = Math.max(0.5, Math.round(((min + max) / 2 / rate) * 2) / 2);
    const inYear = (d) => toIso(d).startsWith(String(p.year));
    const planned = g.series.reduce((n, s) => n + p.rounds.get(s).filter((e) => inYear(dayOf(e.begin))).length, 0) + p.new.filter((r) => g.series.includes(r.series) && inYear(r.start)).length;
    if (!planned) continue;
    const plan = 12 / planned;
    const expected = Math.round(rate * plan);
    const few = rows.length < 3 ? 'بيانات قليلة، تقدير أولي. ' : '';
    const verdict =
      expected < min ? `الخطة ${every(one(plan))} هتجمع حوالي ${expected} عميل، أقل من الحد الأدنى (${min}). شيت العمليات بيقترح ${every(suggested)}.`
      : expected > max ? `الخطة ${every(one(plan))} هتجمع حوالي ${expected} عميل، أكتر من الحد الأعلى (${max}). شيت العمليات بيقترح ${every(suggested)}.`
      : `الخطة ${every(one(plan))} هتجمع حوالي ${expected} عميل، جوه حدود شيت العمليات (${min}–${max}).`;
    out.push({ department, runs: rows.length, min, max, rate: one(rate), suggested, planned, plan: one(plan), expected, note: few + verdict });
  }
  return out;
}

const counted = (n, single, pair, few, many) => (n === 1 ? single : n === 2 ? pair : n >= 3 && n <= 10 && Number.isInteger(n) ? `${n} ${few}` : `${n} ${many}`);
const every = (n) => n === 0.5 ? 'كل أسبوعين' : `كل ${counted(n, 'شهر', 'شهرين', 'شهور', 'شهر')}`;
const hoursOf = (minutes) => (minutes % 60 ? `${minutes} دقيقة` : minutes === 60 ? 'ساعة' : minutes === 120 ? 'ساعتين' : `${minutes / 60} ساعات`);

/** The first later start at which `e` meets none of its instructor's other courses in Odoo; planned rounds move around it by themselves. */
function freeStart(p, e) {
  const busy = [...p.events.values()].filter((x) => x !== e && x.who === e.who && live(x)).flatMap((x) => x.sessions);
  const first = dayOf(e.sessions[0][0]);
  for (let d = first + 1; d <= first + 120; d += 1) {
    if (!e.days.includes(weekday(d)) || p.cal.noStart(d, e.who)) continue;
    const sessions = p.lay(d, e.sessions.length, e.days, e.begin % 1440, e.hours || 3, e.who);
    if (!sessions.some((s) => busy.some((b) => overlaps(s, b)))) return d;
  }
  return null;
}

/** Whether a clash is real, judged by how long the same course ran before, and what to do about it. */
export function clashNote(p, c) {
  const [a, b] = [p.byCode.get(c.a), p.byCode.get(c.b)];
  if (!a || !b) return '';
  let worst = null;
  for (const x of a.sessions) for (const y of b.sessions) {
    if (!overlaps(x, y) || dayOf(x[0]) < p.today) continue;
    const [early, late] = x[0] <= y[0] ? [[a, x], [b, y]] : [[b, y], [a, x]];
    const minutes = early[1][0] + early[1][1] * 60 - late[1][0];
    if (!worst || minutes > worst.minutes) worst = { minutes, early: early[0], late: late[0], day: dayOf(late[1][0]) };
  }
  if (!worst) return '';
  const past = [...p.events.values()].filter((e) => e !== worst.early && e.who === c.who && live(e) && !e.guessed && familyOf(e) && familyOf(e) === familyOf(worst.early) && dayOf(e.begin) < p.today).flatMap((e) => e.sessions);
  const long = past.filter((s) => s[1] >= 3).length;
  const real = c.sure
    ? `تعارض فعلي، ${hoursOf(worst.minutes)}.`
    : past.length >= 5 && long / past.length >= 0.75
      ? `غالباً تعارض فعلي (${hoursOf(worst.minutes)}): مدة ${worst.early.code} مش مسجّلة، بس ${long} من ${past.length} محاضرة سابقة لنفس الكورس والمحاضر كانت 3 ساعات.`
      : `مدة ${worst.early.code} مش مسجّلة في أودو. سجّلوها، ولو 3 ساعات يبقى فيه تعارض ${hoursOf(worst.minutes)}.`;
  if (worst.minutes <= 60) return `${real} الاقتراح: ${worst.late.code} يبدأ متأخر ${hoursOf(worst.minutes)} في الأيام المشتركة.`;
  const fewer = a.reg <= b.reg ? a : b;
  if (c.n === 1) return `${real} الاقتراح: محاضرة ${toIso(worst.day)} بتاعة ${fewer.code} (${fewer.reg} مسجّل) تتنقل ليوم تاني.`;
  const move = [a, b].filter((e) => dayOf(e.begin) > p.today).sort((x, y) => x.reg - y.reg)[0];
  const day = move && freeStart(p, move);
  return `${real} الاقتراح: ${day ? `${move.code} (${move.reg} مسجّل) يبدأ ${toIso(day)}.` : 'محاضر تاني لواحدة منهم.'}`;
}

/** What to know about one planned round beside its row. */
export function roundRemarks(p, r) {
  const out = [];
  const shift = r.start - r.want;
  if (r.who && Math.abs(shift) > 2) {
    const why = p.cal.noStart(r.want, r.who);
    out.push(`${shift > 0 ? 'اتأخرت' : 'اتقدّمت'} ${counted(Math.abs(shift), 'يوم', 'يومين', 'أيام', 'يوم')} عن الفترة المعتادة${why ? ` بسبب ${why}` : ' لأقرب ميعاد يناسب المحاضر'}.`);
  }
  const expected = p.demand(r.series);
  const { min, max } = clientLimits(departmentOf(r.series));
  if (expected !== null && expected < min) out.push(`المتوقع ${expected} عميل، أقل من الحد الأدنى في شيت العمليات (${min}).`);
  if (expected !== null && expected > max) out.push(`المتوقع ${expected} عميل، أكتر من الحد الأعلى في شيت العمليات (${max}).`);
  if (r.who && r.end > p.until) out.push(`بتكمّل في ${toIso(r.end).slice(0, 4)}.`);
  return out;
}

/** Answers that belong to the whole plan. */
export function planRemarks(p) {
  const out = [];
  for (const [series, rows] of p.rounds) {
    if (p.state.has(series) || !rows.length) continue;
    const e = last(rows);
    out.push({ topic: series, text: `مش داخلة في التكرار دلوقتي: في أودو ${rows.length === 1 ? 'دورة واحدة' : `${rows.length} دورات`} بس (${e.code}، ${toIso(dayOf(e.begin))}، ${e.reg} مسجّل)، ومحتاجين 3 دورات عشان نعرف الفترة المناسبة. بتدخل لوحدها أول ما يبقوا 3.` });
  }
  out.push({ topic: 'الفترات', text: 'الخطة ماشية على الفترة الفعلية بين الدورات، وجوه أقل وأكبر مدة حصلت السنة اللي فاتت. اقتراح شيت العمليات مكتوب جنب كل قسم للمقارنة.' });
  out.push({ topic: 'الأعياد', text: 'تواريخ الأعياد الهجرية تقديرية وممكن تفرق يوم.' });
  const assumed = p.new.some((r) => r.who && !NOT_A_PERSON.has(r.who) && p.people.get(r.who)?.assumed);
  if (assumed) out.push({ topic: 'إجازات المحاضرين', text: 'المحاضر اللي جنسيته مش مسجّلة في أودو اتحسب عليه إجازات مصر.' });
  return out;
}
