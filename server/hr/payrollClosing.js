import { find, findOne, createIfAbsent, getStore } from "../store.js";
import { organizationState } from "../hrModule.js";
import { can, PERMISSIONS } from "../../shared/permissions.js";
import {
  organizationOf,
  DEFAULT_ORGANIZATION_ID,
} from "../../shared/organization.js";
import {
  payrollCycle,
  summariseClosing,
  closingAmounts,
  attendanceTotals,
  ATTENDANCE_FIELDS,
  ROW_NUMBERS,
  PAYROLL_POLICY_VERSION,
} from "../../shared/payrollClosing.js";
import { HRError, forbidden, notFound } from "./errors.js";
import { employeeAttendance } from "./attendance.js";
import { odooTimeOff } from "./odooTimeOff.js";
import { odooEmployeeIndex } from "./odooPeople.js";
import { odooResolver } from "./odooHR.js";
import { existingFields, searchRead } from "../odoo.js";
import {
  evaluateAttendance,
  policyFor,
  judgeWorkedDay,
  punchMinute,
} from "./payrollAttendancePolicy.js";
import {
  settingsDocument,
  effectivePayrollSettings,
  rowSettings,
} from "./payrollSettings.js";
import { localDay, addCalendarDays } from "../../shared/recruitment/sla.js";
import { logActivity } from "../auth.js";
const COLLECTION = "payrollClosings";
function rights(user, write = false) {
  if (
    !can(user, PERMISSIONS.HR_PAYROLL) ||
    (write && !can(user, PERMISSIONS.HR_MANAGE))
  )
    throw forbidden(write ? PERMISSIONS.HR_MANAGE : PERMISSIONS.HR_PAYROLL);
}
const idFor = (org, period) => "payroll-basic:" + org + ":" + period;
export async function listPayrollClosings(user) {
  rights(user);
  return {
    runs: (
      await find(COLLECTION, (r) => r.organizationId === organizationOf(user))
    )
      .sort((a, b) => b.period.localeCompare(a.period))
      .map((r) => {
        const s = summariseClosing(r);
        return {
          id: s.id,
          period: s.period,
          status: s.status,
          range: s.range,
          employees: s.employees,
          unresolved: s.unresolved,
          overtimePending: s.overtimePending,
          totals: s.totals,
          updatedAt: s.updatedAt,
          source: s.source,
          approvedAt: s.approvedAt,
          policyVersion: s.policyVersion,
        };
      }),
    canManage: can(user, PERMISSIONS.HR_MANAGE),
    policyVersion: PAYROLL_POLICY_VERSION,
  };
}
async function rawClosing(user, id) {
  const r = await findOne(
    COLLECTION,
    (r) => r.id === id && r.organizationId === organizationOf(user),
  );
  if (!r) throw notFound();
  return r;
}
export async function payrollClosing(user, id) {
  rights(user);
  return summariseClosing(await rawClosing(user, id));
}
async function historicalTimeOff(range) {
  const existing = await odooTimeOff({ refresh: true, timeoutMs: 12000 });
  if (!existing || existing.refreshError || Date.now() - existing.at > 300000)
    return null;
  const fields = await existingFields("hr.leave", [
    "employee_id",
    "holiday_status_id",
    "request_date_from",
    "request_date_to",
    "number_of_days",
    "number_of_hours",
    "date_from",
    "date_to",
    "request_unit_hours",
    "request_unit_half",
    "state",
  ]);
  const raw = await searchRead(
    "hr.leave",
    [
      ["request_date_to", ">=", range.from],
      ["request_date_from", "<=", range.to],
    ],
    fields,
    { limit: 10001, order: "id asc" },
  );
  if (raw.length >= 10001) return null;
  const types = new Map(existing.types.map((t) => [t.id, t]));
  return {
    ...existing,
    from: range.from,
    to: range.to,
    // The shared cache stops at 5,000 requests for the whole year; this read is
    // the cycle alone and complete, so the cache's limit must not carry over
    // (it sent every late, absent or one-punch day to review).
    attendanceTruncated: false,
    refreshError: false,
    attendanceLeaves: raw.map((r) => ({
      odooEmployeeId: r.employee_id?.[0],
      type: types.get(r.holiday_status_id?.[0]) ?? {
        name: r.holiday_status_id?.[1] ?? "",
        away: false,
      },
      from: r.request_date_from,
      to: r.request_date_to,
      days: Number(r.number_of_days) || 0,
      hours: Boolean(r.request_unit_hours),
      half: Boolean(r.request_unit_half),
      state: r.state,
      durationHours: Number(r.number_of_hours) || null,
      startsAt: r.date_from && r.date_from.replace(" ", "T") + "Z",
      endsAt: r.date_to && r.date_to.replace(" ", "T") + "Z",
    })),
  };
}

