/**
 * «تقرير إنتاجية اليوم السابق» — the day before, per employee, in two pictures.
 *
 * Three systems, joined per person by the HR employee code:
 *
 *   fingerprint  first in / last out, absent, approved Odoo leave or away
 *                (WFH, mission, permission) — attendanceOverview, the same
 *                reader as hr_attendance_today, read directly because only
 *                it says whether Odoo's leave could be read at all;
 *   BiBo         active hours and unexplained idle (bibo_team_day), and the
 *                hour-by-hour idle of each person who punched in
 *                (bibo_employee_day), so idle can be counted between their
 *                first and last punch — BiBo's own day figure also counts a
 *                computer left on overnight;
 *   Qodo tasks   what each person is assigned, by stage, overdue, and what
 *                they finished that day (the board's own visibility rule).
 *
 * Who is who: names.js's directory (HR file ↔ Qodo account ↔ BiBo user),
 * never a fuzzy guess here.
 *
 * The rules management set: anyone on approved leave or away that day is
 * listed apart and never called idle or inactive; least active = lowest BiBo
 * active hours among those who punched in; most idle = highest idle between
 * the punches, as a share of the hours attended. Every row shows the figures
 * its label came from, and the thresholds are printed on the picture.
 */

import { find } from '../../store.js';
import { attendanceOverview, partialLeave } from '../../hr/attendance.js';
import { comparableCode } from '../../hr/odooPeople.js';
import { livePredicate } from '../../taskAccess.js';
import { nameDirectory, personByName } from '../names.js';
import { assigneesOf } from '../../../shared/workflow.js';
import { DEFAULT_DEPARTMENT, stageType } from '../../../shared/departments.js';
import { addDays, cairoDay, dayLabel, finite, hours, longDayLabel, pct, share, weekday } from './common.js';

export const DEFAULTS = { minActiveHours: 4, idleSharePct: 30, listSize: 8 };

const WEEKEND = new Set([5, 6]); // Friday, Saturday
const ATTENDED = new Set(['ontime', 'late', 'present', 'in', 'incomplete', 'extra']);
const MAX_ROWS = 40;

/* ── small pieces ─────────────────────────────────────────────────── */

const minutesOf = (time) => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const shortName = (name) => String(name || '').trim().split(/\s+/).slice(0, 3).join(' ');
const key = (code) => (code === null || code === undefined || code === '' ? null : comparableCode(code));

/** Hours between the first and the last punch, or null (one punch, or none). */
export function attendedHours(firstIn, lastOut) {
  const a = minutesOf(firstIn);
  const b = minutesOf(lastOut);
  if (a === null || b === null || b <= a) return null;
  return round2((b - a) / 60);
}

/**
 * BiBo's unexplained idle (the hour's no-input minutes less the attended idle
 * and background work it explains) between two clock times, in hours. An hour
 * the window only partly covers counts in proportion.
 */
export function idleBetween(hourly, firstIn, lastOut) {
  const from = minutesOf(firstIn);
  const to = minutesOf(lastOut);
  if (!Array.isArray(hourly) || from === null || to === null || to <= from) return null;
  let minutes = 0;
  for (const slot of hourly) {
    const hour = finite(slot?.hour);
    if (hour === null) continue;
    const unexplained = Math.max(0, (finite(slot.idle_min) ?? 0) - (finite(slot.attended_idle_min) ?? 0) - (finite(slot.background_work_min) ?? 0));
    const overlap = Math.max(0, Math.min(to, (hour + 1) * 60) - Math.max(from, hour * 60));
    minutes += unexplained * (overlap / 60);
  }
  return round2(minutes / 60);
}

/** The report's day: the one asked for, else yesterday — stepping back over Friday and Saturday. */
export function reportDay(now, day = null) {
  if (day) return { day, skipped: [] };
  let candidate = addDays(cairoDay(now), -1);
  const skipped = [];
  while (WEEKEND.has(weekday(candidate))) {
    skipped.push({ day: candidate, reason: 'weekend' });
    candidate = addDays(candidate, -1);
  }
  return { day: candidate, skipped };
}

