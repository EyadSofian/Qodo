/**
 * Self service: one person's own leave, attendance and absences — what the
 * Qodo Chat app's tabs show (Holidays, Attendance, Absences). Everything here
 * is about the person asking and nobody else, so no HR permission is needed:
 * the HR file linked to their account (explicit link or company e-mail) is
 * the only one ever read.
 *
 * Reads reuse the HR module (attendance from the fingerprint service, leave
 * from Odoo, laid over each other). The one write is a leave request, filed
 * in Odoo for the person's own Odoo employee; Odoo's own approval flow takes
 * it from there (it arrives "To approve", like a request made in Odoo).
 *
 * None of this calls a language model: these tabs cost no AI tokens.
 */

import { organizationState } from '../hrModule.js';
import { organizationOf } from '../../shared/organization.js';
import { localDay } from '../../shared/recruitment/sla.js';
import { createRecord, fieldsOf, odooConfigured } from '../odoo.js';
import { logActivity } from '../auth.js';
import { HRError } from './errors.js';
import { odooEmployeeIndex } from './odooPeople.js';
import { odooResolver } from './odooHR.js';
import { odooTimeOff, PENDING_STATES } from './odooTimeOff.js';
import { employeeAttendance } from './attendance.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
/** The longest single request the app files; longer leave goes through HR. */
export const MAX_REQUEST_DAYS = 60;

/** The person's HR file and Odoo employee, or nulls when their account is not linked. */
export async function selfPerson(user, { deps = {} } = {}) {
  const state = await (deps.organizationState ?? organizationState)(organizationOf(user));
  const profiles = [...state.profiles.values()];
  const profile = profiles.find((item) => item.linkedUserId === user.id) ?? null;
  if (!profile) return { profile: null, odooId: null };
  const index = await (deps.odooEmployeeIndex ?? odooEmployeeIndex)({ timeoutMs: 6000 });
  const odoo = index ? odooResolver(profiles, index).odooFor(profile.employeeCode) : null;
  return { profile, odooId: odoo?.id ?? null, odooName: odoo?.name ?? '' };
}

function notLinked() {
  return { linked: false, note: 'Your account is not linked to an HR file yet. Ask HR to link it (or to set your company e-mail on your file).' };
}

/** Balances by leave type from the person's approved Odoo allocations. */
export function balancesOf(timeOff, odooId) {
  const byType = new Map();
  for (const allocation of timeOff?.allocations ?? []) {
    if (allocation.odooEmployeeId !== odooId || allocation.state !== 'validate') continue;
    const key = allocation.type.id ?? allocation.type.name;
    const current = byType.get(key) ?? { typeId: allocation.type.id, type: allocation.type.name, allocated: 0, taken: 0, remaining: 0 };
    current.allocated += allocation.days;
    current.taken += allocation.taken;
    current.remaining = Math.round((current.allocated - current.taken) * 100) / 100;
    byType.set(key, current);
  }
  // Requests still waiting for approval come out of what is left to ask for.
  const pending = new Map();
  for (const leave of timeOff?.leaves ?? []) {
    if (leave.odooEmployeeId !== odooId || !PENDING_STATES.has(leave.state)) continue;
    pending.set(leave.type.id, (pending.get(leave.type.id) ?? 0) + leave.days);
  }
  return [...byType.values()].map((row) => ({ ...row, pending: Math.round((pending.get(row.typeId) ?? 0) * 100) / 100 }));
}

const stateLabel = (state) => (state === 'validate' ? 'approved' : PENDING_STATES.has(state) ? 'pending' : state === 'refuse' ? 'refused' : state === 'cancel' ? 'cancelled' : state || 'draft');