/** Day states that still need a person before the statement can close. */
const OPEN_DAY_STATES = new Set(["review", "pending"]);

/** The day as a closing keeps it: the judgment and what an edit needs. */
function savedDay(d) {
  const p = d.policy;
  return {
    date: d.date,
    status: p.state,
    reason: p.reason,
    lateMinutes: p.lateMinutes,
    deductionDays: p.deductionDays,
    shortMinutes: p.shortMinutes,
    extraMinutes: p.extraMinutes,
    workedMinutes: p.workedMinutes,
    newHire: Boolean(p.newHire),
    leaver: Boolean(p.leaver),
    basis: p.basis ?? null,
    first: d.first ?? null,
    last: d.last ?? null,
  };
}

async function attendanceEvidence(
  user,
  profile,
  range,
  timeOff,
  index,
  { shift, attendanceExempt } = {},
) {
  try {
    const resolver = odooResolver([profile], index);
    const odoo = resolver.odooFor(profile.employeeCode);
    const data = await employeeAttendance(user, profile.employeeCode, {
      from: range.from,
      to: addCalendarDays(range.to, 1),
      refresh: true,
    });
    if (!data.found)
      return {
        days: [],
        issues: ["attendance_missing"],
      };
    const days = data.days.filter(
      (d) => d.date >= range.from && d.date <= range.to,
    );
    const policy = policyFor(
      profile.department,
      profile,
      {
        ...data.employee,
        // HR's own switch: permanent work from home, no fingerprint expected.
        excluded: attendanceExempt || data.employee?.excluded,
        shift_start: data.employee?.shift_start ?? data.shift?.start,
        shift_end: data.employee?.shift_end ?? data.shift?.end,
      },
      odoo ?? {},
      shift,
    );
    const boundary = data.days.find(
      (d) => d.date === addCalendarDays(range.to, 1),
    );
    const evaluated = evaluateAttendance({
      days,
      boundaryDay: boundary,
      boundaryMissing: !boundary,
      range: {
        ...range,
        today: localDay(),
        syncedThrough: String(data.range?.data_until ?? "").replace(" ", "T"),
      },
      policy,
      timeOff,
      odooId: odoo?.id,
    });
    const expected =
      Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86400000) +
      1;
    const issues = [];
    if (
      days.length !== expected ||
      new Set(days.map((d) => d.date)).size !== expected
    )
      issues.push("attendance_incomplete");
    if (!timeOff) issues.push("leave_unavailable");
    if (
      timeOff?.attendanceLeaves?.some(
        (l) =>
          l.odooEmployeeId === odoo?.id &&
          l.type.unpaid &&
          l.state === "validate",
      )
    )
      issues.push("unpaid_leave_review");
    if (
      days.some((d) =>
        timeOff?.attendanceLeaves?.some(
          (l) =>
            l.odooEmployeeId === odoo?.id &&
            ["confirm", "validate1"].includes(l.state) &&
            l.from <= d.date &&
            l.to >= d.date,
        ),
      )
    )
      issues.push("pending_leave");
    if (
      profile.hiringDate >= range.from ||
      (profile.resignationDate && profile.resignationDate <= range.to)
    )
      issues.push("employment_proration");
    return {
      policy,
      days: evaluated.days.map(savedDay),
      issues,
    };
  } catch {
    return {
      days: [],
      issues: ["attendance_unavailable"],
    };
  }
}

/**
 * Recompute what a row takes from its days, after HR's day edits, keeping
 * every figure HR set by hand (`overrides`).
 */