/** Tasks of one person: open by stage type, overdue as of `today`, finished on `day`. */
function taskLine(tasks, userId, { day, today }) {
  if (!userId) return null;
  const mine = tasks.filter((task) => task.assignees.includes(userId));
  const open = mine.filter((task) => task.type !== 'done');
  return {
    open: open.length,
    notStarted: open.filter((task) => task.type === 'open').length,
    active: open.filter((task) => task.type === 'active').length,
    review: open.filter((task) => task.type === 'review' || task.type === 'signoff').length,
    overdue: open.filter((task) => task.dueDate && task.dueDate < today).length,
    doneOnDay: mine.filter((task) => task.type === 'done' && task.completedDay === day).length,
  };
}

/** Two BiBo rows of one person (two computers) read as one day. */
function mergeBibo(rows) {
  if (rows.length === 1) return rows[0];
  const sum = (field) => round2(rows.reduce((total, row) => total + (finite(row[field]) ?? 0), 0));
  const hourly = rows.every((row) => Array.isArray(row.hourly)) ? rows.flatMap((row) => row.hourly) : null;
  return { ...rows[0], active: sum('active'), idle: sum('idle'), idlePct: null, hourly, devices: rows.length };
}

/* ── the report ───────────────────────────────────────────────────── */

/**
 * data = {
 *   day, today, skipped: [{ day, reason: 'weekend'|'off' }],
 *   attendance: { ok, error?, timeOffConnected, dayType, rows: [{ code, name, department, group, firstIn, lastOut, lateMinutes, timeOff: { type, away } | null }] },
 *   bibo: { ok, error?, average: { active_hours, idle_pct } | null, hourlyMissing, rows: [{ biboId, code, name, department, active, idle, idlePct, verdict, hourly }] },
 *   tasks: { ok, error?, items: [{ assignees, type, dueDate, completedDay }] },
 *   userByCode: { [code]: userId },
 * }
 */