/** The Holidays tab: balances, the types one may ask for, and every request this year. */
export async function myLeave(user, { deps = {} } = {}) {
  const person = await selfPerson(user, { deps });
  if (!person.profile) return notLinked();
  const timeOff = await (deps.odooTimeOff ?? odooTimeOff)({ timeoutMs: 6000 });
  if (!timeOff) return { linked: true, connected: false, note: 'Odoo is not reachable right now.' };
  if (person.odooId === null) return { linked: true, connected: true, inOdoo: false, note: 'Your HR file has no matching Odoo employee, so leave cannot be read or requested from here.' };
  const balances = balancesOf(timeOff, person.odooId);
  const withBalance = new Set(balances.map((row) => row.typeId));
  const types = timeOff.types
    .filter((type) => type.active)
    // Types that need an allocation only make sense when the person has one.
    .filter((type) => !type.requiresAllocation || withBalance.has(type.id))
    .map((type) => ({ id: type.id, name: type.name, unit: type.unit === 'hour' ? 'hour' : type.unit === 'half_day' ? 'half_day' : 'day', away: type.away, needsBalance: type.requiresAllocation, unpaid: type.unpaid }))
    .sort((left, right) => Number(withBalance.has(right.id)) - Number(withBalance.has(left.id)) || left.name.localeCompare(right.name));
  const today = localDay();
  const requests = timeOff.leaves
    .filter((leave) => leave.odooEmployeeId === person.odooId)
    .map((leave) => ({ id: leave.id, type: leave.type.name, typeId: leave.type.id, away: leave.type.away, from: leave.from, to: leave.to, days: leave.days, duration: leave.duration, hours: leave.hours, half: leave.half, state: stateLabel(leave.state), createdAt: leave.createdAt }))
    .sort((left, right) => String(right.from).localeCompare(String(left.from)));
  return {
    linked: true,
    connected: true,
    inOdoo: true,
    name: person.profile.nameArabic || person.profile.nameEnglish || person.odooName,
    today,
    balances,
    types,
    requests,
    onLeaveToday: requests.find((leave) => leave.state === 'approved' && leave.from <= today && leave.to >= today) ?? null,
    freshAt: timeOff.at ? new Date(timeOff.at).toISOString() : null,
  };
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
}

const addDays = (day, count) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};

let leaveFields = null;
async function hrLeaveFields() {
  if (!leaveFields) leaveFields = await fieldsOf('hr.leave').catch((error) => {
    leaveFields = null;
    throw error;
  });
  return leaveFields;
}

/** An hour as Odoo's field wants it: a float, or the key of its selection ("9", "9.5"). */
function hourValue(field, hour) {
  if (!field) return null;
  if (field.type === 'selection') {
    const key = (field.selection ?? []).map(([value]) => value).find((value) => Number(value) === hour);
    return key ?? null;
  }
  return hour;
}

