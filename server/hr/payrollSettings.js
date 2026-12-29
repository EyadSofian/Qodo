/**
 * Payroll settings HR keeps per person — their own shift (start, end, rest
 * days), medical and social insurance — and the company defaults (insurance
 * amounts, overtime cap). Kept in their own collection so a re-uploaded
 * employee or payroll workbook never wipes them.
 *
 * Defaults: social insurance is on for people the uploaded insurance file
 * marks as insured ("مؤمن عليه" — a number alone is not enough, former
 * subscribers keep theirs); overtime hours and the attendance exemption
 * (permanent work from home) are off until HR switches them on; medical is off
 * until HR switches it on; amounts 367 (medical) and 297 (social); overtime
 * never above 1000 EGP a month for anyone.
 */
import { findOne, createIfAbsent, getStore } from "../store.js";
import { can, PERMISSIONS } from "../../shared/permissions.js";
import { organizationOf } from "../../shared/organization.js";
import { PAYROLL_DEFAULTS } from "../../shared/payrollClosing.js";
import { HRError, forbidden, notFound } from "./errors.js";
import { organizationState } from "../hrModule.js";
import { logActivity } from "../auth.js";

const COLLECTION = "payrollSettings";
const idFor = (org) => "payroll-settings:" + org;

function rights(user, write = false) {
  if (
    !can(user, PERMISSIONS.HR_PAYROLL) ||
    (write && !can(user, PERMISSIONS.HR_MANAGE))
  )
    throw forbidden(write ? PERMISSIONS.HR_MANAGE : PERMISSIONS.HR_PAYROLL);
}

export async function settingsDocument(org) {
  return (
    (await findOne(COLLECTION, (d) => d.id === idFor(org))) ?? {
      id: idFor(org),
      organizationId: org,
      defaults: {},
      employees: {},
      revision: 0,
    }
  );
}

export function payrollDefaults(doc) {
  return { ...PAYROLL_DEFAULTS, ...(doc?.defaults ?? {}) };
}

const isInsured = (profile) => {
  if (!profile?.sources?.insurance) return false;
  const { insuranceNumber, status, employeeShare } = profile.insurance ?? {};
  return (
    Boolean(String(insuranceNumber ?? "").trim()) &&
    (/^\s*مؤمن/.test(String(status ?? "")) || Number(employeeShare) > 0)
  );
};

/** What payroll applies for one person: stored choices over the defaults. */
export function effectivePayrollSettings(doc, profile) {
  const defaults = payrollDefaults(doc);
  const own = doc?.employees?.[profile.employeeCode] ?? {};
  const socialEnabled =
    typeof own.social?.enabled === "boolean"
      ? own.social.enabled
      : isInsured(profile);
  const medicalEnabled =
    typeof own.medical?.enabled === "boolean" ? own.medical.enabled : false;
  return {
    medical: {
      enabled: medicalEnabled,
      amount: own.medical?.amount ?? defaults.medicalAmount,
      source: typeof own.medical?.enabled === "boolean" ? "hr" : "default",
    },
    social: {
      enabled: socialEnabled,
      amount: own.social?.amount ?? defaults.socialAmount,
      source:
        typeof own.social?.enabled === "boolean"
          ? "hr"
          : isInsured(profile)
            ? "insurance_file"
            : "default",
    },
    shift: own.shift ?? null,
    overtimeEligible: own.overtimeEligible === true,
    attendanceExempt: own.attendanceExempt === true,
    overtimeCap: defaults.overtimeCap,
    overtimeMultiplier: defaults.overtimeMultiplier,
  };
}

/** The amounts a closing row takes from the settings. */
export function rowSettings(effective) {
  return {
    medicalInsurance: effective.medical.enabled ? effective.medical.amount : 0,
    socialInsurance: effective.social.enabled ? effective.social.amount : 0,
    overtimeEligible: effective.overtimeEligible,
    overtimeCap: effective.overtimeCap,
    overtimeMultiplier: effective.overtimeMultiplier,
    shiftSource: effective.shift ? "payroll_settings" : "department",
  };
}

const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const money = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value * 100) / 100
    : null;

function cleanInsurance(value) {
  if (value === null) return null;
  if (!value || typeof value !== "object") throw new HRError("payroll_value_invalid");
  const out = {};
  if (Object.hasOwn(value, "enabled")) {
    if (value.enabled !== null && typeof value.enabled !== "boolean")
      throw new HRError("payroll_value_invalid");
    if (value.enabled !== null) out.enabled = value.enabled;
  }
  if (Object.hasOwn(value, "amount") && value.amount !== null) {
    const amount = money(value.amount);
    if (amount === null) throw new HRError("payroll_value_invalid");
    out.amount = amount;
  }
  return out;
}

function cleanShift(value) {
  if (value === null) return null;
  if (!value || typeof value !== "object") throw new HRError("payroll_value_invalid");
  const shiftStart = String(value.shiftStart ?? "").trim();
  const shiftEnd = String(value.shiftEnd ?? "").trim();
  if (!TIME.test(shiftStart) || (shiftEnd && !TIME.test(shiftEnd)))
    throw new HRError("payroll_shift_invalid");
  const restDays = Array.isArray(value.restDays)
    ? [...new Set(value.restDays.map(Number))]
    : null;
  if (
    !restDays ||
    restDays.length > 3 ||
    restDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
  )
    throw new HRError("payroll_shift_invalid");
  return { shiftStart, shiftEnd, restDays: restDays.sort() };
}

