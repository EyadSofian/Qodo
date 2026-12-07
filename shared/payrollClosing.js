export const PAYROLL_POLICY_VERSION = "base-attendance-2026-11-v2";
export const cents = (value) =>
  Math.round((Number(value) + Number.EPSILON) * 100);
export function payrollCycle(period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(period)))
    throw new Error("payroll_period_invalid");
  const [year, month] = period.split("-").map(Number);
  const previous = new Date(Date.UTC(year, month - 2, 1))
    .toISOString()
    .slice(0, 7);
  return { from: previous + "-20", to: period + "-19", divisor: 30 };
}
export function closingAmounts(row) {
  const base = row.baseSalary === null ? null : cents(row.baseSalary);
  const paidDays = row.payableDays ?? 30;
  const gross = base === null ? null : Math.round((base * paidDays) / 30);
  const absence =
    base === null ? null : Math.round((base * row.absenceDays) / 30);
  const lateness =
    base === null ? null : Math.round((base * row.latePenaltyDays) / 30);
  const addition = cents(row.addition ?? 0),
    administrative = cents(row.administrativeDeduction ?? 0);
  const net =
    gross === null
      ? null
      : gross - absence - lateness + addition - administrative;
  return {
    base: base === null ? null : base / 100,
    gross: gross === null ? null : gross / 100,
    absence: absence === null ? null : absence / 100,
    lateness: lateness === null ? null : lateness / 100,
    addition: addition / 100,
    administrative: administrative / 100,
    net: net === null ? null : net / 100,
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
  for (const key of [
    "absenceDays",
    "latePenaltyDays",
    "payableDays",
    "addition",
    "administrativeDeduction",
  ])
    if (
      typeof row[key] !== "number" ||
      !Number.isFinite(row[key]) ||
      row[key] < 0
    )
      p.push("invalid_numbers");
  if (
    row.payableDays > 30 ||
    row.absenceDays + row.latePenaltyDays > row.payableDays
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
export function summariseClosing(run) {
  const rows = run.rows.map((row) => ({
    ...row,
    amounts:
      run.status === "approved" && row.lockedAmounts
        ? row.lockedAmounts
        : closingAmounts(row),
    problems: rowProblems(row),
  }));
  const included = rows.filter((r) => !r.excluded);
  const totals = {
    gross: 0,
    absence: 0,
    lateness: 0,
    addition: 0,
    administrative: 0,
    net: 0,
  };
  for (const r of included)
    for (const k of Object.keys(totals)) totals[k] += cents(r.amounts[k] ?? 0);
  for (const k of Object.keys(totals)) totals[k] /= 100;
  return {
    ...run,
    rows,
    totals:
      run.status === "approved" && run.lockedTotals ? run.lockedTotals : totals,
    employees: included.length,
    excluded: rows.length - included.length,
    unresolved: rows.filter((r) => r.problems.length).length,
  };
}