export function deriveRow(row) {
  const days = row.attendance?.days ?? [];
  const adjustments = row.dayAdjustments ?? {};
  const totals = attendanceTotals(days, adjustments);
  const overrides = row.overrides ?? {};
  const next = { ...row };
  for (const key of ATTENDANCE_FIELDS)
    if (!overrides[key]) next[key] = totals[key];
  for (const key of [
    "missingPunches",
    "cycleShortMinutes",
    "cycleExtraMinutes",
    "restDaysWorked",
    "restWorkSuggestedDays",
  ])
    next[key] = totals[key];
  // Extra hours always settle missing ones; only entitled people are paid them.
  next.overtimeSuggestedMinutes =
    row.overtimeEligible === false ? 0 : totals.overtimeSuggestedMinutes;
  if (!overrides.overtimeMinutes)
    next.overtimeMinutes = next.overtimeSuggestedMinutes;
  if (!overrides.restWorkDays) next.restWorkDays = totals.restWorkSuggestedDays;
  const open = days.some(
    (d) => OPEN_DAY_STATES.has(d.status) && !adjustments[d.date]?.waive,
  );
  next.issues = [
    ...(row.issues ?? []).filter((i) => i !== "attendance_review"),
    ...(open ? ["attendance_review"] : []),
  ];
  return next;
}

function buildRow(p, evidence, effective, range) {
  const outside =
    (p.hiringDate && p.hiringDate > range.to) ||
    (p.resignationDate && p.resignationDate <= range.from);
  const issues = [...evidence.issues];
  if (p.status !== "active" && !p.resignationDate)
    issues.push("employment_status");
  if (!p.sources.payroll) issues.push("salary_missing");
  return deriveRow({
    employeeCode: p.employeeCode,
    name: p.nameArabic || p.nameEnglish,
    department: p.department || p.payroll?.department || "",
    baseSalary:
      typeof p.payroll?.baseSalary === "number" ? p.payroll.baseSalary : null,
    payableDays: 30,
    absenceDays: 0,
    latePenaltyDays: 0,
    missingPunchDays: 0,
    shortMinutes: 0,
    overtimeMinutes: 0,
    ...rowSettings(effective),
    restWorkDays: 0,
    addition: 0,
    administrativeDeduction: 0,
    advance: 0,
    issues,
    attendance: evidence,
    dayAdjustments: {},
    overrides: {},
    excluded: Boolean(outside),
    reviewed: Boolean(outside),
    reason: outside
      ? "خارج فترة الخدمة وفق تاريخ التعيين أو المغادرة المسجل."
      : "",
    manual: false,
  });
}

/** Fields HR set by hand on a statement saved before `overrides` existed. */
function legacyOverrides(row, history = []) {
  if (row.overrides) return row.overrides;
  const out = {};
  for (const h of history)
    if (h.action === "row_updated" && h.employeeCode === row.employeeCode)
      for (const key of Object.keys(h.changes ?? {}))
        if (ROW_NUMBERS.includes(key)) out[key] = true;
  return out;
}

/** Re-judge one saved day against HR's punch times. */
function editedDay(day, adjustment, policy) {
  const original = day.original ?? day;
  if (!adjustment?.first || !adjustment?.last)
    return day.original ? { ...day.original } : day;
  const first = punchMinute(adjustment.first);
  const last = punchMinute(adjustment.last);
  const basis = original.basis ?? {
    required: policy?.requiredMinutes ?? 480,
    permission: 0,
    skipLateness: Boolean(
      original.newHire || original.leaver || policy?.exemptFromLateness,
    ),
    half: false,
    rest: ["off", "rest_day_work"].includes(original.status),
  };
  const judged = judgeWorkedDay(policy ?? {}, basis, first, last);
  return {
    ...original,
    status: judged.state,
    reason: judged.reason,
    lateMinutes: judged.lateMinutes,
    deductionDays: judged.deductionDays,
    shortMinutes: judged.shortMinutes,
    extraMinutes: judged.extraMinutes,
    workedMinutes: judged.workedMinutes,
    first: adjustment.first,
    last: adjustment.last,
    original,
  };
}

function withDayEdits(row) {
  const adjustments = row.dayAdjustments ?? {};
  const days = (row.attendance?.days ?? []).map((d) =>
    adjustments[d.date] || d.original
      ? editedDay(d, adjustments[d.date], row.attendance.policy)
      : d,
  );
  return { ...row, attendance: { ...row.attendance, days } };
}