export function compose(data, options = {}) {
  const settings = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, value]) => finite(value) !== null).map(([name, value]) => [name, finite(value)])) };
  const { day, today } = data;
  const attendance = data.attendance ?? { ok: false };
  const bibo = data.bibo ?? { ok: false };
  const tasks = data.tasks ?? { ok: false };
  const userByCode = new Map(Object.entries(data.userByCode ?? {}).map(([code, userId]) => [key(code), userId]));
  const taskItems = tasks.ok ? tasks.items ?? [] : [];

  // BiBo rows by employee code; a row nobody could place is kept apart.
  const biboByCode = new Map();
  const biboUnplaced = [];
  for (const row of bibo.ok ? bibo.rows ?? [] : []) {
    const code = key(row.code);
    if (!code) {
      biboUnplaced.push(row);
      continue;
    }
    if (!biboByCode.has(code)) biboByCode.set(code, []);
    biboByCode.get(code).push(row);
  }
  const biboOf = (code) => (biboByCode.has(code) ? mergeBibo(biboByCode.get(code)) : null);

  const people = [];
  const seen = new Set();
  for (const row of attendance.ok ? attendance.rows ?? [] : []) {
    const code = key(row.code);
    if (code) seen.add(code);
    const own = code ? biboOf(code) : null;
    const attended = ATTENDED.has(row.group);
    const span = attended ? attendedHours(row.firstIn, row.lastOut) : null;
    const idleIn = own && span !== null ? idleBetween(own.hourly, row.firstIn, row.lastOut) : null;
    people.push({
      code,
      name: row.name || own?.name || code,
      department: row.department || own?.department || '',
      group: row.group,
      attended,
      firstIn: row.firstIn ?? null,
      lastOut: row.lastOut ?? null,
      span,
      timeOff: row.timeOff ?? null,
      pendingTimeOff: row.pendingTimeOff ?? null,
      leaveVerified: attendance.timeOffConnected && (row.leaveCheck ?? 'verified') === 'verified',
      bibo: own,
      idleIn,
      idleShare: idleIn !== null ? share(idleIn, span) : null,
      tasks: taskLine(taskItems, code ? userByCode.get(code) : null, { day, today }),
      hasAccount: Boolean(code && userByCode.get(code)),
    });
  }
  // On BiBo, not on the fingerprint that day (or not placed in HR at all).
  const biboOnly = [...biboByCode.entries()].filter(([code]) => !seen.has(code)).map(([code]) => ({ code, ...biboOf(code), reason: 'ليس على جهاز البصمة' }));
  // On the roster but neither in, absent nor away (exempt from the fingerprint, a day off of their own…), with BiBo activity.
  const OTHER = { exempt: 'معفى من البصمة', off: 'يوم راحة في البصمة', pending: 'لم يُسجَّل حضوره' };
  for (const person of people) {
    if (person.bibo && !person.attended && !person.timeOff && !['absent', 'leave', 'away'].includes(person.group)) {
      biboOnly.push({ ...person.bibo, code: person.code, name: person.name, department: person.department, reason: OTHER[person.group] ?? person.group });
    }
  }

  const fullDayOff = (person) => person.group === 'leave' || person.group === 'away' || (person.timeOff && !person.timeOff.partial);
  const away = people.filter(fullDayOff);
  const missing = people.filter((person) => person.group === 'absent' && !fullDayOff(person));
  const absent = missing.filter((person) => person.leaveVerified && !person.timeOff && !person.pendingTimeOff);
  const needsReview = missing.filter((person) => !absent.includes(person));
  const judged = people.filter((person) => person.attended && !fullDayOff(person) && person.bibo);
  const attendedNoBibo = people.filter((person) => person.attended && !fullDayOff(person) && !person.bibo);
  const leastActive = judged
    .filter((person) => (finite(person.bibo.active) ?? 0) < settings.minActiveHours)
    .sort((a, b) => a.bibo.active - b.bibo.active);
  const mostIdle = judged
    .filter((person) => person.idleShare !== null && person.idleShare >= settings.idleSharePct)
    .sort((a, b) => b.idleIn - a.idleIn || b.idleShare - a.idleShare);
  const least = new Set(leastActive);
  const idle = new Set(mostIdle);

  // Totals between the punches: all idle ÷ all hours attended, of those judged with both.
  const withWindow = judged.filter((person) => person.idleIn !== null && person.span);
  const idleTotal = withWindow.reduce((total, person) => total + person.idleIn, 0);
  const spanTotal = withWindow.reduce((total, person) => total + person.span, 0);
  const idleShareAll = share(idleTotal, spanTotal);
  const attendedCount = people.filter((person) => person.attended).length;
  const provisional = attendance.ok && !attendance.timeOffConnected;
  const tag = provisional ? ' — مبدئي' : '';

  /* cells: units sit in the column headings, so a cell stays on one line */
  const num1 = (value) => (finite(value) === null ? '—' : String(Number(finite(value).toFixed(1))));
  const punchCell = (person) =>
    person.firstIn && person.lastOut ? `${person.firstIn}-${person.lastOut} · ${num1(person.span)}` : person.firstIn ? `${person.firstIn} (بصمة واحدة)` : '—';
  const activeCell = (person) => (person.bibo ? num1(person.bibo.active) : '—');
  const idleInCell = (person) => (person.idleIn === null ? '—' : `${num1(person.idleIn)} · ${pct(person.idleShare, 0)}`);
  const biboDayCell = (row) => (row ? `${num1(row.idle)}${finite(row.idlePct) !== null ? ` · ${pct(row.idlePct, 0)}` : ''}` : '—');
  const taskCell = (person) => (!person.hasAccount ? 'لا حساب Qodo' : !tasks.ok ? '—' : `${person.tasks.open} · ${person.tasks.overdue} · ${person.tasks.doneOnDay}`);
  const stageCell = (person) => {
    if (!person.hasAccount) return 'لا حساب Qodo';
    if (!tasks.ok) return '—';
    const t = person.tasks;
    const parts = [t.notStarted ? `${t.notStarted} لم تبدأ` : '', t.active ? `${t.active} تنفيذ` : '', t.review ? `${t.review} مراجعة` : ''].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'لا مهام مفتوحة';
  };
  const lateDoneCell = (person) => (!person.hasAccount || !tasks.ok ? '—' : `${person.tasks.overdue} · ${person.tasks.doneOnDay}`);
  const dept = (name) => String(name || '').replace(/\s+(Department|Sector)$/i, '').trim() || '—';
  /** Rows split evenly over as few tables as the 40-row limit allows. */
  const tables = (title, columns, list, rowOf) => {
    const count = Math.max(1, Math.ceil(list.length / MAX_ROWS));
    const size = Math.ceil(list.length / count);
    return Array.from({ length: count }, (_, index) => ({
      type: 'table',
      title: `${title}${count > 1 ? ` — ${index + 1} من ${count}` : ''}`,
      columns,
      rows: list.slice(index * size, (index + 1) * size).map(rowOf),
    })).filter((block) => block.rows.length);
  };

  const flaggedTable = (title, rows) => ({
    type: 'table',
    title,
    columns: ['الموظف', 'البصمة · ساعات', 'نشاط', 'خمول الدوام', 'المهام المفتوحة', 'متأخرة · أُنجزت'],
    rows: rows.slice(0, settings.listSize).map((person) => [shortName(person.name), punchCell(person), activeCell(person), idleInCell(person), stageCell(person), lateDoneCell(person)]),
  });

  /* ── picture 1: the day ── */
  const shifted = data.skipped?.length
    ? `أمس (${dayLabel(data.skipped[0].day)}) ${data.skipped[0].reason === 'weekend' ? 'إجازة أسبوعية' : 'يوم إجازة في البصمة'} — التقرير عن آخر يوم عمل`
    : null;
  const both = attendance.ok && bibo.ok;
  const blocks1 = [];
  blocks1.push({
    type: 'stats',
    items: [
      { label: 'حضروا بالبصمة', value: attendance.ok ? String(attendedCount) : '—' },
      { label: 'منهم لهم بيانات BiBo', value: both ? String(judged.length) : '—' },
      { label: `نشاط أقل من ${settings.minActiveHours} س`, value: both ? String(leastActive.length) : '—' },
      { label: `خمول ${settings.idleSharePct}% فأكثر من الحضور`, value: both ? String(mostIdle.length) : '—' },
      { label: 'إجازة / خارج المكتب', value: attendance.ok ? String(away.length) : '—' },
      { label: 'غياب بدون إجازة', value: attendance.ok && attendance.timeOffConnected ? String(absent.length) : '—' },
      ...(needsReview.length ? [{ label: 'بدون بصمة · للمراجعة', value: String(needsReview.length) }] : []),
      { label: 'متوسط نشاط الفريق (BiBo)', value: bibo.ok && bibo.average ? hours(bibo.average.active_hours) : '—' },
      { label: 'الخمول من ساعات الحضور', value: idleShareAll === null ? '—' : pct(idleShareAll) },
    ],
  });
  blocks1.push({
    type: 'note',
    tone: 'info',
    text:
      `يُصنَّف فقط من حضر بالبصمة وليس عليه إجازة أو إذن معتمد في Odoo. «أقل نشاطًا» = نشاط BiBo أقل من ${settings.minActiveHours} ساعات. ` +
      `«خمول مرتفع» = خمول BiBo غير المبرَّر بين أول وآخر بصمة يساوي ${settings.idleSharePct}% أو أكثر من ساعات الحضور (آخر بصمة - أول بصمة).`,
  });
  if (provisional) {
    blocks1.push({ type: 'note', tone: 'bad', text: 'تعذّرت قراءة إجازات Odoo وقت إعداد التقرير: التصنيف مبدئي — راجع الإجازات والمأموريات قبل اعتماد أي اسم.' });
  }
  if (both) {
    blocks1.push(leastActive.length ? flaggedTable(`الأقل نشاطًا (${leastActive.length})${tag}`, leastActive) : { type: 'note', tone: 'good', text: `لا أحد ممن حضروا نشاطه في BiBo أقل من ${settings.minActiveHours} ساعات.` });
    blocks1.push(mostIdle.length ? flaggedTable(`الأعلى خمولًا (${mostIdle.length})${tag}`, mostIdle) : { type: 'note', tone: 'good', text: `لا أحد خموله بين البصمتين ${settings.idleSharePct}% أو أكثر من ساعات حضوره.` });
  }
  if (attendance.ok) {
    if (away.length) {
      blocks1.push({
        type: 'table',
        title: `إجازة وخارج المكتب — لا يدخلون التصنيف (${away.length})`,
        columns: ['الموظف', 'النوع في Odoo', 'البصمة · ساعات', 'نشاط BiBo'],
        rows: away.slice(0, MAX_ROWS).map((person) => [
          shortName(person.name),
          `${person.timeOff?.type || (person.group === 'away' ? 'خارج المكتب' : 'إجازة')}${(person.timeOff?.away || person.group === 'away') && person.timeOff?.type ? ' (خارج المكتب)' : ''}`,
          person.firstIn ? punchCell(person) : 'لا بصمة',
          activeCell(person),
        ]),
      });
    }
    if (absent.length) {
      blocks1.push({
        type: 'table',
        title: `غياب بالبصمة بدون إجازة معتمدة (${absent.length})${tag}`,
        columns: ['الموظف', 'الإدارة', 'نشاط BiBo يومها'],
        rows: absent.slice(0, MAX_ROWS).map((person) => [shortName(person.name), dept(person.department), activeCell(person)]),
      });
    }
  }
  if (needsReview.length) {
    blocks1.push({
      type: 'table',
      title: `بدون بصمة · حالة الإجازة تحتاج مراجعة (${needsReview.length})`,
      columns: ['الموظف', 'الإدارة', 'حالة الإجازة'],
      rows: needsReview.slice(0, MAX_ROWS).map((person) => [
        shortName(person.name), dept(person.department),
        !person.leaveVerified ? 'الإجازة لم تُتحقق في Odoo' : person.timeOff?.partial
          ? `إجازة جزئية معتمدة: ${person.timeOff.type}`
          : `طلب بانتظار الموافقة: ${person.pendingTimeOff.type}`,
      ]),
    });
  }
  const problems = [];
  if (!attendance.ok) problems.push(`البصمة (${attendance.error || 'غير متاحة'})`);
  if (!bibo.ok) problems.push(`BiBo (${bibo.error || 'غير متاح'})`);
  if (!tasks.ok) problems.push(`مهام Qodo (${tasks.error || 'غير متاحة'})`);
  if (problems.length) blocks1.push({ type: 'note', tone: 'bad', text: `تعذّرت قراءة: ${problems.join('، ')}. الأرقام المعروضة من باقي المصادر فقط، ولا تصنيف بدون البصمة وBiBo معًا.` });
  if (bibo.ok && bibo.hourlyMissing) blocks1.push({ type: 'note', tone: 'warning', text: `تعذّرت قراءة تفاصيل الساعات من BiBo لـ ${bibo.hourlyMissing} موظف: خمولهم بين البصمتين غير محسوب (—) ولم يُصنَّفوا خمولًا.` });

  const summary1 = [];
  if (shifted) summary1.push(shifted);
  if (attendance.ok) {
    summary1.push(`حضر بالبصمة ${attendedCount} موظف، منهم ${judged.length} لهم بيانات BiBo ويدخلون التصنيف؛ ${away.length} في إجازة أو خارج المكتب.${attendance.timeOffConnected ? ` غياب بدون إجازة: ${absent.length}.` : ' تعذّر التحقق من الإجازات في Odoo.'}${needsReview.length ? ` بدون بصمة وللمراجعة: ${needsReview.length}.` : ''}`);
  }
  if (both) {
    summary1.push(`أقل نشاطًا: ${leastActive.length} · خمول مرتفع: ${mostIdle.length}. الخمول بين البصمتين = ${pct(idleShareAll)} من ساعات حضور من لهم بيانات (${hours(idleTotal)} من ${hours(spanTotal)}).`);
  }
  summary1.push('في الجداول: الأرقام بالساعات، و«خمول الدوام» = خمول BiBo غير المبرَّر بين البصمتين · ونسبته من ساعات الحضور. المهام بحالتها وقت إعداد التقرير: «متأخرة» = فات تاريخ تسليمها ولم تُنجز، «أُنجزت» = أُغلقت في يوم التقرير.');

  const subtitle = `${shifted ? 'آخر يوم عمل' : 'اليوم السابق'} · بصمة الدخول والخروج + BiBo + مهام Qodo`;
  const page1 = { title: `تقرير الإنتاجية — ${longDayLabel(day)}`, subtitle, summary: summary1, blocks: blocks1 };

  /* ── picture 2: everyone, with the figures behind each label ── */
  // The flagged are on picture 1 with the same figures; here, everyone else who was judged.
  const ranked = judged.filter((person) => !least.has(person) && !idle.has(person)).sort((a, b) => (a.bibo.active ?? 99) - (b.bibo.active ?? 99) || String(a.name).localeCompare(String(b.name), 'ar'));
  const blocks2 = [
    ...tables(
      `باقي من حضر وله بيانات BiBo — داخل الحدود (${ranked.length})`,
      ['الموظف', 'البصمة', 'حضور', 'نشاط', 'خمول الدوام', 'خمول BiBo اليومي', 'المهام'],
      ranked,
      (person) => [shortName(person.name), person.lastOut ? `${person.firstIn}-${person.lastOut}` : `${person.firstIn} فقط`, num1(person.span), activeCell(person), idleInCell(person), biboDayCell(person.bibo), taskCell(person)]
    ),
  ];
  const noBibo = [...attendedNoBibo].sort((a, b) => String(a.department).localeCompare(String(b.department)) || String(a.name).localeCompare(String(b.name), 'ar'));
  if (noBibo.length) {
    blocks2.push(
      ...tables(`حضروا بدون بيانات BiBo — لا يُصنَّفون (${noBibo.length})`, ['الموظف', 'الإدارة', 'البصمة · ساعات', 'المهام'], noBibo, (person) => [
        shortName(person.name),
        dept(person.department),
        punchCell(person),
        taskCell(person),
      ])
    );
  }
  const biboOnlyRows = [...biboOnly, ...biboUnplaced.map((row) => ({ ...row, reason: 'غير مربوط بملف HR' }))].filter((row) => (finite(row.active) ?? 0) > 0);
  if (biboOnlyRows.length) {
    blocks2.push({
      type: 'table',
      title: `نشاط على BiBo بدون حضور بالبصمة يومها (${biboOnlyRows.length}) — لا يُصنَّفون`,
      columns: ['الموظف', 'الإدارة', 'نشاط', 'خمول BiBo اليومي', 'السبب'],
      rows: biboOnlyRows.slice(0, MAX_ROWS).map((row) => [shortName(row.name), dept(row.department), num1(row.active), biboDayCell(row), row.reason]),
    });
  }
  if (!blocks2.length) blocks2.push({ type: 'note', tone: 'warning', text: 'لا توجد بيانات حضور أو نشاط لهذا اليوم.' });
  const page2 = {
    title: `تفاصيل كل موظف — ${dayLabel(day)}`,
    subtitle: 'الأرقام التي بُني عليها التصنيف لكل من حضر بالبصمة، والنشاط بدون بصمة',
    summary: [
      'كل الأرقام بالساعات. البصمة = أول بصمة - آخر بصمة، وحضور = الساعات بينهما. نشاط = وقت الإدخال الفعلي على الجهاز في BiBo طوال اليوم.',
      'خمول الدوام = خمول BiBo غير المبرَّر بين البصمتين (الساعة الطرفية بالتناسب) · ونسبته من ساعات الحضور. خمول BiBo اليومي = رقم BiBo نفسه لليوم كله · ونسبته، وقد يشمل جهازًا تُرك مفتوحًا خارج الدوام.',
      'المهام = مفتوحة · متأخرة · أُنجزت يومها.',
      `«الأقل نشاطًا» و«الأعلى خمولًا» بأرقامهم في الصورة الأولى؛ هنا الباقون مرتبين من الأقل نشاطًا للأعلى.${provisional ? ' التصنيف مبدئي: إجازات Odoo لم تُقرأ.' : ''}`,
    ],
    blocks: blocks2,
  };

  /* ── chat lines ── */
  const text = [];
  const when = `${longDayLabel(day)}${shifted ? ' (آخر يوم عمل)' : ''}`;
  if (attendance.ok && bibo.ok) {
    text.push(`تقرير إنتاجية ${when}: حضر ${attendedCount} بالبصمة، أقل نشاطًا ${leastActive.length} وخمول مرتفع ${mostIdle.length}، و${away.length} إجازة/خارج المكتب مستبعدين من التصنيف.`);
    text.push(`الخمول بين البصمتين ${pct(idleShareAll)} من ساعات الحضور، ومتوسط نشاط الفريق في BiBo ${bibo.average ? hours(bibo.average.active_hours) : '—'}.`);
    const low = leastActive[0];
    const high = mostIdle[0];
    const reading = [
      low ? `أقل نشاط ${shortName(low.name)} (${hours(low.bibo.active)} نشاط${low.span ? ` من ${hours(low.span)} حضور` : ''})` : '',
      high ? `أعلى خمول ${shortName(high.name)} (${hours(high.idleIn)} = ${pct(high.idleShare, 0)} من حضوره)` : '',
    ].filter(Boolean);
    text.push(`قراءتي: ${reading.length ? `${reading.join('، و')} — راجعهم مع مهامهم قبل أي حكم.` : 'مفيش حد تحت الحدود المحددة اليوم ده.'}${provisional ? ' (التصنيف مبدئي: إجازات Odoo ما اتقرتش.)' : ''}`);
  } else {
    text.push(`تقرير إنتاجية ${when}: ناقص مصدر — ${problems.join('، ')}. الصورة فيها المتاح بس.`);
  }

  return {
    text: text.join('\n'),
    pages: [page1, page2],
    // For tests and the dry run: who landed where, with the figures.
    facts: { attendedCount, judged: judged.length, leastActive: leastActive.map((p) => p.code), mostIdle: mostIdle.map((p) => p.code), away: away.map((p) => p.code), absent: absent.map((p) => p.code), idleShareAll, idleTotal: round1(idleTotal), spanTotal: round1(spanTotal) },
  };
}

