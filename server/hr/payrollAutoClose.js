/**
 * The monthly statement calculates itself: once the 20→19 cycle has ended,
 * its draft is created without anyone pressing a button, and HR is told it is
 * ready to review. Nothing is approved here — HR still opens every person,
 * decides overtime and rest-day work, and locks the month.
 *
 * It runs from the morning of the 20th, not on the 19th itself: the 19th is a
 * working day of the cycle, and a checkout before 04:00 still belongs to it.
 * A draft HR already started, or an approved month, is never touched.
 */
import { find } from "../store.js";
import { can, isActiveUser, PERMISSIONS } from "../../shared/permissions.js";
import {
  organizationOf,
  DEFAULT_ORGANIZATION_ID,
} from "../../shared/organization.js";
import { attendanceConfigured } from "./attendance.js";
import { organizationState } from "../hrModule.js";
import { notify } from "../notify.js";
import { createPayrollClosing } from "./payrollClosing.js";

const START_HOUR = 5;
/** From this day on, a fingerprint sync that is still behind stops waiting. */
const LAST_WAITING_DAY = 21;
const RETRY_MS = 30 * 60 * 1000;

const systemUser = (organizationId) => ({
  id: "system:payroll",
  organizationId,
  role: "member",
  status: "active",
  permissions: [
    PERMISSIONS.HR_VIEW,
    PERMISSIONS.HR_MANAGE,
    PERMISSIONS.HR_PAYROLL,
  ],
});

/** The cycle that should have a statement by now, or null before the 20th. */
export function dueClosing({ day, hour }) {
  const dayOfMonth = Number(day.slice(8, 10));
  if (dayOfMonth < 20 || (dayOfMonth === 20 && hour < START_HOUR)) return null;
  return {
    period: day.slice(0, 7),
    waitForSync: dayOfMonth <= LAST_WAITING_DAY,
  };
}

export function createPayrollAutoClose({ log = console, deps = {} } = {}) {
  const close = deps.create ?? createPayrollClosing;
  const state = deps.state ?? organizationState;
  const list = deps.find ?? find;
  const tell = deps.notify ?? notify;
  const configured = deps.configured ?? attendanceConfigured;
  let running = false;
  let retryAt = 0;

  return async function run(clock, now = Date.now()) {
    const due = dueClosing(clock);
    if (!due || running || now < retryAt || !configured()) return null;
    running = true;
    try {
      const org = DEFAULT_ORGANIZATION_ID;
      const existing = await list(
        "payrollClosings",
        (r) => r.organizationId === org && r.period === due.period,
      );
      if (existing.length) {
        retryAt = now + RETRY_MS;
        return null;
      }
      const source = (await state(org)).bySource.payroll;
      if (!source) {
        retryAt = now + RETRY_MS;
        return null;
      }
      const run = await close(
        systemUser(org),
        {
          period: due.period,
          sourceFileName: source.fileName,
          sourceImportedAt: source.importedAt,
        },
        { automatic: true, waitForSync: due.waitForSync },
      );
      const people = await list(
        "users",
        (u) =>
          isActiveUser(u) &&
          organizationOf(u) === org &&
          can(u, PERMISSIONS.HR_PAYROLL) &&
          can(u, PERMISSIONS.HR_MANAGE),
      );
      for (const person of people)
        await tell(person.id, null, {
          id: `payroll-ready:${org}:${due.period}:${person.id}`,
          type: "hr.payroll.ready",
          title: `كشف رواتب ${due.period} جاهز للمراجعة`,
          body: `اتحسب لـ ${run.employees} موظف عن الفترة ${run.range.from} → ${run.range.to}. راجع كل موظف قبل الاعتماد.`,
          link: "/hr/payroll",
        });
      return run;
    } catch (error) {
      retryAt = now + RETRY_MS;
      if (error?.code !== "payroll_closing_exists")
        log.warn(
          "[payroll] automatic statement not created yet —",
          error?.code ?? error?.message,
        );
      return null;
    } finally {
      running = false;
    }
  };
}
