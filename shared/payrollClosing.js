/**
 * Monthly payroll closing — the money rules, shared by the server and the
 * statement screen. HR's rules (2026-12-08):
 *  - 20→19 cycle on a 30-day basis; an hour is the base ÷ 30 ÷ 8.
 *  - Absence: a day each. Lateness: the quarter/half-day bands.
 *  - A forgotten punch costs half a day; the first one in the cycle is free.
 *  - Medical (367) and social (297) insurance are per-employee deductions.
 *  - New starters (hired inside the cycle) carry no punch or hours deduction.
 *
 * Checked against HR's own December 2026 workbook ("2612 Payroll"), which
 * settled the rest (2026-12-29):
 *  - Hours are settled over the whole cycle: missing minutes are taken off the
 *    extra ones first. Only the balance is deducted (by the minute at the hour
 *    rate) or offered as overtime.
 *  - Overtime hours are for the people HR marked as entitled to them: 1.5
 *    hours per hour, once approved, never above the cap.
 *  - A worked rest day is paid as one day at the plain daily rate, once
 *    approved, up to 4 days a cycle, outside the overtime cap.
 *  - Days before hiring and from the leaving date come off the 30 paid days.
 *  - Leavers, like new starters, carry no punch, hours or lateness deduction.
 *  - Advances (السلف) have their own line.
 */
export const PAYROLL_POLICY_VERSION = "hr-rules-2026-12-v2";
export const PAYROLL_DEFAULTS = Object.freeze({
  medicalAmount: 367,
  socialAmount: 297,
  overtimeCap: 1000,
  overtimeMultiplier: 1.5,
});
export const MINUTES_PER_DAY = 8 * 60;
/** Most rest days a cycle pays as extra work. */
export const REST_WORK_MAX_DAYS = 4;
export const MISSING_PUNCH_FREE = 1;
export const MISSING_PUNCH_DAYS = 0.5;

export const cents = (value) =>
  Math.round((Number(value) + Number.EPSILON) * 100);
const num = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

export function payrollCycle(period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(period)))
    throw new Error("payroll_period_invalid");
  const [year, month] = period.split("-").map(Number);
  const previous = new Date(Date.UTC(year, month - 2, 1))
    .toISOString()
    .slice(0, 7);
  return { from: previous + "-20", to: period + "-19", divisor: 30 };
}

/** Day states that a deduction or overtime can come from. */
const WORKED = new Set(["compliant", "late", "early", "short_hours"]);

/** Out-of-scope days nobody is paid for (an exempt person's days are paid). */
const OUT_OF_SERVICE = new Set(["before_hire", "departed"]);

/**
 * One day's contribution after HR's day edit. `adjustment.waive` removes the
 * day's deductions (not its overtime).
 */
export function dayContribution(day, adjustment = null) {
  const waived = Boolean(adjustment?.waive);
  const exempt = Boolean(day.newHire || day.leaver);
  const status = day.status;
  const late = num(day.lateMinutes);
  const short = num(day.shortMinutes);
  const extra = num(day.extraMinutes);
  const result = {
    absenceDays: 0,
    latePenaltyDays: 0,
    missingPunches: 0,
    shortMinutes: 0,
    extraMinutes: 0,
    restWorkDays: 0,
    unpaidDays: 0,
  };
  if (status === "out_of_scope" && OUT_OF_SERVICE.has(day.reason))
    result.unpaidDays = 1;
  if (status === "rest_day_work") {
    result.restWorkDays = 1;
    return result;
  }
  if (WORKED.has(status) && !exempt) result.extraMinutes = extra;
  if (waived) return result;
  if (status === "absent") result.absenceDays = 1;
  if (status === "late") result.latePenaltyDays = num(day.deductionDays);
  if (exempt) return result;
  if (status === "missing_punch") result.missingPunches = 1;
  // A late day's missing minutes are already priced by the late band.
  if (status === "short_hours") result.shortMinutes = short;
  if (status === "late") result.shortMinutes = Math.max(0, short - late);
  return result;
}

/** Attendance figures for a row from its saved days and HR's day edits. */
export function attendanceTotals(days = [], adjustments = {}) {
  const sum = {
    absenceDays: 0,
    latePenaltyDays: 0,
    missingPunches: 0,
    shortMinutes: 0,
    extraMinutes: 0,
    restWorkDays: 0,
    unpaidDays: 0,
  };
  for (const day of days) {
    const c = dayContribution(day, adjustments?.[day.date]);
    for (const key of Object.keys(sum)) sum[key] += c[key];
  }
  return {
    absenceDays: sum.absenceDays,
    latePenaltyDays: sum.latePenaltyDays,
    missingPunches: sum.missingPunches,
    missingPunchDays:
      Math.max(0, sum.missingPunches - MISSING_PUNCH_FREE) * MISSING_PUNCH_DAYS,
    // The cycle's balance; what it was made of is kept for the statement.
    shortMinutes: Math.max(0, Math.round(sum.shortMinutes - sum.extraMinutes)),
    overtimeSuggestedMinutes: Math.max(
      0,
      Math.round(sum.extraMinutes - sum.shortMinutes),
    ),
    cycleShortMinutes: Math.round(sum.shortMinutes),
    cycleExtraMinutes: Math.round(sum.extraMinutes),
    restDaysWorked: sum.restWorkDays,
    restWorkSuggestedDays: Math.min(REST_WORK_MAX_DAYS, sum.restWorkDays),
    payableDays: Math.max(0, 30 - sum.unpaidDays),
  };
}