/* ── fetching ─────────────────────────────────────────────────────── */

async function readAttendance(user, day) {
  const body = await attendanceOverview(user, { from: day, to: day, timeOffTimeoutMs: 30_000 });
  if (!body?.connected) throw new Error('خدمة البصمة غير متصلة');
  if (body.range?.snapshot !== day || ['nodata', 'future'].includes(body.snapshot?.type)) throw new Error(`البصمة غير متاحة ليوم ${day}`);
  const rows = [];
  for (const [group, list] of Object.entries(body.snapshot?.people ?? {})) {
    for (const row of list ?? []) {
      rows.push({
        code: row.hr?.hrCode ?? row.code,
        name: row.hr?.nameArabic || row.name || row.hr?.nameEnglish || '',
        department: row.department || '',
        group,
        firstIn: typeof row.first === 'string' ? row.first.slice(0, 5) : null,
        lastOut: typeof row.last === 'string' ? row.last.slice(0, 5) : null,
        lateMinutes: row.late ? Math.round(row.late) : 0,
        leaveCheck: row.leaveCheck,
        pendingTimeOff: row.pendingTimeOff ?? null,
        timeOff: row.timeOff ? { type: row.timeOff.type ?? '', away: Boolean(row.timeOff.away), partial: Boolean(partialLeave(row.timeOff)) } : null,
      });
    }
  }
  return { ok: true, snapshotDay: body.range?.snapshot ?? null, timeOffConnected: Boolean(body.timeOff?.connected), dayType: body.snapshot?.type ?? null, rows };
}

