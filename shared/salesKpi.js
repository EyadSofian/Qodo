/**
 * Sales KPI — how the sales department closes its monthly KPI.
 *
 * Source: the sales manager's voice notes forwarded on 2026-12-08. These rules
 * are management's, not Insights Hub's own employee score (which weighs call
 * quality, chat and conversion differently and must never be mixed in here).
 *
 *   salesperson   50% calls — 2 hours of talk time a day, averaged over the
 *                 days they were at work (fingerprint), proportional, capped;
 *                 50% target — personal achievement %, proportional, capped.
 *                 Exception: 80% of target or more → 100% of the KPI.
 *   team leader   the achievement % of their team. Same 80% exception.
 *   supervisor    the achievement % of their unit (the teams under them). Same
 *                 80% exception.
 *   admin         the achievement % of the whole sales department, with no
 *                 exception.
 *
 * Achievement is paid collections ÷ the published quota — the basis Insights
 * Hub already reports and that every team total is built on. Every figure here
 * comes in already computed by the Hub; this module only turns it into a KPI.
 *
 * Pure: no I/O, so the rules can be tested exactly against the spoken policy.
 */

export const SALES_KPI_RULES = Object.freeze({
  /** Talk time a salesperson is asked to reach on each working day. */
  dailyCallHours: 2,
  callsWeight: 50,
  targetWeight: 50,
  /** At or above this achievement %, salespeople, leaders and supervisors get 100%. */
  fullScoreAt: 80,
});

export const SALES_KPI_ROLES = ['rep', 'leader', 'supervisor', 'admin', 'none'];

/**
 * Who leads what, by fingerprint/HR employee code, as of the December 2026 plan
 * (Insights Hub `TARGET_UNIT_LAYOUT`, job titles from the attendance roster).
 * HR can override any of this from the screen; the stored roles win.
 */
export const DEFAULT_SALES_ROLES = Object.freeze({
  '64': { role: 'supervisor', unit: 'bahaa' }, // Bahaa Ramadan — Sales Supervisor
  '350': { role: 'supervisor', unit: 'asmaa' }, // Asmaa Fathy — Sales Supervisor
  '595': { role: 'leader', team: 'ahmed-saeed' }, // Ahmed Saeed — Sales Team Leader
  '418': { role: 'leader', team: 'nader-aziz' }, // Nader Aziz — team leader in the plan
});

/** A job title that makes someone a sales admin unless HR says otherwise. */
export const SALES_ADMIN_TITLE = /\bsales\s*admin\b/i;

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const round2 = (value) => (value === null ? null : Math.round((value + Number.EPSILON) * 100) / 100);
const clamp01 = (value) => Math.min(1, Math.max(0, value));

/** `YYYY-MM` → the first day and the last day to read (today, for the running month). */
export function salesKpiRange(month, today) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month))) return null;
  const [year, monthIndex] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
  const from = `${month}-01`;
  const end = `${month}-${String(last).padStart(2, '0')}`;
  if (today && today < from) return null;
  const to = today && today < end ? today : end;
  return { from, to, complete: to === end };
}

/**
 * The calls half: average talk hours per day at work against the daily ask.
 * `null` when it cannot be measured — never zero, so a missing PBX extension
 * or a month with no fingerprint days reads as unknown, not as failure.
 */
export function callsPart({ talkSeconds, presentDays }, rules = SALES_KPI_RULES) {
  const talk = finite(talkSeconds);
  const days = finite(presentDays);
  if (talk === null) return { points: null, averageDailyHours: null, reason: 'no_calls_data' };
  if (!days || days <= 0) return { points: null, averageDailyHours: null, reason: 'no_attendance' };
  const averageDailyHours = talk / 3600 / days;
  return {
    points: round2(clamp01(averageDailyHours / rules.dailyCallHours) * rules.callsWeight),
    averageDailyHours: round2(averageDailyHours),
    reason: null,
  };
}

/** The target half: achievement % against 100%, proportional and capped. */
export function targetPart({ target, achievement }, rules = SALES_KPI_RULES) {
  const quota = finite(target);
  const ratio = finite(achievement);
  if (quota === null || quota <= 0 || ratio === null) return { points: null, reason: 'no_target' };
  return { points: round2(clamp01(ratio / 100) * rules.targetWeight), reason: null };
}

/** A salesperson's KPI from their own calls, fingerprint days and quota. */
export function repKpi(input, rules = SALES_KPI_RULES) {
  const calls = callsPart(input, rules);
  const target = targetPart(input, rules);
  const achievement = target.points === null ? null : finite(input.achievement);
  const exception = achievement !== null && achievement >= rules.fullScoreAt;
  const missing = [calls.reason, target.reason].filter(Boolean);
  let percent = null;
  if (exception) percent = 100;
  else if (calls.points !== null && target.points !== null) percent = round2(calls.points + target.points);
  return {
    percent,
    exception,
    callsPoints: calls.points,
    targetPoints: target.points,
    averageDailyHours: calls.averageDailyHours,
    // The exception settles the month, so a gap on the other half no longer matters.
    missing: exception ? [] : missing,
  };
}

/** Leaders and supervisors: their team's or unit's achievement, with the 80% exception. */
export function groupKpi(achievement, rules = SALES_KPI_RULES) {
  const value = finite(achievement);
  if (value === null) return { percent: null, exception: false, missing: ['no_target'] };
  const exception = value >= rules.fullScoreAt;
  return { percent: exception ? 100 : round2(Math.min(100, Math.max(0, value))), exception, missing: [] };
}

/** Admins: the department's achievement, as it is — no exception. */
export function adminKpi(achievement) {
  const value = finite(achievement);
  if (value === null) return { percent: null, exception: false, missing: ['no_target'] };
  return { percent: round2(Math.min(100, Math.max(0, value))), exception: false, missing: [] };
}

