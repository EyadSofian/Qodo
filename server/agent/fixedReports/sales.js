/**
 * تقرير المبيعات في صورتين — Taha Aref's daily sales report, as two pictures.
 *
 *   Picture 1 · the report as it is sent today: the previous day and the month
 *     so far (1st → that day): actual collections, paid orders, CRM won deals
 *     (kept apart from money), leads and win rate; target achievement for the
 *     company, each unit and each team; the top and lowest selling courses.
 *   Picture 2 · comparisons only, in clear sections: the month so far against
 *     the previous month through the same day number, against the same month
 *     last year through the same day number, and the top / lowest selling
 *     employees of the month so far.
 *
 * Every figure is read from Insights Hub (the dashboard is the authority for
 * money: USD paid, by payment date) through the person's own `insights_get`
 * tool, and every sum, rank and «قراءتي» line is computed here by rule.
 *
 *   /api/accounting  path totals   collections (`revenue` = USD paid by payment
 *                                  date, credit notes included), paid orders
 *                                  (`orders`), CRM won, leads, win rate — the
 *                                  same block the Overview/Accounting pages show
 *   /api/accounting  path byDay    collections per payment day (the running line)
 *   /api/teams       path targetUnits  targets and paid collections per unit,
 *                                  team and salesperson (page «أداء الوحدات والتيمات»)
 *   /api/courses     path courses  collections per course (page «الدورات»)
 */

import { addDays, cairoDay, change, count, dayLabel, finite, longDayLabel, monthLabel, monthStart, pct, rangeLabel, share, shiftMonths, usd } from './common.js';

/* ── periods ──────────────────────────────────────────────────────── */

const daysInMonth = (day) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();

/** The four windows the report reads, for the report day `day` ('YYYY-MM-DD'). */
export function salesPeriods(day) {
  const prevEnd = shiftMonths(day, -1);
  const lastYearEnd = shiftMonths(day, -12);
  return {
    day: { from: day, to: day },
    mtd: { from: monthStart(day), to: day },
    prev: { from: monthStart(prevEnd), to: prevEnd },
    lastYear: { from: monthStart(lastYearEnd), to: lastYearEnd },
  };
}

/** «1–14 ديسمبر 2026». */
const periodLabel = (period) => `${rangeLabel(period.from, period.to)} ${period.from.slice(0, 4)}`;

/* ── reading one period ───────────────────────────────────────────── */

/**
 * The figures of one window from `/api/accounting` totals. `crm` is false when
 * the live CRM holds no record of that window (only archived rows): Insights
 * keeps older CRM history elsewhere, so leads / won there are unknown, not zero.
 */
export function periodFigures(totals) {
  if (!totals || typeof totals !== 'object') return null;
  const revenue = finite(totals.revenue ?? totals.paidUsd);
  if (revenue === null) return null;
  const crmLeads = finite(totals.crmLeads);
  const archived = finite(totals.archivedLeads);
  const won = finite(totals.won);
  const crm = !(crmLeads === 0 && (won ?? 0) === 0 && (archived ?? 0) > 0);
  const leads = finite(totals.totalLeads);
  const orders = finite(totals.orders ?? totals.invoices);
  return {
    revenue,
    orders,
    avgOrder: orders ? revenue / orders : null,
    won: crm ? won : null,
    leads: crm ? leads : null,
    winRate: crm && leads ? ((won ?? 0) / leads) * 100 : null,
    crm,
  };
}

/** Running total per day of the window, or null when it does not add up to `total`. */
export function runningTotal(byDay, period, total) {
  if (!Array.isArray(byDay)) return null;
  const perDay = new Map();
  for (const row of byDay) {
    const value = finite(row?.revenue);
    if (row?.date && value !== null) perDay.set(row.date, (perDay.get(row.date) ?? 0) + value);
  }
  const points = [];
  let sum = 0;
  for (let date = period.from; date <= period.to; date = addDays(date, 1)) {
    sum += perDay.get(date) ?? 0;
    points.push({ label: String(Number(date.slice(8, 10))), value: Math.round(sum) });
  }
  // The line must end on the period's own total, or it is not shown.
  if (finite(total) === null || Math.abs(sum - total) > 1) return null;
  return points;
}