/**
 * The HR person behind a BiBo row, through names.js only: BiBo's id, then the
 * directory's own name lookup (exact, or one clear sound-alike) — the same one
 * that puts the right Arabic name on every BiBo answer. A person found only as
 * a Qodo account (no HR code) is not placed.
 */
export function placeBibo(directory, row) {
  const tries = [{ biboId: row.user_id }, { name: row.name }, { name: row.name_en }, { name: row.name_ar }];
  for (const query of tries) {
    if (!Object.values(query)[0]) continue;
    const person = personByName(directory, query);
    if (person?.code) return person;
  }
  return null;
}

async function pool(items, size, run) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await run(items[index]).catch(() => null);
      }
    })
  );
  return out;
}

export default {
  id: 'productivity',
  label: 'إنتاجية اليوم السابق',
  describe:
    'the previous working day\'s productivity per employee: least active and most idle (BiBo) next to fingerprint attendance hours, each person\'s Qodo tasks and their status, with people on approved leave or away listed apart (two pictures)',
  async build({ call, user, now = new Date(), day = null, settings = {} }) {
    const chosen = reportDay(now, day);
    let target = chosen.day;
    const skipped = [...chosen.skipped];

    // The fingerprint says whether the day was a day off (a holiday): step back to the last working day.
    let attendance;
    for (let tries = 0; tries < 6; tries += 1) {
      attendance = await readAttendance(user, target).catch((error) => ({ ok: false, error: error.message }));
      if (day || !attendance.ok || !attendance.dayType || attendance.dayType === 'work') break;
      skipped.push({ day: target, reason: 'off' });
      do target = addDays(target, -1);
      while (WEEKEND.has(weekday(target)));
    }

    const [directory, teamDay, tasks] = await Promise.all([
      nameDirectory(user).catch(() => null),
      call('bibo_team_day', { date: target }).catch((error) => ({ error: error.message })),
      find('tasks', livePredicate(user))
        .then((list) => ({
          ok: true,
          items: list.map((task) => {
            const department = task.department ?? DEFAULT_DEPARTMENT;
            return {
              assignees: assigneesOf(task),
              type: stageType(department, task.stage),
              dueDate: task.dueDate ?? null,
              completedDay: task.completedAt ? cairoDay(new Date(task.completedAt)) : null,
            };
          }),
        }))
        .catch((error) => ({ ok: false, error: error.message })),
    ]);

    let bibo;
    if (teamDay?.error || !Array.isArray(teamDay?.employees)) {
      bibo = { ok: false, error: teamDay?.error ? String(teamDay.error).slice(0, 80) : 'لا إجابة' };
    } else {
      const rows = teamDay.employees.map((row) => {
        const person = directory ? placeBibo(directory, row) : null;
        return {
          biboId: row.user_id,
          code: person?.code ?? null,
          name: person?.ar || row.name_ar || row.name,
          department: row.department || '',
          active: finite(row.active_hours),
          idle: finite(row.idle_hours),
          idlePct: finite(row.idle_pct),
          verdict: row.verdict ?? null,
          hourly: null,
        };
      });
      // Hour by hour only for those who punched in and out (that is where idle is counted between the punches).
      const punched = new Set(
        (attendance.ok ? attendance.rows : []).filter((row) => ATTENDED.has(row.group) && row.firstIn && row.lastOut).map((row) => key(row.code))
      );
      const wanted = rows.filter((row) => row.code && punched.has(key(row.code)));
      const days = await pool(wanted, 6, (row) => call('bibo_employee_day', { employee: row.biboId, date: target }));
      let hourlyMissing = 0;
      wanted.forEach((row, index) => {
        if (Array.isArray(days[index]?.hourly)) row.hourly = days[index].hourly;
        else hourlyMissing += 1;
      });
      bibo = { ok: true, average: teamDay.average ?? null, rows, hourlyMissing };
    }

    const userByCode = {};
    for (const person of directory?.people ?? []) if (person.code && person.userId) userByCode[person.code] = person.userId;

    return compose(
      { day: target, today: cairoDay(now), skipped, attendance: attendance.ok ? attendance : { ok: false, error: attendance.error }, bibo, tasks, userByCode },
      // Each template keeps its numbers under its own key (settings.productivity.minActiveHours …).
      settings?.productivity ?? {}
    );
  },
};