/**
 * A fresh row from new data, keeping what HR did on the previous one: day
 * edits, hand-set figures, overtime decision, additions, exclusion and the
 * note. "Reviewed" survives only when the net did not move.
 */
export function carryOver(previous, fresh, history = []) {
  if (!previous) return fresh;
  const overrides = legacyOverrides(previous, history);
  const next = {
    ...fresh,
    dayAdjustments: previous.dayAdjustments ?? {},
    overrides,
    addition: previous.addition ?? 0,
    administrativeDeduction: previous.administrativeDeduction ?? 0,
    advance: previous.advance ?? 0,
    reason: previous.reason || fresh.reason,
    excluded: fresh.excluded || Boolean(previous.excluded),
    manual: Boolean(previous.manual),
  };
  if (previous.overtimeApproved !== undefined)
    next.overtimeApproved = previous.overtimeApproved;
  for (const key of Object.keys(overrides))
    if (ROW_NUMBERS.includes(key) && previous[key] !== undefined)
      next[key] = previous[key];
  const result = deriveRow(withDayEdits(next));
  result.reviewed =
    Boolean(previous.reviewed) &&
    closingAmounts(previous).net === closingAmounts(result).net;
  return result;
}

async function attendanceSources(range) {
  const [timeOff, index] = await Promise.all([
    historicalTimeOff(range).catch(() => null),
    odooEmployeeIndex({ allowStale: false, timeoutMs: 12000 }).catch(
      () => null,
    ),
  ]);
  return { timeOff, index };
}

async function freshRow(user, profile, range, sources, settings) {
  const effective = effectivePayrollSettings(settings, profile);
  const evidence = await attendanceEvidence(
    user,
    profile,
    range,
    sources.timeOff,
    sources.index,
    effective,
  );
  return buildRow(profile, evidence, effective, range);
}

/** Why a statement made without HR in front of it should wait, or null. */
function notReady(rows, waitForSync) {
  const included = rows.filter((r) => !r.excluded);
  if (
    included.some((r) =>
      r.issues.some((i) =>
        ["attendance_unavailable", "leave_unavailable"].includes(i),
      ),
    )
  )
    return "payroll_attendance_unavailable";
  return waitForSync &&
    included.some((r) =>
      r.attendance.days.some((d) => d.status === "pending"),
    )
    ? "payroll_attendance_unsynced"
    : null;
}

/**
 * `automatic` is the 20th-of-the-month run (payrollAutoClose.js): it creates
 * a first draft only, leaves the salary file marked unconfirmed, and refuses
 * to save one built on missing attendance or leave.
 */