/* ── units, teams, people ─────────────────────────────────────────── */

/** Company, units and teams with their month target and paid collections. */
export function targetRows(targetUnits) {
  if (!targetUnits || !Array.isArray(targetUnits.units)) return null;
  const row = (kind, name, item) => ({
    kind,
    name,
    target: finite(item?.target),
    paid: finite(item?.paidRevenue),
    achievement: finite(item?.achievement) ?? share(item?.paidRevenue, item?.target),
    remaining: finite(item?.remaining) ?? (finite(item?.target) !== null && finite(item?.paidRevenue) !== null ? item.target - item.paidRevenue : null),
  });
  const rows = [row('company', 'الشركة (كل الوحدات)', targetUnits)];
  for (const unit of targetUnits.units) {
    rows.push(row('unit', unit.nameAr || unit.nameEn || unit.key, unit));
    for (const team of unit.leaders ?? []) rows.push(row('team', team.nameAr || team.nameEn || team.key, team));
  }
  return rows;
}

/** Every salesperson on the month's quota roster (a leader's own sales sit in the team, not here). */
export function rosterPeople(targetUnits) {
  if (!targetUnits || !Array.isArray(targetUnits.units)) return null;
  const people = [];
  const add = (member, team) => {
    if (!member || member.leaderPersonalSales) return;
    people.push({
      id: String(member.employeeId ?? member.key ?? member.name),
      name: String(member.name || member.key || '—'),
      team,
      paid: finite(member.paidRevenue) ?? 0,
      target: finite(member.target),
      achievement: finite(member.achievement) ?? share(member.paidRevenue, member.target),
    });
  };
  for (const unit of targetUnits.units) {
    for (const team of unit.leaders ?? []) for (const member of team.members ?? []) add(member, team.nameAr || team.nameEn || team.key);
  }
  for (const member of [...(targetUnits.standalone ?? []), ...(targetUnits.unassigned ?? [])]) add(member, '—');
  return people;
}

/**
 * Top `n` by collections, and the lowest `n` of the rest (lowest first), among
 * the people with a target this month — someone on the roster with no quota yet
 * (a new joiner) is not ranked.
 */
export function rankPeople(people, n = 5) {
  const ranked = people.filter((person) => (person.target ?? 0) > 0);
  const byPaid = [...ranked].sort((a, b) => b.paid - a.paid || (b.achievement ?? 0) - (a.achievement ?? 0) || a.name.localeCompare(b.name));
  const top = byPaid.slice(0, n);
  const rest = byPaid.slice(n);
  const bottom = rest.slice(-n).reverse();
  return { top, bottom, ranked: ranked.length, unranked: people.length - ranked.length };
}

/** Courses that are not a course: unmatched revenue and the "Other" bucket. */
const NOT_A_COURSE = new Set(['unattributed', 'other']);

/** Top courses by collections, and the lowest among the courses that collected anything. */
export function rankCourses(courses, n = 5) {
  const real = (Array.isArray(courses) ? courses : [])
    .map((course) => ({ key: String(course?.key ?? '').toLowerCase(), name: String(course?.name || course?.course || course?.key || '—'), revenue: finite(course?.revenue) ?? 0, invoices: finite(course?.invoices ?? course?.orders) ?? 0 }))
    .filter((course) => !NOT_A_COURSE.has(course.key) && course.revenue > 0);
  const byRevenue = [...real].sort((a, b) => b.revenue - a.revenue || b.invoices - a.invoices || a.name.localeCompare(b.name));
  const top = byRevenue.slice(0, n);
  const bottom = byRevenue.slice(n).slice(-n).reverse();
  return { top, bottom, total: real.length };
}

/* ── wording ──────────────────────────────────────────────────────── */

/** «الاثنين». */
const weekdayOf = (day) => longDayLabel(day).split(' ')[0];

