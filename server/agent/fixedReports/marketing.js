/**
 * تقرير التسويق — Taha Aref's daily marketing report, rebuilt on his reference
 * video (2026-12-16): the month so far against the same days of the month
 * before, never one day against the day before.
 *
 *   1. Spend         1→day this month vs 1→same day last month, and against
 *                    the month's media plan (how much of the plan is spent vs
 *                    how much of the month has gone, what is left per day).
 *   2. Leads         all CRM leads and the platforms' own leads, cost per
 *                    platform lead and per CRM lead, both months.
 *   3. Conversion    won ÷ leads and lost ÷ leads; of the closed ones, how
 *                    many were lost; last month's conversion at the same point.
 *   4. Courses       leads and conversion per course (every lead counted: the
 *                    rows end with «باقي الكورسات» so they add up to the total).
 *   5. Collected     money collected (Accounting USD Paid, by payment date)
 *                    and orders, both months, and collected ÷ spend.
 *   6. Interventions courses that break a rule against the media plan
 *                    (DEFAULTS, adjustable through settings.marketing).
 *                    Each with the step to take, strongest first.
 *
 * Sources — the Insights Hub, read through the person's own `insights_get`:
 *   /api/overview  month so far        totals, courseSales, trend (per day)
 *   /api/overview  last month, same days   (the same three)
 *   /api/overview  the report day      courseSales (a course's cost per lead that day)
 *   /api/media-plan  the month         budget, and per course target leads and CPL
 *
 * Nothing is attributed here: a day's collections are never tied to the
 * campaigns that spent that day (the old one-day report did that, and its
 * campaign ROAS and «best campaign» lines read wrong). Every figure is the hub's own
 * or a plain sum/ratio of them, and `marketingChecks` proves the figures agree
 * with each other.
 */

import { addDays, cairoDay, cairoTime, count, dayLabel, finite, monthLabel, monthStart, shiftMonths, usd } from './common.js';

/* ── adjustable numbers (settings.marketing overrides any of them) ── */

export const DEFAULTS = {
  spikeMultiple: 2, // a course's cost per lead on the report day ≥ this × its plan CPL …
  spikeMinSpend: 50, // … with at least this spent on it that day
  costlyMultiple: 1.3, // a course's month cost per CRM lead ≥ this × its plan CPL
  behindShare: 70, // a course's leads below this % of its plan for the days gone
  lowConversionShare: 50, // a course's conversion below this % of its own last month …
  lowConversionLeads: 100, // … with at least this many leads this month
  paceGap: 8, // spend this many points behind (or 12 ahead of) the share of the month gone
  courseRows: 7,
};

/* ── periods ──────────────────────────────────────────────────────── */

const daysInMonth = (day) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();
const dayOfMonth = (day) => Number(day.slice(8, 10));
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const monthName = (day) => MONTHS_AR[Number(day.slice(5, 7)) - 1];

/** The windows the report reads for the report day `day`. */
export function marketingPeriods(day) {
  const prevEnd = shiftMonths(day, -1);
  return {
    day: { from: day, to: day },
    mtd: { from: monthStart(day), to: day },
    prev: { from: monthStart(prevEnd), to: prevEnd },
  };
}

/* ── figures ──────────────────────────────────────────────────────── */

const ratio = (part, whole) => {
  const a = finite(part);
  const b = finite(whole);
  return a === null || b === null || b === 0 ? null : a / b;
};
/** «8,044» — whole numbers with thousands; «6.59» below 100. */
const amount = (value) => {
  const n = finite(value);
  if (n === null) return '—';
  return Math.abs(n) >= 100 ? Math.round(n).toLocaleString('en-US') : String(Number(n.toFixed(2)));
};
const percent = (value, digits = 1) => {
  const n = finite(value);
  return n === null ? '—' : `${Number(n.toFixed(digits))}%`;
};
/** Change in % from `before` to `now`, one decimal, or null. */
const delta = (now, before) => {
  const a = finite(now);
  const b = finite(before);
  return a === null || b === null || b === 0 ? null : Math.round(((a - b) / Math.abs(b)) * 1000) / 10;
};
const signed = (value) => (value === null ? '—' : `${value > 0 ? '+' : ''}${value}%`);

