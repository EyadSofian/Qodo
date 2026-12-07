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
  PAYROLL_POLICY_VERSION,
} from "../../shared/payrollClosing.js";
import { HRError, forbidden, notFound } from "./errors.js";
import { employeeAttendance } from "./attendance.js";
import { odooTimeOff } from "./odooTimeOff.js";
import { odooEmployeeIndex } from "./odooPeople.js";
import { odooResolver } from "./odooHR.js";
import { existingFields, searchRead } from "../odoo.js";
import { evaluateAttendance, policyFor } from "./payrollAttendancePolicy.js";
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
          totals: s.totals,
          updatedAt: s.updatedAt,
          source: s.source,
          approvedAt: s.approvedAt,
        };
      }),
    canManage: can(user, PERMISSIONS.HR_MANAGE),
  };
}
export async function payrollClosing(user, id) {
  rights(user);
  const r = await findOne(
    COLLECTION,
    (r) => r.id === id && r.organizationId === organizationOf(user),
  );
  if (!r) throw notFound();
  return summariseClosing(r);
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
    "number_of_hours_display",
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
      durationHours: r.number_of_hours_display,
      startsAt: r.date_from && r.date_from.replace(" ", "T") + "Z",
      endsAt: r.date_to && r.date_to.replace(" ", "T") + "Z",
    })),
  };
}
async function attendanceEvidence(user, profile, range, timeOff, index) {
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
        absenceDays: 0,
        latePenaltyDays: 0,
      };
    const days = data.days.filter(
      (d) => d.date >= range.from && d.date <= range.to,
    );
    const policy = policyFor(
      profile.department,
      profile,
      {
        ...data.employee,
        shift_start: data.employee?.shift_start ?? data.shift?.start,
        shift_end: data.employee?.shift_end ?? data.shift?.end,
      },
      odoo ?? {},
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
    const unresolved = new Set([
      "review",
      "pending",
      "missing_punch",
      "short_hours",
      "early",
    ]);
    if (evaluated.days.some((d) => unresolved.has(d.policy.state)))
      issues.push("attendance_review");
    if (
      profile.hiringDate >= range.from ||
      (profile.resignationDate && profile.resignationDate <= range.to)
    )
      issues.push("employment_proration");
    return {
      policy,
      days: evaluated.days.map((d) => ({
        date: d.date,
        status: d.policy.state,
        reason: d.policy.reason,
        lateMinutes: d.policy.lateMinutes,
        deductionDays: d.policy.deductionDays,
        first: d.first,
        last: d.last,
      })),
      issues,
      absenceDays: evaluated.days.filter((d) => d.policy.state === "absent")
        .length,
      latePenaltyDays: evaluated.days.reduce(
        (s, d) => s + (d.policy.deductionDays ?? 0),
        0,
      ),
    };
  } catch {
    return {
      days: [],
      issues: ["attendance_unavailable"],
      absenceDays: 0,
      latePenaltyDays: 0,
    };
  }
}
export async function createPayrollClosing(user, body) {
  rights(user, true);
  let range;
  try {
    range = payrollCycle(body.period);
  } catch {
    throw new HRError("payroll_period_invalid");
  }
  if (range.to >= localDay()) throw new HRError("payroll_period_open");
  if (body.sourceConfirmed !== true || body.policyConfirmed !== true)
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
    if (previous.history.some((h) => h.action === "row_updated"))
      throw new HRError("payroll_refresh_has_reviews", 409);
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
  const [timeOff, index] = await Promise.all([
    historicalTimeOff(range).catch(() => null),
    odooEmployeeIndex({ allowStale: false, timeoutMs: 12000 }).catch(
      () => null,
    ),
  ]);
  const profiles = [...state.profiles.values()].filter(
    (p) => p.sources.payroll || (p.sources.master && p.status === "active"),
  );
  const rows = new Array(profiles.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (cursor < profiles.length) {
        const pos = cursor++,
          p = profiles[pos];
        const evidence = await attendanceEvidence(
          user,
          p,
          range,
          timeOff,
          index,
        );
        const outside =
          (p.hiringDate && p.hiringDate > range.to) ||
          (p.resignationDate && p.resignationDate <= range.from);
        const issues = [...evidence.issues];
        if (p.status !== "active" && !p.resignationDate)
          issues.push("employment_status");
        if (!p.sources.payroll) issues.push("salary_missing");
        rows[pos] = {
          employeeCode: p.employeeCode,
          name: p.nameArabic || p.nameEnglish,
          department: p.department || p.payroll?.department || "",
          baseSalary:
            typeof p.payroll?.baseSalary === "number"
              ? p.payroll.baseSalary
              : null,
          payableDays: 30,
          absenceDays: evidence.absenceDays,
          latePenaltyDays: evidence.latePenaltyDays,
          addition: 0,
          administrativeDeduction: 0,
          issues,
          attendance: evidence,
          excluded: Boolean(outside),
          reviewed: Boolean(outside),
          reason: outside
            ? "خارج فترة الخدمة وفق تاريخ التعيين أو المغادرة المسجل."
            : "",
          manual: false,
        };
      }
    }),
  );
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
    sourceConfirmed: true,
    policyConfirmed: true,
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
export async function updatePayrollClosing(user, id, body) {
  rights(user, true);
  const current = await payrollClosing(user, id);
  if (current.status !== "draft")
    throw new HRError("payroll_closing_locked", 409);
  if (body.revision !== current.revision)
    throw new HRError("payroll_closing_conflict", 409);
  const row = current.rows.find(
    (r) => r.employeeCode === String(body.employeeCode),
  );
  if (!row) throw notFound();
  const patch = {};
  const numbers = [
    "baseSalary",
    "payableDays",
    "absenceDays",
    "latePenaltyDays",
    "addition",
    "administrativeDeduction",
  ];
  for (const key of numbers)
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
  if (Object.hasOwn(body, "reason")) {
    if (typeof body.reason !== "string")
      throw new HRError("payroll_value_invalid");
    patch.reason = body.reason.trim().slice(0, 2000);
  }
  if (!Object.keys(patch).length) throw new HRError("payroll_value_invalid");
  const manual = numbers.some(
    (key) => Object.hasOwn(patch, key) && patch[key] !== row[key],
  );
  if (manual && !patch.reason && !row.reason)
    throw new HRError("payroll_reason_required");
  const rows = current.rows.map((r) => {
    const { amounts, problems, ...stored } = r;
    return r.employeeCode === row.employeeCode
      ? { ...stored, ...patch, manual: r.manual || manual }
      : stored;
  });
  const raw = await findOne(
    COLLECTION,
    (r) => r.id === id && r.organizationId === organizationOf(user),
  );
  const saved = await (
    await getStore()
  ).update(
    COLLECTION,
    id,
    {
      rows,
      revision: current.revision + 1,
      updatedBy: user.id,
      history: [
        ...current.history,
        {
          at: new Date().toISOString(),
          actorId: user.id,
          action: "row_updated",
          employeeCode: row.employeeCode,
          changes: Object.fromEntries(
            Object.keys(patch).map((k) => [
              k,
              { before: row[k], after: patch[k] },
            ]),
          ),
        },
      ],
    },
    { ...raw, revision: current.revision },
  );
  if (!saved) throw new HRError("payroll_closing_conflict", 409);
  return summariseClosing(saved);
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
  const raw = await findOne(
    COLLECTION,
    (r) => r.id === id && r.organizationId === organizationOf(user),
  );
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
    { ...raw, revision: current.revision },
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