/** «▲ 12.5%» / «▼ 3.1%» / «—». */
const arrow = (value) => (value === null || value === undefined ? '—' : value === 0 ? '0%' : `${value > 0 ? '▲' : '▼'} ${pct(Math.abs(value))}`);
/** Percentage-point change of a rate: «▼ 4.1 نقطة». */
const points = (now, before) => {
  if (finite(now) === null || finite(before) === null) return '—';
  const diff = Math.round((now - before) * 10) / 10;
  return diff === 0 ? '0 نقطة' : `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)} نقطة`;
};
const moreLess = (value) => (value > 0 ? `أعلى ${pct(value)}` : value < 0 ? `أقل ${pct(Math.abs(value))}` : 'بنفس المستوى');

const METRICS = [
  { key: 'revenue', label: 'التحصيل الفعلي', fmt: usd },
  { key: 'orders', label: 'الأوردرات المدفوعة (فواتير)', fmt: count },
  { key: 'avgOrder', label: 'متوسط الفاتورة', fmt: usd },
  { key: 'won', label: 'صفقات CRM الرابحة', fmt: count },
  { key: 'leads', label: 'الليدز', fmt: count },
  { key: 'winRate', label: 'معدل الفوز (رابحة ÷ ليدز)', fmt: (v) => pct(v), rate: true },
];

const UNAVAILABLE = 'غير متاح';

function comparisonTable(title, current, before, currentPeriod, beforePeriod) {
  return {
    type: 'table',
    title,
    columns: ['المؤشر', rangeLabel(currentPeriod.from, currentPeriod.to) + ' ' + currentPeriod.from.slice(0, 4), rangeLabel(beforePeriod.from, beforePeriod.to) + ' ' + beforePeriod.from.slice(0, 4), 'التغير'],
    rows: METRICS.map((metric) => {
      const a = current?.[metric.key] ?? null;
      const b = before?.[metric.key] ?? null;
      const crmMetric = ['won', 'leads', 'winRate'].includes(metric.key);
      const shown = (fig, value) => (crmMetric && fig && !fig.crm ? UNAVAILABLE : metric.fmt(value));
      const diff = metric.rate ? points(a, b) : arrow(change(a, b));
      return [metric.label, shown(current, a), shown(before, b), diff];
    }),
  };
}

/** The metric that moved down the most against `before` (money and counts only). */
function biggestDrop(current, before) {
  let worst = null;
  for (const metric of METRICS.filter((m) => !m.rate && m.key !== 'avgOrder')) {
    const c = change(current?.[metric.key], before?.[metric.key]);
    if (c !== null && c < 0 && (!worst || c < worst.change)) worst = { label: metric.label, change: c };
  }
  return worst;
}

const fail = (errors, part) => errors.find((error) => error.part === part);
const failNote = (parts, errors) => {
  const missing = parts.map((part) => fail(errors, part)).filter(Boolean);
  if (!missing.length) return null;
  return { type: 'note', tone: 'warning', text: `ما قدرتش أقرأ: ${missing.map((m) => m.label).join('، ')} — الجزء ده مش في الصورة، ومفيش رقم متخمّن مكانه.` };
};

/* ── cross-checks ─────────────────────────────────────────────────── */

const near = (a, b, tolerance = 1) => finite(a) !== null && finite(b) !== null && Math.abs(a - b) <= tolerance;
const money = (value) => (finite(value) === null ? '—' : usd(value));

/**
 * Every figure of the report checked against the same figure read another
 * way, before a video goes out (../reportVideo): the day's collections in the
 * month's per-day list, the per-day list adding up to the month, the courses
 * adding up to the month, each unit's teams adding up to the unit, and the
 * units adding up to the company. A failed check stops the video (the
 * pictures still go, with their own notes). → [{ id, ok, detail }]
 */