/** The stored roles over the defaults, plus admins found by job title. */
export function effectiveRoles(stored = {}, people = []) {
  const roles = new Map(Object.entries(DEFAULT_SALES_ROLES).map(([code, value]) => [code, { ...value, source: 'default' }]));
  for (const person of people) {
    if (!roles.has(person.code) && SALES_ADMIN_TITLE.test(person.title ?? '')) {
      roles.set(person.code, { role: 'admin', source: 'title' });
    }
  }
  for (const [code, value] of Object.entries(stored ?? {})) {
    if (value && SALES_KPI_ROLES.includes(value.role)) roles.set(code, { ...value, source: 'settings' });
  }
  return roles;
}

const percentOf = (value) => (finite(value) === null ? null : round2(value));

/**
 * The month's board. Inputs are already joined to employee codes:
 *
 *   units        Insights Hub `targetUnits` (units → leaders → members, totals)
 *   members      one row per person on the month's quota roster:
 *                { code, employeeId, name, target, paidRevenue, achievement,
 *                  unit, team, talkSeconds }
 *   people       attendance roster: { code, name, title, presentDays }
 *   roles        effectiveRoles(...)
 */
export function buildSalesKpiBoard({ units, members, people, roles }, rules = SALES_KPI_RULES) {
  const byCode = new Map(people.map((person) => [person.code, person]));
  const unitByKey = new Map((units?.units ?? []).map((unit) => [unit.key, unit]));
  const teamByKey = new Map((units?.units ?? []).flatMap((unit) => unit.leaders.map((team) => [team.key, { ...team, unit: unit.key }])));
  const rows = [];
  const placed = new Set();

  for (const member of members) {
    const assigned = member.code ? roles.get(member.code) : null;
    if (assigned && assigned.role !== 'rep') continue;
    const person = member.code ? byCode.get(member.code) : null;
    const presentDays = person ? person.presentDays : null;
    const kpi = repKpi({ talkSeconds: member.talkSeconds, presentDays, target: member.target, achievement: member.achievement }, rules);
    if (!member.code) kpi.missing = [...new Set([...kpi.missing, 'no_employee_code'])];
    rows.push({
      role: 'rep',
      code: member.code ?? null,
      employeeId: member.employeeId,
      name: member.name || person?.name || member.employeeId,
      title: person?.title ?? '',
      unit: member.unit ?? null,
      team: member.team ?? null,
      target: finite(member.target),
      paidRevenue: finite(member.paidRevenue) ?? 0,
      achievement: percentOf(member.achievement),
      talkSeconds: finite(member.talkSeconds),
      presentDays,
      ...kpi,
    });
    if (member.code) placed.add(member.code);
  }

  for (const [code, assigned] of roles) {
    if (placed.has(code) || assigned.role === 'rep' || assigned.role === 'none') continue;
    const person = byCode.get(code);
    let group = null;
    let kpi;
    if (assigned.role === 'leader') {
      group = teamByKey.get(assigned.team) ?? null;
      kpi = group ? groupKpi(group.achievement, rules) : { percent: null, exception: false, missing: ['no_team'] };
    } else if (assigned.role === 'supervisor') {
      group = unitByKey.get(assigned.unit) ?? null;
      kpi = group ? groupKpi(group.achievement, rules) : { percent: null, exception: false, missing: ['no_unit'] };
    } else if (assigned.role === 'admin') {
      group = units ? { key: 'department', target: units.target, paidRevenue: units.paidRevenue, achievement: units.achievement } : null;
      kpi = adminKpi(units?.achievement);
    } else continue;
    rows.push({
      role: assigned.role,
      roleSource: assigned.source,
      code,
      employeeId: code,
      name: person?.name || assigned.name || code,
      title: person?.title ?? '',
      unit: assigned.role === 'supervisor' ? assigned.unit : assigned.role === 'leader' ? group?.unit ?? null : null,
      team: assigned.role === 'leader' ? assigned.team : null,
      target: finite(group?.target),
      paidRevenue: finite(group?.paidRevenue) ?? 0,
      achievement: percentOf(group?.achievement),
      talkSeconds: null,
      presentDays: person ? person.presentDays : null,
      callsPoints: null,
      targetPoints: null,
      averageDailyHours: null,
      ...kpi,
    });
  }

  const order = { supervisor: 0, leader: 1, rep: 2, admin: 3 };
  rows.sort((a, b) => order[a.role] - order[b.role] || (b.percent ?? -1) - (a.percent ?? -1) || String(a.name).localeCompare(String(b.name)));

  return {
    rules,
    department: {
      target: finite(units?.target),
      paidRevenue: finite(units?.paidRevenue) ?? 0,
      achievement: percentOf(units?.achievement),
    },
    units: (units?.units ?? []).map((unit) => ({
      key: unit.key,
      nameAr: unit.nameAr,
      nameEn: unit.nameEn,
      target: unit.target,
      paidRevenue: unit.paidRevenue,
      achievement: percentOf(unit.achievement),
      teams: unit.leaders.map((team) => ({ key: team.key, nameAr: team.nameAr, nameEn: team.nameEn, target: team.target, paidRevenue: team.paidRevenue, achievement: percentOf(team.achievement) })),
    })),
    rows,
    summary: summarize(rows),
  };
}

/** Headline counts for a set of board rows. */
export function summarize(rows) {
  const scored = rows.filter((row) => row.percent !== null);
  return {
    people: rows.length,
    scored: scored.length,
    average: scored.length ? round2(scored.reduce((sum, row) => sum + row.percent, 0) / scored.length) : null,
    fullByException: rows.filter((row) => row.exception).length,
    needsData: rows.filter((row) => row.percent === null).length,
  };
}