/** Fields that come from attendance and that HR may set by hand instead. */
export const ATTENDANCE_FIELDS = [
  "payableDays",
  "absenceDays",
  "latePenaltyDays",
  "missingPunchDays",
  "shortMinutes",
];
/** Every number HR may edit on a row. */
export const ROW_NUMBERS = [
  "baseSalary",
  ...ATTENDANCE_FIELDS,
  "overtimeMinutes",
  "restWorkDays",
  "medicalInsurance",
  "socialInsurance",
  "addition",
  "administrativeDeduction",
  "advance",
];

export function closingAmounts(row) {
  const base = row.baseSalary === null ? null : cents(row.baseSalary);
  const byDays = (days) =>
    base === null ? null : Math.round((base * num(days)) / 30);
  const byMinutes = (minutes, factor = 1) =>
    base === null
      ? null
      : Math.round((base * num(minutes) * factor) / (30 * MINUTES_PER_DAY));
  const paidDays = row.payableDays ?? 30;
  const gross = byDays(paidDays);
  const absence = byDays(row.absenceDays);
  const lateness = byDays(row.latePenaltyDays);
  const missingPunch = byDays(row.missingPunchDays);
  const shortHours = byMinutes(row.shortMinutes);
  const cap = cents(row.overtimeCap ?? PAYROLL_DEFAULTS.overtimeCap);
  const overtimeRaw = row.overtimeApproved
    ? byMinutes(
        row.overtimeMinutes,
        row.overtimeMultiplier ?? PAYROLL_DEFAULTS.overtimeMultiplier,
      )
    : 0;
  const overtime = overtimeRaw === null ? null : Math.min(cap, overtimeRaw);
  const restWork = row.overtimeApproved ? byDays(row.restWorkDays) : 0;
  const advance = cents(num(row.advance));
  const medical = cents(num(row.medicalInsurance));
  const social = cents(num(row.socialInsurance));
  const addition = cents(row.addition ?? 0),
    administrative = cents(row.administrativeDeduction ?? 0);
  const net =
    gross === null
      ? null
      : gross -
        absence -
        lateness -
        missingPunch -
        shortHours +
        overtime +
        restWork +
        addition -
        administrative -
        advance -
        medical -
        social;
  const out = (v) => (v === null ? null : v / 100);
  return {
    base: out(base),
    gross: out(gross),
    absence: out(absence),
    lateness: out(lateness),
    missingPunch: out(missingPunch),
    shortHours: out(shortHours),
    overtime: out(overtime),
    overtimeCapped: overtimeRaw !== null && overtimeRaw > cap,
    restWork: out(restWork),
    medical: medical / 100,
    social: social / 100,
    addition: addition / 100,
    administrative: administrative / 100,
    advance: advance / 100,
    net: out(net),
  };
}

export function rowProblems(row) {
  if (row.excluded) return row.reason?.trim() ? [] : ["exclusion_reason"];
  const p = [];
  if (
    typeof row.baseSalary !== "number" ||
    !Number.isFinite(row.baseSalary) ||
    row.baseSalary < 0
  )
    p.push("salary_missing");
  for (const key of ROW_NUMBERS.filter((k) => k !== "baseSalary")) {
    // Statements saved before these fields existed read them as zero.
    const value = row[key] ?? (key === "payableDays" ? 30 : 0);
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      p.push("invalid_numbers");
  }
  if (
    row.payableDays > 30 ||
    num(row.absenceDays) + num(row.latePenaltyDays) + num(row.missingPunchDays) >
      row.payableDays
  )
    p.push("days_exceed_payable");
  if (
    (row.issues.length ||
      row.manual ||
      row.addition ||
      row.administrativeDeduction ||
      row.payableDays !== 30 ||
      row.baseSalary === 0) &&
    !row.reason?.trim()
  )
    p.push("review_reason");
  if (!row.reviewed) p.push("not_reviewed");
  if (closingAmounts(row).net < 0) p.push("negative_net");
  return [...new Set(p)];
}

const TOTAL_KEYS = [
  "gross",
  "absence",
  "lateness",
  "missingPunch",
  "shortHours",
  "overtime",
  "restWork",
  "medical",
  "social",
  "addition",
  "administrative",
  "advance",
  "net",
];

export function summariseClosing(run) {
  const rows = run.rows.map((row) => ({
    ...row,
    amounts:
      run.status === "approved" && row.lockedAmounts
        ? row.lockedAmounts
        : closingAmounts(row),
    problems: rowProblems(row),
    overtimePending: Boolean(
      !row.excluded &&
        (num(row.overtimeSuggestedMinutes) > 0 ||
          num(row.restWorkSuggestedDays) > 0) &&
        row.overtimeApproved === undefined,
    ),
  }));
  const included = rows.filter((r) => !r.excluded);
  const totals = Object.fromEntries(TOTAL_KEYS.map((k) => [k, 0]));
  for (const r of included)
    for (const k of TOTAL_KEYS) totals[k] += cents(r.amounts[k] ?? 0);
  for (const k of TOTAL_KEYS) totals[k] /= 100;
  return {
    ...run,
    rows,
    totals:
      run.status === "approved" && run.lockedTotals ? run.lockedTotals : totals,
    employees: included.length,
    excluded: rows.length - included.length,
    unresolved: rows.filter((r) => r.problems.length).length,
    overtimePending: rows.filter((r) => r.overtimePending).length,
  };
}