export function salesChecks(data, fig = null) {
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail });
  const periods = data.periods ?? salesPeriods(data.day);
  const figures = fig ?? { day: periodFigures(data.totals?.day), mtd: periodFigures(data.totals?.mtd) };
  add('month_read', figures.mtd, figures.mtd ? `تحصيل الشهر ${money(figures.mtd.revenue)}` : 'أرقام الشهر ما اتقرتش');
  add('day_read', figures.day, figures.day ? `تحصيل اليوم ${money(figures.day.revenue)}` : 'أرقام اليوم ما اتقرتش');
  const rows = Array.isArray(data.byDay?.mtd) ? data.byDay.mtd : null;
  if (figures.mtd) {
    const sum = rows ? rows.filter((row) => row?.date >= periods.mtd.from && row?.date <= periods.mtd.to).reduce((total, row) => total + (finite(row?.revenue) ?? 0), 0) : null;
    add('days_add_up', near(sum, figures.mtd.revenue), rows ? `مجموع الأيام ${money(sum)} مقابل الشهر ${money(figures.mtd.revenue)}` : 'التحصيل يوم بيوم ما اتقراش');
    if (figures.day && rows) {
      const ofDay = rows.filter((row) => row?.date === data.day).reduce((total, row) => total + (finite(row?.revenue) ?? 0), 0);
      add('day_in_month', near(ofDay, figures.day.revenue), `اليوم في قايمة الشهر ${money(ofDay)} مقابل أرقام اليوم ${money(figures.day.revenue)}`);
    }
    if (Array.isArray(data.courses)) {
      const courses = data.courses.reduce((total, course) => total + (finite(course?.revenue) ?? 0), 0);
      add('courses_add_up', near(courses, figures.mtd.revenue), `مجموع الدورات ${money(courses)} مقابل الشهر ${money(figures.mtd.revenue)}`);
    } else add('courses_add_up', false, 'تحصيل الدورات ما اتقراش');
  }
  const units = data.targetUnits;
  if (units && Array.isArray(units.units)) {
    for (const unit of units.units) {
      const teams = (unit.leaders ?? []).reduce((total, team) => total + (finite(team?.paidRevenue) ?? 0), 0);
      add(`unit_${unit.key}`, near(teams, unit.paidRevenue), `${unit.nameAr || unit.key}: مجموع الفرق ${money(teams)} مقابل الوحدة ${money(unit.paidRevenue)}`);
    }
    const loose = [...(units.standalone ?? []), ...(units.unassigned ?? [])].reduce((total, person) => total + (finite(person?.paidRevenue) ?? 0), 0);
    const company = units.units.reduce((total, unit) => total + (finite(unit?.paidRevenue) ?? 0), 0) + loose;
    add('units_add_up', near(company, units.paidRevenue), `مجموع الوحدات ${money(company)} مقابل الشركة ${money(units.paidRevenue)}`);
  } else add('units_add_up', false, 'التارجت والوحدات ما اتقروش');
  return checks;
}

/* ── compose ──────────────────────────────────────────────────────── */

/**
 * data: { day, periods, totals: { day, mtd, prev, lastYear } (accounting totals),
 *         byDay: { mtd, prev, lastYear }, targetUnits, courses, errors: [{ part, label, message }] }
 * options: { top } — how many in each ranking (default 5).
 */