export async function createPayrollClosing(
  user,
  body,
  { automatic = false, waitForSync = false } = {},
) {
  rights(user, true);
  let range;
  try {
    range = payrollCycle(body.period);
  } catch {
    throw new HRError("payroll_period_invalid");
  }
  if (range.to >= localDay()) throw new HRError("payroll_period_open");
  if (
    !automatic &&
    (body.sourceConfirmed !== true || body.policyConfirmed !== true)
  )
    throw new HRError("payroll_confirmation_required");
  const org = organizationOf(user),
    id = idFor(org, body.period);
  const previous = await findOne(COLLECTION, (r) => r.id === id);
  if (previous) {
    if (body.refresh !== true) throw new HRError("payroll_closing_exists", 409);
    if (previous.status !== "draft")
      throw new HRError("payroll_closing_locked", 409);
    if (body.revision !== previous.revision)
      throw new HRError("payroll_closing_conflict", 409);
  }
  if (org !== DEFAULT_ORGANIZATION_ID)
    throw new HRError("payroll_attendance_org_unavailable", 409);
  const state = await organizationState(org);
  const source = state.bySource.payroll;
  if (!source) throw new HRError("payroll_source_missing", 409);
  if (
    body.sourceFileName !== source.fileName ||
    body.sourceImportedAt !== source.importedAt
  )
    throw new HRError("payroll_source_changed", 409);
  const [sources, settings] = await Promise.all([
    attendanceSources(range),
    settingsDocument(org),
  ]);
  const profiles = [...state.profiles.values()].filter(
    (p) =>
      p.sources.payroll ||
      (p.sources.master &&
        (p.status === "active" ||
          // Left inside the cycle: off the salary file already, still owed days.
          (p.resignationDate > range.from && p.resignationDate <= range.to))),
  );
  const before = new Map(
    (previous?.rows ?? []).map((r) => [r.employeeCode, r]),
  );
  const rows = new Array(profiles.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (cursor < profiles.length) {
        const pos = cursor++,
          p = profiles[pos];
        let row = await freshRow(user, p, range, sources, settings);
        // One slow answer from the fingerprint service is not a missing month.
        if (row.issues.includes("attendance_unavailable"))
          row = await freshRow(user, p, range, sources, settings);
        rows[pos] = carryOver(
          before.get(p.employeeCode),
          row,
          previous?.history,
        );
      }
    }),
  );
  const waiting = automatic ? notReady(rows, waitForSync) : null;
  if (waiting) throw new HRError(waiting, 503);
  const snapshot = {
    id,
    organizationId: org,
    period: body.period,
    range,
    currency: "EGP",
    status: "draft",
    revision: (previous?.revision ?? 0) + 1,
    policyVersion: PAYROLL_POLICY_VERSION,
    source: {
      id: source.id,
      fileName: source.fileName,
      importedAt: source.importedAt,
      updatedAt: source.updatedAt,
    },
    sourceConfirmed: !automatic,
    policyConfirmed: !automatic,
    automatic,
    createdBy: previous?.createdBy ?? user.id,
    updatedBy: user.id,
    rows,
    history: [
      ...(previous?.history ?? []),
      {
        at: new Date().toISOString(),
        actorId: user.id,
        action: previous ? "refreshed" : "created",
      },
    ],
  };
  let doc;
  if (previous) {
    doc = await (await getStore()).update(COLLECTION, id, snapshot, previous);
    if (!doc) throw new HRError("payroll_closing_conflict", 409);
  } else {
    const result = await createIfAbsent(COLLECTION, snapshot);
    if (!result.created) throw new HRError("payroll_closing_exists", 409);
    doc = result.doc;
  }

  await logActivity({
    actorId: user.id,
    organizationId: org,
    action: previous ? "payroll.closing.refresh" : "payroll.closing.create",
    subject: "payrollClosing",
    subjectId: id,
    meta: { period: doc.period, rows: rows.length },
  });
  return summariseClosing(doc);
}

const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;

function cleanDayEdit(body, row) {
  const edit = body.day;
  if (!edit || typeof edit !== "object" || typeof edit.date !== "string")
    throw new HRError("payroll_value_invalid");
  const day = row.attendance?.days?.find((d) => d.date === edit.date);
  if (!day) throw notFound();
  if (edit.clear === true) return { date: edit.date, value: null };
  const reason = typeof edit.reason === "string" ? edit.reason.trim() : "";
  if (!reason) throw new HRError("payroll_reason_required");
  const value = {
    waive: edit.waive === true,
    reason: reason.slice(0, 500),
  };
  const first = String(edit.first ?? "").trim();
  const last = String(edit.last ?? "").trim();
  if (first || last) {
    if (!TIME.test(first) || !TIME.test(last))
      throw new HRError("payroll_punch_invalid");
    if (punchMinute(last) - punchMinute(first) <= 15)
      throw new HRError("payroll_punch_invalid");
    const original = day.original ?? day;
    if (["leave", "out_of_scope"].includes(original.status))
      throw new HRError("payroll_day_not_editable");
    value.first = first;
    value.last = last;
  }
  if (!value.waive && !value.first)
    throw new HRError("payroll_value_invalid");
  return { date: edit.date, value };
}

async function saveRow(user, raw, employeeCode, transform, historyEntry) {
  const rows = raw.rows.map((r) =>
    r.employeeCode === employeeCode ? transform(r) : r,
  );
  const saved = await (
    await getStore()
  ).update(
    COLLECTION,
    raw.id,
    {
      rows,
      revision: raw.revision + 1,
      updatedBy: user.id,
      history: [
        ...(raw.history ?? []),
        {
          at: new Date().toISOString(),
          actorId: user.id,
          employeeCode,
          ...historyEntry,
        },
      ],
    },
    raw,
  );
  if (!saved) throw new HRError("payroll_closing_conflict", 409);
  return saved;
}