async function save(doc, patch, previousRevision) {
  const next = { ...doc, ...patch, revision: (doc.revision ?? 0) + 1 };
  if (!previousRevision) {
    const result = await createIfAbsent(COLLECTION, next);
    if (!result.created) throw new HRError("payroll_settings_conflict", 409);
    return result.doc;
  }
  const saved = await (await getStore()).update(COLLECTION, doc.id, next, doc);
  if (!saved) throw new HRError("payroll_settings_conflict", 409);
  return saved;
}

export async function payrollSettingsOverview(user) {
  rights(user);
  const doc = await settingsDocument(organizationOf(user));
  return {
    defaults: payrollDefaults(doc),
    revision: doc.revision ?? 0,
    canManage: can(user, PERMISSIONS.HR_MANAGE),
  };
}

export async function updatePayrollDefaults(user, body) {
  rights(user, true);
  const doc = await settingsDocument(organizationOf(user));
  if (body.revision !== (doc.revision ?? 0))
    throw new HRError("payroll_settings_conflict", 409);
  const defaults = { ...(doc.defaults ?? {}) };
  for (const key of ["medicalAmount", "socialAmount", "overtimeCap"])
    if (Object.hasOwn(body, key)) {
      const value = money(body[key]);
      if (value === null) throw new HRError("payroll_value_invalid");
      defaults[key] = value;
    }
  const saved = await save(
    doc,
    { defaults, updatedBy: user.id, updatedAt: new Date().toISOString() },
    doc.revision,
  );
  await logActivity({
    actorId: user.id,
    organizationId: organizationOf(user),
    action: "payroll.settings.defaults",
    subject: "payrollSettings",
    subjectId: saved.id,
    meta: defaults,
  });
  return { defaults: payrollDefaults(saved), revision: saved.revision };
}

async function profileFor(user, employeeCode) {
  const state = await organizationState(organizationOf(user));
  const profile = state.profiles.get(String(employeeCode));
  if (!profile) throw notFound();
  return profile;
}

export async function employeePayrollSettings(user, employeeCode) {
  rights(user);
  const profile = await profileFor(user, employeeCode);
  const doc = await settingsDocument(organizationOf(user));
  return {
    employeeCode: profile.employeeCode,
    effective: effectivePayrollSettings(doc, profile),
    stored: doc.employees?.[profile.employeeCode] ?? {},
    defaults: payrollDefaults(doc),
    department: {
      shiftStart: profile.shiftStart || "",
      shiftEnd: profile.shiftEnd || "",
      daysOff: profile.daysOff ?? [],
    },
    insuranceNumber: isInsured(profile),
    revision: doc.revision ?? 0,
    canManage: can(user, PERMISSIONS.HR_MANAGE),
  };
}

/**
 * Body: { revision, medical?, social?, shift?, overtimeEligible?,
 * attendanceExempt? } — `null` clears HR's choice (back to the default / the
 * department plan).
 */
export async function updateEmployeePayrollSettings(user, employeeCode, body) {
  rights(user, true);
  const profile = await profileFor(user, employeeCode);
  const org = organizationOf(user);
  const doc = await settingsDocument(org);
  if (body.revision !== (doc.revision ?? 0))
    throw new HRError("payroll_settings_conflict", 409);
  const current = { ...(doc.employees?.[profile.employeeCode] ?? {}) };
  const before = structuredClone(current);
  let touched = false;
  for (const key of ["medical", "social"])
    if (Object.hasOwn(body, key)) {
      const value = cleanInsurance(body[key]);
      if (value === null || !Object.keys(value).length) delete current[key];
      else current[key] = value;
      touched = true;
    }
  if (Object.hasOwn(body, "shift")) {
    const value = cleanShift(body.shift);
    if (value === null) delete current.shift;
    else current.shift = value;
    touched = true;
  }
  for (const key of ["overtimeEligible", "attendanceExempt"])
    if (Object.hasOwn(body, key)) {
      if (body[key] !== null && typeof body[key] !== "boolean")
        throw new HRError("payroll_value_invalid");
      if (body[key] === true) current[key] = true;
      else delete current[key];
      touched = true;
    }
  if (!touched) throw new HRError("payroll_value_invalid");
  const employees = { ...(doc.employees ?? {}) };
  if (Object.keys(current).length)
    employees[profile.employeeCode] = {
      ...current,
      updatedAt: new Date().toISOString(),
      updatedBy: user.id,
    };
  else delete employees[profile.employeeCode];
  const saved = await save(doc, { employees }, doc.revision);
  await logActivity({
    actorId: user.id,
    organizationId: org,
    action: "payroll.settings.employee",
    subject: "payrollSettings",
    subjectId: profile.employeeCode,
    meta: { before, after: employees[profile.employeeCode] ?? {} },
  });
  const shiftChanged =
    JSON.stringify(before.shift ?? null) !==
      JSON.stringify(current.shift ?? null) ||
    Boolean(before.attendanceExempt) !== Boolean(current.attendanceExempt);
  const { applySettingsToDrafts } = await import("./payrollClosing.js");
  const drafts = await applySettingsToDrafts(user, profile, saved, {
    recalculate: shiftChanged,
    changed: ["medical", "social"]
      .filter((key) => Object.hasOwn(body, key))
      .map((key) => key + "Insurance"),
  });
  return {
    ...(await employeePayrollSettings(user, profile.employeeCode)),
    drafts,
  };
}