export function compose(data, { top = 5 } = {}) {
  const errors = data.errors ?? [];
  const periods = data.periods ?? salesPeriods(data.day);
  const { day } = data;
  const fig = {
    day: periodFigures(data.totals?.day),
    mtd: periodFigures(data.totals?.mtd),
    prev: periodFigures(data.totals?.prev),
    lastYear: periodFigures(data.totals?.lastYear),
  };
  const targets = targetRows(data.targetUnits);
  const company = targets?.[0] ?? null;
  const teams = targets?.filter((row) => row.kind === 'team' && row.target) ?? [];
  const people = rosterPeople(data.targetUnits);
  const courses = data.courses ? rankCourses(data.courses, top) : null;
  const mtdLabel = rangeLabel(periods.mtd.from, periods.mtd.to);
  const elapsed = Number(day.slice(8, 10));
  const monthDays = daysInMonth(day);
  const elapsedShare = share(elapsed, monthDays);
  const daysLeft = monthDays - elapsed;

  /* ── rules for «قراءتي» ── */
  const behind = company && company.achievement !== null && elapsedShare !== null ? company.achievement < elapsedShare : null;
  const weakestTeam = teams.length ? [...teams].sort((a, b) => (a.achievement ?? 0) - (b.achievement ?? 0))[0] : null;
  const perDayNeeded = company && company.remaining !== null && company.remaining > 0 && daysLeft > 0 ? company.remaining / daysLeft : null;

  /* ── picture 1: the daily report ── */
  const summary1 = [];
  const dayName = `يوم ${weekdayOf(day)} ${dayLabel(day)}`;
  if (fig.day && fig.mtd) {
    summary1.push(`التحصيل الفعلي ${dayName} بلغ ${usd(fig.day.revenue)} من ${count(fig.day.orders)} أوردر مدفوع، وفي الشهر (${mtdLabel}) بلغ ${usd(fig.mtd.revenue)} من ${count(fig.mtd.orders)} أوردر.`);
  } else if (fig.mtd) {
    summary1.push(`التحصيل الفعلي في الشهر (${mtdLabel}) بلغ ${usd(fig.mtd.revenue)} من ${count(fig.mtd.orders)} أوردر مدفوع.`);
  }
  if (fig.mtd?.crm) summary1.push(`صفقات CRM الرابحة (رقم منفصل عن التحصيل) في الشهر ${count(fig.mtd.won)} من ${count(fig.mtd.leads)} ليد بمعدل فوز ${pct(fig.mtd.winRate)}${fig.day?.crm ? `، و${dayName} ${count(fig.day.won)} من ${count(fig.day.leads)} ليد` : ''}.`);
  if (company?.achievement !== null && company) {
    summary1.push(`الشركة حققت ${pct(company.achievement)} من تارجت الشهر (${usd(company.target)}) بعد مرور ${elapsed} من ${monthDays} يوم، أي ${pct(elapsedShare)} من الشهر${behind === null ? '' : behind ? ' — أبطأ من المعدل المطلوب' : ' — على المعدل أو أسرع'}.`);
  }
  const advice = [];
  if (perDayNeeded !== null) advice.push(`المطلوب لباقي الشهر ${usd(perDayNeeded)} في اليوم (المتبقي ${usd(company.remaining)} على ${daysLeft} يوم)`);
  if (weakestTeam) advice.push(`أولوية المتابعة: ${weakestTeam.name} (أقل تحقيق ${pct(weakestTeam.achievement)}، والمتبقي ${usd(weakestTeam.remaining)})`);
  if (advice.length) summary1.push(`قراءتي: ${advice.join('، و')}.`);
  if (!summary1.length) summary1.push('ما قدرتش أقرأ أرقام المبيعات من Insights Hub دلوقتي — التفاصيل في الملاحظة تحت.');

  const blocks1 = [];
  const headline = [];
  if (fig.day) headline.push({ label: `التحصيل يوم ${dayLabel(day)}`, value: usd(fig.day.revenue) });
  if (fig.mtd) headline.push({ label: `التحصيل ${mtdLabel}`, value: usd(fig.mtd.revenue) });
  if (company?.achievement !== null && company) headline.push({ label: 'تحقيق تارجت الشهر', value: pct(company.achievement) });
  if (fig.mtd?.crm) headline.push({ label: 'صفقات CRM رابحة بالشهر', value: count(fig.mtd.won) });
  if (headline.length) blocks1.push({ type: 'stats', items: headline });

  if (fig.day || fig.mtd) {
    const cell = (f, metric) => (!f ? '—' : ['won', 'leads', 'winRate'].includes(metric.key) && !f.crm ? UNAVAILABLE : metric.fmt(f[metric.key]));
    blocks1.push({
      type: 'table',
      title: 'اليوم السابق والشهر حتى اليوم',
      columns: ['المؤشر', `يوم ${dayLabel(day)}`, `الشهر ${mtdLabel}`],
      rows: METRICS.map((metric) => [metric.label, cell(fig.day, metric), cell(fig.mtd, metric)]),
    });
  }
  const note1 = failNote(['day', 'mtd'], errors);
  if (note1) blocks1.push(note1);

  if (targets) {
    blocks1.push({
      type: 'progress',
      title: `تحقيق تارجت الشهر حتى ${dayLabel(day)} — الشركة والوحدات والفرق`,
      items: targets.map((row) => ({
        label: row.kind === 'team' ? `↳ ${row.name}` : row.name,
        value: row.achievement !== null ? Math.round(row.achievement * 10) / 10 : null,
        caption: `${usd(row.paid)} من ${usd(row.target)} · المتبقي ${usd(row.remaining)}`,
      })),
    });
  } else {
    const note = failNote(['targets'], errors);
    if (note) blocks1.push(note);
  }

  if (courses?.top.length) {
    const rows = [];
    for (let i = 0; i < Math.max(courses.top.length, courses.bottom.length); i += 1) {
      const high = courses.top[i];
      const low = courses.bottom[i];
      rows.push([high?.name ?? '', high ? usd(high.revenue) : '', high ? count(high.invoices) : '', low?.name ?? '', low ? usd(low.revenue) : '', low ? count(low.invoices) : '']);
    }
    blocks1.push({
      type: 'table',
      title: `الدورات الأعلى والأقل تحصيلًا (${mtdLabel} · من ${count(courses.total)} دورة عليها تحصيل)`,
      columns: ['الأعلى تحصيلًا', 'التحصيل', 'أوردرات', 'الأقل تحصيلًا', 'التحصيل', 'أوردرات'],
      rows,
    });
  }
  const noteCourses = failNote(['courses'], errors);
  if (noteCourses) blocks1.push(noteCourses);
  blocks1.push({
    type: 'note',
    tone: 'info',
    text:
      'الأساس: التحصيل الفعلي = فواتير مدفوعة بالدولار بتاريخ الدفع، شامل إشعارات الدائن. صفقات CRM الرابحة = ليدز الفترة اللي وصلت Won في CRM، رقم منفصل عن التحصيل. ' +
      'التارجت = تحصيل موظفي التارجت ÷ تارجت الشهر كامل. المصدر: Insights Hub.',
  });

  const page1 = {
    title: `تقرير المبيعات — ${dayLabel(day)}`,
    subtitle: `الصورة 1 من 2 · اليوم السابق ${longDayLabel(day)} والشهر حتى اليوم ${periodLabel(periods.mtd)}`,
    summary: summary1,
    blocks: blocks1,
  };

  /* ── picture 2: comparisons ── */
  const prevChange = change(fig.mtd?.revenue, fig.prev?.revenue);
  const lyChange = change(fig.mtd?.revenue, fig.lastYear?.revenue);
  const ranked = people ? rankPeople(people, top) : null;
  const summary2 = [];
  if (fig.mtd && (fig.prev || fig.lastYear)) {
    const parts = [];
    if (prevChange !== null) parts.push(`${moreLess(prevChange)} من نفس الفترة في ${monthLabel(periods.prev.to)} (${usd(fig.prev.revenue)})`);
    if (lyChange !== null) parts.push(`${moreLess(lyChange)} من نفس الفترة في ${monthLabel(periods.lastYear.to)} (${usd(fig.lastYear.revenue)})`);
    if (parts.length) summary2.push(`تحصيل الشهر (${periodLabel(periods.mtd)}) بلغ ${usd(fig.mtd.revenue)}، ${parts.join('، و')}.`);
  }
  if (ranked?.top.length) {
    const best = ranked.top[0];
    const worst = ranked.bottom[0];
    summary2.push(`الأعلى بيعًا ${best.name} بتحصيل ${usd(best.paid)}${best.achievement !== null ? ` (${pct(best.achievement)} من تارجته)` : ''}${worst ? `، والأقل ${worst.name} بتحصيل ${usd(worst.paid)}` : ''}.`);
  }
  const reading = [];
  const drop = biggestDrop(fig.mtd, fig.prev);
  if (drop) reading.push(`أكبر تراجع عن الشهر السابق في ${drop.label} (${arrow(drop.change)})`);
  const dropYear = biggestDrop(fig.mtd, fig.lastYear);
  if (dropYear) reading.push(`${drop ? 'عن' : 'أكبر تراجع عن'} السنة السابقة في ${dropYear.label} (${arrow(dropYear.change)})`);
  const zero = people ? people.filter((person) => (person.target ?? 0) > 0 && person.paid <= 0).length : 0;
  if (zero) reading.push(`${zero} من موظفي التارجت لسه بدون أي تحصيل في الشهر`);
  if (reading.length) summary2.push(`قراءتي: ${reading.join('، و')}.`);
  if (!summary2.length) summary2.push('ما قدرتش أقرأ أرقام المقارنة من Insights Hub دلوقتي — التفاصيل في الملاحظة تحت.');

  const blocks2 = [];
  if (fig.mtd && fig.prev) blocks2.push(comparisonTable(`1) مقابل الشهر السابق لنفس اليوم (${periodLabel(periods.prev)})`, fig.mtd, fig.prev, periods.mtd, periods.prev));
  else {
    const note = failNote(['mtd', 'prev'], errors);
    if (note) blocks2.push(note);
  }
  if (fig.mtd && fig.lastYear) {
    blocks2.push(comparisonTable(`2) مقابل نفس الشهر من السنة السابقة (${periodLabel(periods.lastYear)})`, fig.mtd, fig.lastYear, periods.mtd, periods.lastYear));
    if (!fig.lastYear.crm) blocks2.push({ type: 'note', tone: 'info', text: `ليدز وصفقات CRM لـ${periodLabel(periods.lastYear)} مش موجودة في سجل CRM الحالي في Insights (السجل القديم بالشهر كامل بس)، فمكتوبة «غير متاح» بدل صفر.` });
  } else {
    const note = failNote(['lastYear'], errors);
    if (note) blocks2.push(note);
  }

  const line = [];
  const lineOf = (key, name) => {
    const pointsOf = runningTotal(data.byDay?.[key], periods[key], fig[key]?.revenue);
    if (pointsOf) line.push({ name, points: pointsOf });
  };
  lineOf('mtd', monthLabel(day));
  if (line.length) {
    lineOf('prev', monthLabel(periods.prev.to));
    lineOf('lastYear', monthLabel(periods.lastYear.to));
  }
  if (line.length >= 2) blocks2.push({ type: 'line', title: 'التحصيل التراكمي يومًا بيوم (بالدولار، حسب يوم الشهر)', unit: '$', series: line });

  const personRow = (person, index) => [String(index + 1), person.name, person.team, usd(person.paid), person.achievement === null ? '—' : pct(person.achievement)];
  if (ranked?.top.length) {
    blocks2.push({
      type: 'table',
      title: `3) الموظفين الأعلى بيعًا (${mtdLabel})`,
      columns: ['#', 'الموظف', 'الفريق', 'التحصيل', 'تحقيق تارجته'],
      rows: ranked.top.map(personRow),
    });
  }
  if (ranked?.bottom.length) {
    blocks2.push({
      type: 'table',
      title: `4) الموظفين الأقل بيعًا (${mtdLabel})`,
      columns: ['#', 'الموظف', 'الفريق', 'التحصيل', 'تحقيق تارجته'],
      rows: ranked.bottom.map(personRow),
    });
  }
  if (!ranked) {
    const note = failNote(['targets'], errors);
    if (note) blocks2.push(note);
  }
  blocks2.push({
    type: 'note',
    tone: 'info',
    text:
      `كل فترة من أول الشهر لنفس رقم اليوم (${elapsed}). التحصيل بالدولار بتاريخ الدفع شامل إشعارات الدائن. الصفقات الرابحة حسب تاريخ إنشاء الليد، والليدز الأقدم أخدت وقت أطول تتقفل. ` +
      `ترتيب الموظفين بين ${ranked ? count(ranked.ranked) : '—'} موظف عليهم تارجت الشهر${ranked?.unranked ? ` (${count(ranked.unranked)} على القائمة من غير تارجت مش داخلين)` : ''}، والتحقيق من تارجت الشهر كامل.`,
  });

  const page2 = {
    title: `مقارنات المبيعات — ${dayLabel(day)}`,
    subtitle: `الصورة 2 من 2 · ${periodLabel(periods.mtd)} مقابل ${periodLabel(periods.prev)} و${periodLabel(periods.lastYear)}`,
    summary: summary2,
    blocks: blocks2,
  };

  /* ── chat text ── */
  const text = [];
  if (fig.mtd) {
    text.push(
      `تقرير المبيعات عن ${longDayLabel(day)}: تحصيل ${fig.day ? usd(fig.day.revenue) : '—'} في اليوم، و${usd(fig.mtd.revenue)} من ${mtdLabel}${company?.achievement !== null && company ? ` (${pct(company.achievement)} من تارجت الشهر)` : ''}.`
    );
    const cmp = [];
    if (prevChange !== null) cmp.push(`${arrow(prevChange)} عن نفس الفترة من الشهر السابق`);
    if (lyChange !== null) cmp.push(`${arrow(lyChange)} عن نفس الفترة من السنة السابقة`);
    if (cmp.length) text.push(`المقارنة: ${cmp.join('، و')}.`);
  } else {
    text.push(`تقرير المبيعات عن ${longDayLabel(day)}: ما قدرتش أقرأ تحصيل الشهر من Insights Hub دلوقتي.`);
  }
  const lastLine = summary1.find((line) => line.startsWith('قراءتي'));
  if (lastLine) text.push(lastLine);

  return { text: text.join('\n'), pages: [page1, page2], checks: salesChecks(data, fig) };
}