export async function updatePayrollClosing(user, id, body) {
  rights(user, true);
  const raw = await rawClosing(user, id);
  if (raw.status !== "draft") throw new HRError("payroll_closing_locked", 409);
  if (body.revision !== raw.revision)
    throw new HRError("payroll_closing_conflict", 409);
  const stored = raw.rows.find(
    (r) => r.employeeCode === String(body.employeeCode),
  );
  if (!stored) throw notFound();
  const row = { ...stored, overrides: legacyOverrides(stored, raw.history) };

  if (Object.hasOwn(body, "day")) {
    const { date, value } = cleanDayEdit(body, row);
    const before = row.dayAdjustments?.[date] ?? null;
    const saved = await saveRow(
      user,
      raw,
      row.employeeCode,
      (r) => {
        const dayAdjustments = { ...(r.dayAdjustments ?? {}) };
        if (value)
          dayAdjustments[date] = {
            ...value,
            at: new Date().toISOString(),
            by: user.id,
          };
        else delete dayAdjustments[date];
        return deriveRow(
          withDayEdits({ ...r, overrides: row.overrides, dayAdjustments }),
        );
      },
      { action: "day_updated", date, changes: { before, after: value } },
    );
    return summariseClosing(saved);
  }

  const patch = {};
  for (const key of ROW_NUMBERS)
    if (Object.hasOwn(body, key)) {
      if (
        key === "baseSalary" &&
        body[key] === null &&
        (body.excluded ?? row.excluded)
      ) {
        patch[key] = null;
        continue;
      }
      if (
        typeof body[key] !== "number" ||
        !Number.isFinite(body[key]) ||
        body[key] < 0
      )
        throw new HRError("payroll_value_invalid");
      patch[key] = body[key];
    }
  for (const key of ["reviewed", "excluded"])
    if (Object.hasOwn(body, key)) {
      if (typeof body[key] !== "boolean")
        throw new HRError("payroll_value_invalid");
      patch[key] = body[key];
    }
  if (Object.hasOwn(body, "overtimeApproved")) {
    if (typeof body.overtimeApproved !== "boolean")
      throw new HRError("payroll_value_invalid");
    patch.overtimeApproved = body.overtimeApproved;
  }
  if (Object.hasOwn(body, "reason")) {
    if (typeof body.reason !== "string")
      throw new HRError("payroll_value_invalid");
    patch.reason = body.reason.trim().slice(0, 2000);
  }
  const reset = Array.isArray(body.reset)
    ? body.reset.filter((k) =>
        [...ATTENDANCE_FIELDS, "overtimeMinutes", "restWorkDays"].includes(k),
      )
    : [];
  if (!Object.keys(patch).length && !reset.length)
    throw new HRError("payroll_value_invalid");
  // A figure changes "by hand" when it moves away from what the row holds;
  // overtime and rest-day work only when they move away from the suggestion.
  const held = {
    ...row,
    advance: row.advance ?? 0,
    overtimeMinutes: row.overtimeSuggestedMinutes,
    restWorkDays: row.restWorkSuggestedDays,
  };
  const changed = ROW_NUMBERS.filter(
    (key) =>
      Object.hasOwn(patch, key) &&
      patch[key] !== held[key],
  );
  const manual = changed.some(
    (key) =>
      !["medicalInsurance", "socialInsurance", "advance"].includes(key),
  );
  if (manual && !patch.reason && !row.reason)
    throw new HRError("payroll_reason_required");
  const overrides = { ...row.overrides };
  for (const key of changed) overrides[key] = true;
  for (const key of reset) delete overrides[key];
  const saved = await saveRow(
    user,
    raw,
    row.employeeCode,
    (r) => {
      const next = {
        ...r,
        ...patch,
        overrides,
        manual: Boolean(r.manual || manual),
      };
      return deriveRow(next);
    },
    {
      action: "row_updated",
      changes: Object.fromEntries(
        [...Object.keys(patch), ...reset.map((k) => "reset:" + k)].map((k) => [
          k,
          k.startsWith("reset:")
            ? { before: row[k.slice(6)], after: "calculated" }
            : { before: row[k], after: patch[k] },
        ]),
      ),
    },
  );
  return summariseClosing(saved);
}