/** Validate a request against the person's own leave picture; returns Odoo's values. */
export function leaveValues(input, { picture, odooId, fields, today = localDay() }) {
  const typeId = Number(input?.typeId);
  const type = picture.types.find((item) => item.id === typeId);
  if (!type) throw new HRError('leave_type_not_allowed', 400);
  const from = String(input?.from ?? '');
  const to = String(input?.to || input?.from || '');
  if (!DAY.test(from) || !DAY.test(to)) throw new HRError('invalid_range', 400);
  if (from > to) throw new HRError('invalid_range', 400, { field: 'from' });
  if (from < addDays(today, -60) || to > addDays(today, 366)) throw new HRError('leave_out_of_window', 400);
  if (daysBetween(from, to) > MAX_REQUEST_DAYS) throw new HRError('leave_too_long', 400, { max: MAX_REQUEST_DAYS });
  const part = ['full', 'am', 'pm', 'hours'].includes(input?.part) ? input.part : 'full';
  const overlap = picture.requests.find((leave) => ['approved', 'pending'].includes(leave.state) && leave.from <= to && leave.to >= from && !leave.hours && !leave.half);
  if (overlap && part === 'full') throw new HRError('leave_overlaps', 409, { from: overlap.from, to: overlap.to, type: overlap.type });

  const note = String(input?.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const values = {
    employee_id: odooId,
    holiday_status_id: type.id,
    request_date_from: from,
    request_date_to: part === 'full' ? to : from,
    name: note || 'طلب من تطبيق Qodo',
  };
  if (part === 'am' || part === 'pm') {
    if (type.unit === 'day') throw new HRError('leave_half_day_unsupported', 400);
    if (!fields.request_unit_half || !fields.request_date_from_period) throw new HRError('leave_half_day_unsupported', 400);
    values.request_unit_half = true;
    values.request_date_from_period = part;
  }
  if (part === 'hours') {
    const hourFrom = Number(input?.hourFrom);
    const hourTo = Number(input?.hourTo);
    if (!Number.isFinite(hourFrom) || !Number.isFinite(hourTo) || hourFrom < 0 || hourTo > 24 || hourTo <= hourFrom || (hourFrom * 2) % 1 || (hourTo * 2) % 1) {
      throw new HRError('invalid_hours', 400);
    }
    const start = hourValue(fields.request_hour_from, hourFrom);
    const end = hourValue(fields.request_hour_to, hourTo);
    if (type.unit !== 'hour' || !fields.request_unit_hours || start === null || end === null) throw new HRError('leave_hours_unsupported', 400);
    values.request_unit_hours = true;
    values.request_hour_from = start;
    values.request_hour_to = end;
  }
  // Only fields this Odoo has: a module a version behind would refuse the whole create.
  for (const key of Object.keys(values)) if (!fields[key]) delete values[key];
  if (!values.employee_id || !values.holiday_status_id || !values.request_date_from) throw new HRError('leave_request_unsupported', 503);
  return { values, type, part, from, to: values.request_date_to };
}

/** File a leave request in Odoo for the person's own employee record. */
export async function requestLeave(user, input, { deps = {} } = {}) {
  if (!odooConfigured() && !deps.createRecord) throw new HRError('odoo_not_configured', 503);
  const person = await selfPerson(user, { deps });
  if (!person.profile) throw new HRError('hr_not_linked', 409);
  const picture = await myLeave(user, { deps });
  if (!picture.connected || !picture.inOdoo) throw new HRError(picture.connected ? 'hr_not_in_odoo' : 'odoo_unreachable', 503);
  const fields = await (deps.fieldsOf ? deps.fieldsOf('hr.leave') : hrLeaveFields());
  const { values, type, part, from, to } = leaveValues(input, { picture, odooId: person.odooId, fields });
  let id;
  try {
    id = await (deps.createRecord ?? createRecord)('hr.leave', values, { tz: 'Africa/Cairo', lang: 'ar_001' });
  } catch (error) {
    // Odoo's own reason (no balance left, overlapping leave, a closed period) is what the person needs to read.
    const message = String(error?.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
    console.warn('[hr] leave request refused by Odoo —', message);
    throw new HRError('odoo_refused', 422, { message });
  }
  // The next read shows the new request.
  void (deps.odooTimeOff ?? odooTimeOff)({ refresh: true, wait: false });
  await logActivity({ actorId: user.id, organizationId: organizationOf(user), action: 'hr.leave.request', subject: 'leave', subjectId: String(id), meta: { type: type.name, from, to, part } }).catch(() => {});
  return { id, type: type.name, from, to, part, state: 'pending' };
}

/** The Attendance and Absences tabs: one month of the person's own days. */
export async function myAttendance(user, { month } = {}, { deps = {} } = {}) {
  const person = await selfPerson(user, { deps });
  if (!person.profile) return notLinked();
  const today = localDay();
  const wanted = MONTH.test(String(month ?? '')) ? String(month) : today.slice(0, 7);
  if (wanted > today.slice(0, 7)) throw new HRError('invalid_range', 400);
  const from = `${wanted}-01`;
  const monthEnd = new Date(Date.UTC(Number(wanted.slice(0, 4)), Number(wanted.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const last = monthEnd < today ? monthEnd : today;
  const data = await (deps.employeeAttendance ?? employeeAttendance)(user, person.profile.employeeCode, { from, to: last });
  if (!data.connected) return { linked: true, connected: false, month: wanted, note: 'The fingerprint service is not reachable right now.' };
  if (!data.found) return { linked: true, connected: true, found: false, month: wanted, note: 'No fingerprint record matches your HR code yet.' };
  const summary = data.employee ?? {};
  const days = (data.days ?? []).map((day) => ({
    date: day.date,
    status: day.effective ?? day.status,
    first: day.first ?? null,
    last: day.last ?? null,
    worked: Number.isFinite(Number(day.worked)) ? Number(day.worked) : null,
    late: Math.round(Number(day.late) || 0),
    early: Math.round(Number(day.early) || 0),
    overtime: Math.round(Number(day.overtime) || 0),
    punches: Array.isArray(day.punches) ? day.punches.map((punch) => (typeof punch === 'string' ? punch : punch?.time ?? punch?.at ?? null)).filter(Boolean).slice(0, 12) : [],
    timeOff: day.timeOff ? { type: day.timeOff.type, approved: Boolean(day.timeOff.approved), away: Boolean(day.timeOff.away) } : null,
  }));
  return {
    linked: true,
    connected: true,
    found: true,
    month: wanted,
    range: { from: data.range?.from ?? from, to: data.range?.to ?? last, dataUntil: data.range?.data_until ?? null },
    shift: data.shift ?? null,
    today: data.today ?? null,
    summary: {
      expectedDays: summary.adjusted_expected_days ?? summary.expected_days ?? null,
      presentDays: summary.present_days ?? null,
      absentDays: summary.unexcusedAbsences ?? null,
      lateDays: summary.late_days ?? null,
      lateMinutes: summary.late_minutes ?? null,
      earlyDays: summary.early_days ?? null,
      missingPunchDays: summary.incomplete_days ?? null,
      leaveDays: summary.leaveDays ?? 0,
      awayDays: summary.awayDays ?? 0,
      excusedDays: summary.excusedDays ?? 0,
      pendingLeaveDays: summary.pendingLeaveDays ?? 0,
      totalHours: summary.total_hours ?? null,
      averageArrival: summary.avg_arrival ?? null,
      averageDeparture: summary.avg_departure ?? null,
      attendanceRate: summary.adjusted_attendance_rate ?? summary.attendance_rate ?? null,
    },
    days,
  };
}

export const __test = { reset: () => { leaveFields = null; } };