/* ── build ────────────────────────────────────────────────────────── */

const LABELS = {
  day: 'أرقام اليوم السابق',
  mtd: 'أرقام الشهر حتى اليوم',
  prev: 'أرقام نفس الفترة من الشهر السابق',
  lastYear: 'أرقام نفس الفترة من السنة السابقة',
  targets: 'التارجت والموظفين (صفحة أداء الوحدات والتيمات)',
  courses: 'تحصيل الدورات',
};

/** One `insights_get` read; the value at `path`, or a thrown error. */
async function readHub(call, endpoint, params, path, extra = {}) {
  const answer = await call('insights_get', { endpoint, params, path, ...extra });
  if (!answer || typeof answer !== 'object') throw new Error(`${endpoint} ${path}: unreadable answer`);
  if (answer.httpStatus && Number(answer.httpStatus) !== 200) throw new Error(`${endpoint}: HTTP ${answer.httpStatus}`);
  if (answer.kind === 'missing' || answer.outlineOnly) throw new Error(`${endpoint}: nothing complete at ${path}`);
  if (answer.data === undefined || answer.data === null) throw new Error(`${endpoint}: no data at ${path}`);
  return answer.data;
}

export default {
  id: 'sales',
  label: 'تقرير المبيعات (صورتين)',
  describe:
    'the daily sales report in exactly two pictures: (1) the previous day and the month so far — actual collections, paid orders, CRM won deals, leads and win rate, target achievement for the company, units and teams, top and lowest selling courses; ' +
    '(2) comparisons — the month so far vs the previous month through the same day, vs the same month last year through the same day, and the top / lowest selling employees',
  async build({ call, now = new Date(), day = null, settings = {} }) {
    const reportDay = day || addDays(cairoDay(now), -1);
    const periods = salesPeriods(reportDay);
    const top = Math.min(Math.max(Math.round(finite(settings?.sales?.topCount) ?? 5), 3), 10);
    const errors = [];
    const totals = {};
    const byDay = {};
    const attempt = async (part, run) => {
      try {
        return await run();
      } catch (error) {
        errors.push({ part, label: LABELS[part] ?? part, message: error?.message ?? String(error) });
        return null;
      }
    };
    const window = (period) => ({ from: period.from, to: period.to });

    // One at a time: the Hub may be waking up, and parallel cold reads time out.
    for (const key of ['mtd', 'day', 'prev', 'lastYear']) {
      totals[key] = await attempt(key, () => readHub(call, '/api/accounting', window(periods[key]), 'totals'));
    }
    for (const key of ['mtd', 'prev', 'lastYear']) {
      if (!totals[key]) continue;
      // The running line is a nicety: a failure only drops that line.
      byDay[key] = await readHub(call, '/api/accounting', window(periods[key]), 'byDay', { limit: 40 }).catch(() => null);
    }
    const targetUnits = await attempt('targets', () => readHub(call, '/api/teams', window(periods.mtd), 'targetUnits'));
    const courses = await attempt('courses', () =>
      readHub(call, '/api/courses', window(periods.mtd), 'courses', { limit: 300, fields: ['key', 'name', 'course', 'revenue', 'invoices', 'orders'] })
    );

    return compose({ day: reportDay, periods, totals, byDay, targetUnits, courses, errors }, { top });
  },
};