/** Course names as the plan and the hub write them: «Automotive» = «Auto», «Décor (Interior)» = «Interior». */
const COURSE_KEYS = { automotive: 'auto', 'décor (interior)': 'interior', decor: 'interior', 'interior design': 'interior' };
export const courseKey = (name) => {
  const key = String(name ?? '').trim().toLowerCase();
  return COURSE_KEYS[key] ?? key;
};
const COURSE_AR = { auto: 'أوتوموتيف', interior: 'الديكور', mech: 'الميكانيكا', elec: 'الكهرباء', struc: 'الإنشائي', arch: 'المعماري' };
const courseName = (name) => COURSE_AR[courseKey(name)] ?? String(name);

/** One window from /api/overview: totals and the per-course and per-day rows. */
export function windowFigures(overview) {
  const t = overview?.totals;
  if (!t || finite(t.spend) === null) return null;
  const spend = finite(t.spend);
  const leads = finite(t.totalLeads) ?? 0;
  const won = finite(t.won) ?? 0;
  const lost = finite(t.lost) ?? 0;
  const revenue = finite(t.accountingRevenue ?? t.revenue) ?? 0;
  const platformLeads = finite(t.platformLeads);
  const trend = Array.isArray(overview.trend) ? overview.trend : [];
  const courses = (Array.isArray(overview.courseSales) ? overview.courseSales : [])
    .map((row) => ({
      name: String(row.course ?? '').trim(),
      leads: finite(row.leads) ?? 0,
      won: finite(row.won) ?? 0,
      spend: finite(row.spend) ?? 0,
      crmCpl: finite(row.crmCpl),
    }))
    .filter((row) => row.name);
  return {
    spend,
    spendByPlatform: t.spendByPlatform ?? null,
    leads,
    platformLeads,
    won,
    lost,
    closed: won + lost,
    open: leads - won - lost,
    conversion: leads ? (won / leads) * 100 : null,
    lostRate: leads ? (lost / leads) * 100 : null,
    revenue,
    orders: finite(t.orders),
    roas: ratio(revenue, spend),
    platformCpl: ratio(spend, platformLeads),
    courses,
    trend,
    range: overview.prevRange ?? null,
    comparable: overview.prevComparable,
    coverage: overview.spendCoverage ?? null,
  };
}

/**
 * The course rows of the month, largest first, cut to `rows`; whatever is not
 * shown (smaller courses and leads with no course) is one «باقي الكورسات» row,
 * so the rows always add up to the month's leads and won deals.
 */
export function courseRows(now, prev, rows = DEFAULTS.courseRows) {
  const before = new Map((prev?.courses ?? []).map((row) => [courseKey(row.name), row]));
  const sorted = [...now.courses].filter((row) => row.leads > 0).sort((a, b) => b.leads - a.leads || b.won - a.won);
  const shown = sorted.slice(0, rows).map((row) => {
    const last = before.get(courseKey(row.name)) ?? null;
    return {
      ...row,
      conversion: row.leads ? (row.won / row.leads) * 100 : null,
      cpl: ratio(row.spend, row.leads),
      prev: last ? { leads: last.leads, won: last.won, conversion: last.leads ? (last.won / last.leads) * 100 : null } : null,
    };
  });
  const leads = now.leads - shown.reduce((sum, row) => sum + row.leads, 0);
  const won = now.won - shown.reduce((sum, row) => sum + row.won, 0);
  if (leads > 0 || won > 0) shown.push({ name: 'باقي الكورسات', rest: true, leads, won, spend: null, conversion: leads ? (won / leads) * 100 : null, cpl: null, prev: null });
  return shown;
}

/** The month's plan from /api/media-plan: budget, and per course target leads and CPL. */
export function planFigures(mediaPlan) {
  const plan = mediaPlan?.plan;
  if (!plan || typeof plan !== 'object') return null;
  const budget = finite(plan.totalMarketingBudgetUsd ?? plan.overallMarketingBudgetUsd);
  const courses = new Map(
    (Array.isArray(plan.courses) ? plan.courses : []).map((row) => [courseKey(row.key ?? row.label), { label: row.label, targetLeads: finite(row.targetLeads), targetCpl: finite(row.targetCpl) }]),
  );
  return { month: plan.month ?? null, status: plan.status ?? null, budget, leadTarget: finite(plan.leadTarget), courses };
}

/* ── the rules ────────────────────────────────────────────────────── */