/** Re-read one person's attendance and settings into an open statement. */
export async function recalculatePayrollRow(user, id, employeeCode, body) {
  rights(user, true);
  const raw = await rawClosing(user, id);
  if (raw.status !== "draft") throw new HRError("payroll_closing_locked", 409);
  if (body.revision !== raw.revision)
    throw new HRError("payroll_closing_conflict", 409);
  const saved = await recalculateInto(user, raw, String(employeeCode));
  return summariseClosing(saved);
}

async function recalculateInto(user, raw, employeeCode) {
  const previous = raw.rows.find((r) => r.employeeCode === employeeCode);
  if (!previous) throw notFound();
  const org = organizationOf(user);
  const state = await organizationState(org);
  const profile = state.profiles.get(employeeCode);
  if (!profile) throw notFound();
  const [sources, settings] = await Promise.all([
    attendanceSources(raw.range),
    settingsDocument(org),
  ]);
  const fresh = await freshRow(user, profile, raw.range, sources, settings);
  return saveRow(
    user,
    raw,
    employeeCode,
    () => carryOver(previous, fresh, raw.history),
    { action: "row_recalculated" },
  );
}

/**
 * After HR changes a person's payroll settings, carry the change into every
 * open statement: insurance and the overtime cap at once; a new shift means
 * re-reading the person's attendance.
 */
export async function applySettingsToDrafts(user, profile, settings, options) {
  const org = organizationOf(user);
  const drafts = await find(
    COLLECTION,
    (r) =>
      r.organizationId === org &&
      r.status === "draft" &&
      r.rows?.some((row) => row.employeeCode === profile.employeeCode),
  );
  const effective = rowSettings(effectivePayrollSettings(settings, profile));
  const results = [];
  for (const raw of drafts) {
    try {
      if (options?.recalculate)
        await recalculateInto(user, raw, profile.employeeCode);
      else
        await saveRow(
          user,
          raw,
          profile.employeeCode,
          (r) => {
            const overrides = { ...legacyOverrides(r, raw.history) };
            // The switch HR just flipped wins over an amount typed earlier.
            for (const key of options?.changed ?? []) delete overrides[key];
            const next = { ...r, overrides };
            for (const [key, value] of Object.entries(effective))
              if (!overrides[key]) next[key] = value;
            return deriveRow(next);
          },
          { action: "settings_applied" },
        );
      results.push({ id: raw.id, period: raw.period, updated: true });
    } catch (error) {
      results.push({
        id: raw.id,
        period: raw.period,
        updated: false,
        error: error?.code ?? "payroll_closing_conflict",
      });
    }
  }
  return results;
}

export async function approvePayrollClosing(user, id, body) {
  rights(user, true);
  const current = await payrollClosing(user, id);
  if (current.status !== "draft")
    throw new HRError("payroll_closing_locked", 409);
  if (body.revision !== current.revision)
    throw new HRError("payroll_closing_conflict", 409);
  if (current.unresolved || !current.employees)
    throw new HRError("payroll_review_required", 409, {
      unresolved: current.unresolved,
    });
  const now = new Date().toISOString();
  const raw = await rawClosing(user, id);
  const saved = await (
    await getStore()
  ).update(
    COLLECTION,
    id,
    {
      status: "approved",
      rows: raw.rows.map((r) => ({ ...r, lockedAmounts: closingAmounts(r) })),
      lockedTotals: current.totals,
      approvedAt: now,
      approvedBy: user.id,
      revision: current.revision + 1,
      history: [
        ...current.history,
        { at: now, actorId: user.id, action: "approved" },
      ],
    },
    raw,
  );
  if (!saved) throw new HRError("payroll_closing_conflict", 409);
  await logActivity({
    actorId: user.id,
    organizationId: organizationOf(user),
    action: "payroll.closing.approve",
    subject: "payrollClosing",
    subjectId: id,
    meta: { period: current.period, employees: current.employees },
  });
  return summariseClosing(saved);
}