/**
 * Courses and spend that need someone to act, each with the figures behind it.
 * Strongest first (money involved). Rules (DEFAULTS):
 *   spike   the course's cost per CRM lead on the report day ≥ spikeMultiple × its plan CPL
 *   costly  its month cost per CRM lead ≥ costlyMultiple × its plan CPL
 *   behind  its month leads < behindShare % of its plan for the days gone
 *   lowConv ≥ lowConversionLeads leads and conversion < lowConversionShare % of its own last month
 *   pace    the whole month's spend behind / ahead of the month gone (paceGap points)
 */
export function findings({ day, now, prev, today, plan, options = DEFAULTS }) {
  const out = [];
  const gone = dayOfMonth(day) / daysInMonth(day);
  const todayByCourse = new Map((today?.courses ?? []).map((row) => [courseKey(row.name), row]));
  for (const row of now.courses) {
    const key = courseKey(row.name);
    const target = plan?.courses.get(key) ?? null;
    const last = (prev?.courses ?? []).find((item) => courseKey(item.name) === key) ?? null;
    const cpl = finite(row.crmCpl) ?? ratio(row.spend, row.leads);
    const name = row.name;
    const daily = todayByCourse.get(key);
    const dayCpl = daily ? ratio(daily.spend, daily.leads) : null;
    if (target?.targetCpl && daily && daily.spend >= options.spikeMinSpend && (daily.leads === 0 || dayCpl >= options.spikeMultiple * target.targetCpl)) {
      out.push({
        rule: 'spike',
        course: name,
        weight: daily.spend * 3,
        tone: 'bad',
        title: 'تكلفة الليد قافزة',
        lines: [
          daily.leads ? `${amount(dayCpl)} دولار لليد يوم ${dayOfMonth(day)} · ${count(daily.leads)} ليدز بـ${amount(daily.spend)}` : `صرف ${amount(daily.spend)} دولار يوم ${dayOfMonth(day)} من غير ولا ليد`,
          `الخطة ${amount(target.targetCpl)} دولار لليد · الشهر كله ${amount(cpl)}`,
        ],
        action: 'راجع الكرياتيف والاستهداف',
      });
    } else if (target?.targetCpl && row.leads > 0 && cpl >= options.costlyMultiple * target.targetCpl && row.spend >= options.spikeMinSpend) {
      out.push({
        rule: 'costly',
        course: name,
        weight: row.spend,
        tone: 'warn',
        title: 'الليد أغلى من الخطة',
        lines: [`${amount(cpl)} دولار لليد من 1 إلى ${dayOfMonth(day)} · الخطة ${amount(target.targetCpl)}`, `صرف ${amount(row.spend)} على ${count(row.leads)} ليد`],
        action: 'راجع الاستهداف والميزانية',
      });
    }
    if (target?.targetLeads) {
      const due = target.targetLeads * gone;
      if (due >= 20 && row.leads < (options.behindShare / 100) * due) {
        out.push({
          rule: 'behind',
          course: name,
          weight: (due - row.leads) * (target.targetCpl ?? 5),
          tone: 'warn',
          title: 'الليدز متأخرة عن الخطة',
          lines: [`${count(row.leads)} ليد من ${count(Math.round(due))} المفروض لحد يوم ${dayOfMonth(day)}`, `خطة الشهر ${count(target.targetLeads)} ليد · وصلنا ${percent((row.leads / target.targetLeads) * 100, 0)}`],
          action: 'زوّد الصرف على الإعلانات الشغالة',
        });
      }
    }
    const conversion = row.leads ? (row.won / row.leads) * 100 : null;
    const before = last && last.leads >= 50 ? (last.won / last.leads) * 100 : null;
    if (row.leads >= options.lowConversionLeads && before && conversion < (options.lowConversionShare / 100) * before) {
      out.push({
        rule: 'lowConv',
        course: name,
        weight: row.spend + row.leads,
        tone: 'warn',
        title: 'ليدز كتير وقفل قليل',
        lines: [`${count(row.leads)} ليد · ${count(row.won)} مكسوبة · تحويل ${percent(conversion)}`, `نفس الفترة ${monthName(shiftMonths(day, -1))}: ${count(last.leads)} ليد · تحويل ${percent(before)}`],
        action: 'راجع جودة الليد ومتابعة المبيعات',
      });
    }
  }
  if (plan?.budget) {
    const spent = (now.spend / plan.budget) * 100;
    const elapsed = gone * 100;
    const left = plan.budget - now.spend;
    const daysLeft = daysInMonth(day) - dayOfMonth(day);
    if (spent < elapsed - options.paceGap || spent > elapsed + options.paceGap * 1.5) {
      const behind = spent < elapsed;
      out.push({
        rule: 'pace',
        course: null,
        weight: Math.abs(elapsed - spent) * plan.budget / 100,
        tone: behind ? 'info' : 'bad',
        tag: 'الميزانية',
        title: behind ? 'الصرف متأخر عن الشهر' : 'الصرف أسرع من الخطة',
        lines: [`${amount(now.spend)} من ${amount(plan.budget)} = ${percent(spent, 0)}${behind ? ' بس' : ''}`, `والشهر عدّى ${percent(elapsed, 0)}${daysLeft > 0 ? ` · باقي ${amount(left)}` : ''}`, ...(daysLeft > 0 ? [`في ${count(daysLeft)} يوم = ${amount(left / daysLeft)} كل يوم`] : [])],
        action: behind ? 'تسريع الصرف' : 'تهدئة الصرف',
      });
    }
  }
  // Today's money burning first, then the month's pace, then the rest by the money involved.
  return out.sort((a, b) => (PRIORITY[b.rule] ?? 0) - (PRIORITY[a.rule] ?? 0) || b.weight - a.weight);
}

const PRIORITY = { spike: 4, pace: 3, costly: 2, lowConv: 2, behind: 1 };

/** The strongest finding of each course (and the budget), at most `limit`. */
export function topFindings(list, limit = 3) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = item.course ?? `:${item.rule}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length === limit) break;
  }
  return out;
}

/* ── the checks (one that fails is told to REPORT_ALERT_EMAILS) ───── */

const near = (a, b, tolerance) => finite(a) !== null && finite(b) !== null && Math.abs(finite(a) - finite(b)) <= tolerance;

/**
 * Every figure agrees with the others: platform spend adds up to the spend,
 * the days add up to the month (spend, leads, won, money), the report day in
 * the month's own days equals the report day read alone, the course rows add
 * up to the leads and won, the windows are the ones asked for.
 */
export function marketingChecks(data) {
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail });
  const { now, prev, today, periods } = data;
  for (const [name, w, period] of [['الشهر', now, periods.mtd], ['الشهر اللي فات', prev, periods.prev]]) {
    if (!w) {
      add(`${name}:read`, false, `أرقام ${name} ما اتقرتش`);
      continue;
    }
    if (w.spendByPlatform) {
      const sum = Object.values(w.spendByPlatform).reduce((total, value) => total + (finite(value) ?? 0), 0);
      add(`${name}:platforms`, near(sum, w.spend, 0.05), `صرف المنصات ${amount(sum)} = الصرف ${amount(w.spend)} (${name})`);
    }
    const days = w.trend.filter((row) => row.date >= period.from && row.date <= period.to);
    const sum = (key) => days.reduce((total, row) => total + (finite(row[key]) ?? 0), 0);
    add(`${name}:days`, days.length === daysBetween(period.from, period.to) + 1, `أيام ${name}: ${days.length} من ${daysBetween(period.from, period.to) + 1}`);
    add(`${name}:spendDays`, near(sum('spend'), w.spend, 0.05), `صرف الأيام ${amount(sum('spend'))} = صرف ${name} ${amount(w.spend)}`);
    add(`${name}:leadDays`, sum('leads') === w.leads, `ليدز الأيام ${count(sum('leads'))} = ليدز ${name} ${count(w.leads)}`);
    add(`${name}:wonDays`, sum('won') === w.won, `المكسوب في الأيام ${count(sum('won'))} = ${count(w.won)}`);
    add(`${name}:moneyDays`, near(sum('revenue'), w.revenue, 0.5), `تحصيل الأيام ${amount(sum('revenue'))} = تحصيل ${name} ${amount(w.revenue)}`);
    add(`${name}:closed`, w.won + w.lost <= w.leads, `المكسوب + الخسران (${count(w.won + w.lost)}) ≤ الليدز (${count(w.leads)})`);
    const courseLeads = w.courses.reduce((total, row) => total + row.leads, 0);
    const courseWon = w.courses.reduce((total, row) => total + row.won, 0);
    add(`${name}:courses`, courseLeads <= w.leads && courseWon <= w.won, `ليدز الكورسات ${count(courseLeads)} ≤ ${count(w.leads)} والمكسوب ${count(courseWon)} ≤ ${count(w.won)}`);
  }
  if (now?.range) add('mtd:prevRange', now.range.from === periods.prev.from && now.range.to === periods.prev.to, `فترة المقارنة عند الداشبورد ${now.range.from} → ${now.range.to} = ${periods.prev.from} → ${periods.prev.to}`);
  if (now && today) {
    const inMonth = now.trend.find((row) => row.date === periods.day.from);
    add('day:spend', inMonth && near(inMonth.spend, today.spend, 0.05), `صرف يوم ${dayLabel(periods.day.from)} في الشهر ${amount(inMonth?.spend)} = لوحده ${amount(today.spend)}`);
    add('day:leads', inMonth && finite(inMonth.leads) === today.leads, `ليدز يوم ${dayLabel(periods.day.from)} في الشهر ${count(inMonth?.leads)} = لوحده ${count(today.leads)}`);
    const courseSpend = today.courses.reduce((total, row) => total + row.spend, 0);
    add('day:courses', courseSpend <= today.spend + 0.05, `صرف الكورسات يوم ${dayLabel(periods.day.from)} ${amount(courseSpend)} ≤ ${amount(today.spend)}`);
  }
  if (now?.coverage && now.coverage.complete === false) add('mtd:coverage', false, 'الداشبورد بيقول إن صرف الشهر لسه مش كامل');
  return checks;
}

/* ── the report ───────────────────────────────────────────────────── */

/**
 * data = { day, cutAt, periods, mtd, prev, today, plan, errors }
 *   mtd / prev / today: the `data` of /api/overview for each window
 *   plan: the `data` of /api/media-plan for the month
 * → { text, pages: [page], checks }
 */
export function compose(data, options = {}) {
  const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options ?? {}).filter(([key, value]) => key in DEFAULTS && finite(value) !== null && finite(value) >= 0).map(([key, value]) => [key, finite(value)])) };
  const day = data.day;
  const periods = data.periods ?? marketingPeriods(day);
  const errors = data.errors ?? {};
  const now = windowFigures(data.mtd);
  const prev = windowFigures(data.prev);
  const today = windowFigures(data.today);
  const plan = planFigures(data.plan);
  const d = dayOfMonth(day);
  const thisMonth = monthName(day);
  const lastMonth = monthName(periods.prev.to);
  const mine = `من 1 إلى ${d} ${thisMonth}`;
  const theirs = `من 1 إلى ${dayOfMonth(periods.prev.to)} ${lastMonth}`;
  const cut = data.cutAt ? `${dayLabel(cairoDay(data.cutAt))} · ${cairoTime(data.cutAt)}` : null;

  if (!now) {
    const reason = errors.mtd ? `: ${errors.mtd}` : '';
    return {
      text: `تقرير التسويق — ${mine}: الداشبورد ما ردّش، فمفيش أرقام المرة دي${reason}.`,
      pages: [{ title: `تقرير التسويق — ${mine}`, subtitle: monthLabel(day), summary: [`ما قدرناش نقرا أرقام الشهر من الداشبورد${reason}.`], blocks: [{ type: 'note', tone: 'warning', text: `أرقام الشهر ما اتقرتش${reason}.` }] }],
      checks: [{ id: 'mtd:read', ok: false, detail: `أرقام الشهر ما اتقرتش${reason}` }],
    };
  }

  const rows = courseRows(now, prev, o.courseRows);
  const found = findings({ day, now, prev, today, plan, options: o });
  const checks = marketingChecks({ now, prev, today, periods });
  const blocks = [];
  const warnings = [];
  if (!prev) warnings.push(`أرقام ${theirs} ما اتقرتش${errors.prev ? `: ${errors.prev}` : ''}، فالمقارنة مش موجودة.`);
  if (!plan) warnings.push(`خطة الميديا للشهر ما اتقرتش${errors.plan ? `: ${errors.plan}` : ''}، فمفيش مقارنة بالخطة.`);
  if (!today) warnings.push(`أرقام يوم ${dayLabel(day)} لوحده ما اتقرتش، فقاعدة «التكلفة قافزة» ما اتحسبتش.`);

  const spendDelta = prev ? delta(now.spend, prev.spend) : null;
  const leadsDelta = prev ? delta(now.leads, prev.leads) : null;
  const platformDelta = prev ? delta(now.platformLeads, prev.platformLeads) : null;
  const moneyDelta = prev ? delta(now.revenue, prev.revenue) : null;
  const lostOfClosed = now.closed ? (now.lost / now.closed) * 100 : null;
  let paceLine = null;
  if (plan?.budget) {
    const spent = (now.spend / plan.budget) * 100;
    const elapsed = (d / daysInMonth(day)) * 100;
    const daysLeft = daysInMonth(day) - d;
    const perDay = daysLeft > 0 && plan.budget > now.spend ? `، وباقي ${amount(plan.budget - now.spend)} على ${count(daysLeft)} يوم = ${amount((plan.budget - now.spend) / daysLeft)} كل يوم` : '';
    paceLine = `صرفنا ${percent(spent, 0)} من خطة الشهر (${amount(plan.budget)}) والشهر عدّى ${percent(elapsed, 0)}${perDay}`;
  }
  const cards = topFindings(found, 3);

  for (const warning of warnings) blocks.push({ type: 'note', tone: 'warning', text: warning });
  blocks.push({
    type: 'stats',
    title: prev ? `${mine} مقابل ${theirs}` : mine,
    items: [
      { label: 'الصرف الإعلاني', value: usd(now.spend), change: spendDelta },
      { label: 'ليدز CRM', value: count(now.leads), change: leadsDelta },
      { label: 'ليدز المنصات', value: count(Math.round(now.platformLeads ?? 0)), change: platformDelta },
      { label: 'تكلفة ليد المنصة', value: usd(now.platformCpl), change: prev ? delta(now.platformCpl, prev.platformCpl) : null },
      { label: 'معدل التحويل', value: percent(now.conversion, 2), change: prev ? delta(now.conversion, prev.conversion) : null },
      { label: 'المحصّل', value: usd(now.revenue), change: moneyDelta },
      { label: 'التحصيل ÷ الصرف', value: `${amount(now.roas)}×`, change: prev ? delta(now.roas, prev.roas) : null },
      { label: 'Lost من اللي اتقفل', value: percent(lostOfClosed, 0) },
    ].map((item) => (item.change === null || item.change === undefined ? { label: item.label, value: item.value } : item)),
  });
  if (paceLine) blocks.push({ type: 'note', tone: 'info', text: `${paceLine}.` });
  blocks.push({
    type: 'table',
    title: `الكورسات · ${mine}`,
    columns: ['الكورس', 'ليدز', 'مكسوبة', 'تحويل', `تحويل ${lastMonth}`],
    rows: rows.map((row) => [row.rest ? 'باقي الكورسات' : row.name, count(row.leads), count(row.won), percent(row.conversion), row.prev ? percent(row.prev.conversion) : '—']),
  });
  if (cards.length) {
    blocks.push({ type: 'table', title: 'محتاج تدخل', columns: ['الكورس', 'المشكلة', 'الأرقام', 'مقارنة', 'الخطوة'], rows: cards.map((item) => [item.course ?? item.tag ?? '—', item.title, item.lines[0], item.lines.slice(1).join(' · '), item.action]) });
  } else {
    blocks.push({ type: 'note', tone: 'good', text: 'ولا كورس عدّى قواعد التدخل لحد النهارده.' });
  }
  blocks.push({
    type: 'note',
    tone: 'info',
    text: `قواعد التدخل (الأهداف من خطة الميديا، والفعلي من ليدز CRM لحد يوم ${d}): تكلفة ليد الكورس يوم ${d} ≥ ${o.spikeMultiple} ضعف خطته · تكلفة ليد الشهر ≥ ${o.costlyMultiple} ضعف الخطة · الليدز أقل من ${o.behindShare}% من خطة الأيام اللي عدّت · تحويل أقل من ${o.lowConversionShare}% من نفس الفترة اللي فاتت (${o.lowConversionLeads}+ ليد) · الصرف بعيد عن الشهر بأكتر من ${o.paceGap} نقط.`,
  });
  blocks.push({ type: 'note', tone: 'info', text: 'الأساس: الصرف من المنصات بتاريخ الإعلان. الليدز = ليدز CRM اللي اتعملت في الفترة (منها الـ Lost). المحصّل = USD Paid بتاريخ الدفع. كل المبالغ بالدولار.' });

  const summary = [
    `صرفنا ${usd(now.spend)}${spendDelta === null ? '' : ` (${signed(spendDelta)} عن نفس الفترة)`}، وجالنا ${count(now.leads)} ليد بتحويل ${percent(now.conversion, 2)}، والمحصّل ${usd(now.revenue)}${moneyDelta === null ? '' : ` (${signed(moneyDelta)})`}.`,
  ];
  if (found[0]) summary.push(`قراءتي: ${found[0].course ? `${courseName(found[0].course)} — ` : ''}${found[0].title}: ${found[0].lines[0]}.`);
  const text = [
    `تقرير التسويق — ${mine}${prev ? ` مقابل ${theirs}` : ''}: صرف ${usd(now.spend)}${spendDelta === null ? '' : ` (${signed(spendDelta)})`}، ${count(now.leads)} ليد${leadsDelta === null ? '' : ` (${signed(leadsDelta)})`}، تحويل ${percent(now.conversion, 2)}${prev ? ` مقابل ${percent(prev.conversion, 2)}` : ''}، محصّل ${usd(now.revenue)}${moneyDelta === null ? '' : ` (${signed(moneyDelta)})`}.`,
    ...(cards.length ? [`محتاج تدخل: ${cards.map((item) => `${item.course ? `${item.course} ` : ''}${item.title}`).join('، ')}.`] : []),
  ].join('\n');

  return {
    text,
    pages: [{ title: `تقرير التسويق — ${mine}`, subtitle: `${monthLabel(day)} · حتى ${dayLabel(day)} · مقارنة بنفس الأيام من ${lastMonth} · بالدولار${cut ? ` · الأرقام مقطوعة ${cut}` : ''}`, summary, blocks: blocks.slice(0, 12) }],
    checks,
  };
}

/* ── fetching ─────────────────────────────────────────────────────── */

/** insights_get answer → the endpoint's own JSON (`data`), or a thrown error. */
function endpointData(answer, endpoint) {
  if (answer && typeof answer === 'object' && answer.httpStatus && Number(answer.httpStatus) >= 400) {
    throw new Error(`${endpoint} answered HTTP ${answer.httpStatus}`);
  }
  const value = answer && typeof answer === 'object' && 'data' in answer ? answer.data : answer;
  if (!value || typeof value !== 'object') throw new Error(`${endpoint}: unexpected answer`);
  return value;
}

const reason = (error) => String(error?.message || error || 'error').slice(0, 120);

export default {
  id: 'marketing',
  label: 'تقرير التسويق اليومي',
  describe:
    'daily marketing report (month so far vs the same days last month): ad spend against the media plan, CRM and platform leads and cost per lead, conversion and loss, leads and conversion per course, money collected, the courses that need intervention by the plan\'s rules, what to do, and what to keep in mind before comparing',
  async build({ call, now = new Date(), day = null, settings = {} }) {
    const reportDay = day ?? addDays(cairoDay(now), -1);
    const periods = marketingPeriods(reportDay);
    const read = (endpoint, params) => call('insights_get', { endpoint, params, limit: 1000 }).then((answer) => endpointData(answer, endpoint));
    const [mtd, prev, today, plan] = await Promise.allSettled([
      read('/api/overview', periods.mtd),
      read('/api/overview', periods.prev),
      read('/api/overview', periods.day),
      read('/api/media-plan', { month: reportDay.slice(0, 7) }),
    ]);
    const value = (result, key) => (result.status === 'fulfilled' && (key ? result.value?.[key] : true) ? result.value : null);
    const why = (result, key) => (result.status === 'rejected' ? reason(result.reason) : value(result, key) ? null : `no ${key}`);
    return compose(
      {
        day: reportDay,
        cutAt: now,
        periods,
        mtd: value(mtd, 'totals'),
        prev: value(prev, 'totals'),
        today: value(today, 'totals'),
        plan: value(plan, 'plan'),
        errors: { mtd: why(mtd, 'totals'), prev: why(prev, 'totals'), today: why(today, 'totals'), plan: why(plan, 'plan') },
      },
      settings?.marketing ?? {},
    );
  },
};
