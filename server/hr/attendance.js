/**
 * Attendance, read from the ZKTeco fingerprint service (zkteco-attendance-receiver
 * on Railway, project "attendance-api").
 *
 * That service owns the punches and the rules that judge them: shifts per
 * department or person, grace, workdays, holiday detection, the "now" of the
 * last sync. Qodo only reads its JSON (`/dashboard/api/*`) and adds what the
 * fingerprint service cannot know:
 *
 *  * who the code is in HR — the fingerprint `employee_code` is Odoo's
 *    `registration_number`, which is the HR employee code (joined through
 *    `comparableCode`, so "0216" and "216" are one person), with the HR photo;
 *  * time off from Odoo — an absent day covered by approved leave is `leave`,
 *    one covered by an away type (WFH, mission, missed fingerprint, late or
 *    early permission) is `away`, and a late or one-punch day under an away
 *    type is `excused`. What is left is an unexcused absence;
 *  * where the person sits — department, sector and job title come from Odoo
 *    (the HR file when Odoo does not have them), the way People shows them.
 *    The device roster's own department is kept as `deviceDepartment`, because
 *    the service's shift rules are still keyed by it; the departments view is
 *    regrouped by Odoo department from the service's per-person summaries.
 *
 * Configure with ATTENDANCE_API_URL (the service's base URL) and, once the
 * service requires it, ATTENDANCE_API_TOKEN (sent as a Bearer token). Without
 * the URL every reader answers `{ connected: false }` and HR works as before.
 * Nothing is ever written to the fingerprint service.
 */

import { can, PERMISSIONS } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import { addCalendarDays, isIsoDate, localDay } from '../../shared/recruitment/sla.js';
import { organizationState } from '../hrModule.js';
import { HRError, forbidden } from './errors.js';
import { comparableCode, knownPhoto, odooEmployeeByKey, odooEmployeeIndex } from './odooPeople.js';
import { attendanceTimeOff, odooTimeOff, PENDING_STATES } from './odooTimeOff.js';
import { odooResolver } from './odooHR.js';
import { teamReach } from './teamReach.js';
import { photoUrlFor } from './recruitment/team.js';
import { peopleOrganization } from '../../shared/hrPeopleOrganization.js';
import { evaluateAttendance, policyFor } from './attendancePolicy.js';
import { matchPeople, normalizePersonName } from '../../shared/personMatch.js';

const TTL_MS = 60 * 1000;
const TIMEOUT_MS = 20 * 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[\w.-]{1,128}$/;

/** Statuses that mean the person was at work that day. */
export const PRESENT_STATUSES = new Set(['ontime', 'late', 'incomplete', 'in', 'present', 'extra', 'excused']);

const base = () => String(process.env.ATTENDANCE_API_URL || '').trim().replace(/\/+$/, '');

/** The fingerprint service's own dashboard, where its shift rules and roster are edited. */
export function attendanceDashboardUrl() {
  return attendanceConfigured() ? `${base()}/dashboard` : null;
}

export function attendanceConfigured() {
  const url = base();
  if (/^https:\/\//.test(url)) return true;
  // Plain http only for a local service outside production (tests, previews).
  return process.env.NODE_ENV !== 'production' && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url);
}

/* ── the fingerprint service ─────────────────────────────────────── */

const cache = new Map(); // url -> { at, value }
const inflight = new Map(); // url -> Promise

function rangeQuery({ from, to, site } = {}) {
  const query = new URLSearchParams();
  if (from !== undefined && from !== null && from !== '') {
    if (!DAY.test(String(from))) throw new HRError('invalid_range', 400, { field: 'from' });
    query.set('from', String(from));
  }
  if (to !== undefined && to !== null && to !== '') {
    if (!DAY.test(String(to))) throw new HRError('invalid_range', 400, { field: 'to' });
    query.set('to', String(to));
  }
  if (from && to && String(from) > String(to)) throw new HRError('invalid_range', 400, { field: 'from' });
  if (site) query.set('site', String(site).slice(0, 128));
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** One GET to the service, cached for a minute. `null` for a 404. */
async function upstream(path, range, { refresh = false } = {}) {
  const url = `${base()}${path}${rangeQuery(range)}`;
  const hit = cache.get(url);
  if (!refresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  if (inflight.has(url)) return inflight.get(url);
  const token = String(process.env.ATTENDANCE_API_TOKEN || '').trim();
  const request = (async () => {
    let response;
    try {
      response = await fetch(url, {
        headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      console.warn('[hr] attendance service unreachable:', error?.message ?? error);
      throw new HRError('attendance_unavailable', 503);
    }
    if (response.status === 404) return null;
    if (response.status === 400) throw new HRError('invalid_range', 400);
    const type = response.headers.get('content-type') || '';
    if (!response.ok || !type.includes('json')) {
      // A redirect to the login page means the service wants a token we do not have.
      const code = response.status === 401 || (response.status >= 300 && response.status < 400) ? 'attendance_unauthorized' : 'attendance_unavailable';
      console.warn(`[hr] attendance service answered HTTP ${response.status} for ${path}`);
      throw new HRError(code, 503);
    }
    const value = await response.json();
    cache.set(url, { at: Date.now(), value });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return value;
  })();
  inflight.set(url, request);
  try {
    return await request;
  } finally {
    inflight.delete(url);
  }
}

/* ── time off against the attendance days ────────────────────────── */

const attendanceLeaves = (timeOff) => timeOff?.attendanceLeaves ?? timeOff?.leaves ?? [];
export const partialLeave = (leave) => leave.hours || leave.half || (leave.from === leave.to && leave.days > 0 && leave.days < 1);

function preferredLeave(current, next) {
  if (!current || next.approved !== current.approved) return !current || next.approved;
  if (Boolean(partialLeave(next)) !== Boolean(partialLeave(current))) return !partialLeave(next);
  return current.away && !next.away;
}

/** Odoo leaves (validated, plus pending ones flagged) covering each day of one employee. */
export function leavesByDay(leaves, odooEmployeeId, from, to) {
  const days = new Map();
  if (odooEmployeeId === null || odooEmployeeId === undefined) return days;
  for (const leave of leaves ?? []) {
    if (leave.odooEmployeeId !== odooEmployeeId || !isIsoDate(leave.from) || !isIsoDate(leave.to)) continue;
    const approved = leave.state === 'validate';
    const pending = PENDING_STATES.has(leave.state);
    if (!approved && !pending) continue;
    const start = leave.from > from ? leave.from : from;
    const end = leave.to < to ? leave.to : to;
    const request = { id: leave.id, type: leave.type.name, color: leave.type.color, away: Boolean(leave.type.away), approved, state: leave.state, from: leave.from, to: leave.to, days: leave.days, hours: Boolean(leave.hours), half: Boolean(leave.half) };
    for (let day = start; day <= end; day = nextDay(day)) {
      if (preferredLeave(days.get(day), request)) days.set(day, request);
    }
  }
  return days;
}

function nextDay(day) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * The status a day shows once Odoo time off is laid over it. Only approved
 * leave changes the status; a pending request is shown beside it.
 */
export function effectiveStatus(status, timeOff) {
  if (!timeOff?.approved) return status;
  if ((status === 'absent' || status === 'pending') && !partialLeave(timeOff)) return timeOff.away ? 'away' : 'leave';
  if ((status === 'late' || status === 'incomplete') && timeOff.away) return 'excused';
  return status;
}

/** Counts that read the reconciled statuses of a list of days. */
export function reconciledCounts(days) {
  const counts = { leaveDays: 0, awayDays: 0, excusedDays: 0, unexcusedAbsences: 0, pendingLeaveDays: 0 };
  for (const day of days) {
    if (day.effective === 'leave') counts.leaveDays += 1;
    else if (day.effective === 'away') counts.awayDays += 1;
    else if (day.effective === 'excused') counts.excusedDays += 1;
    else if (day.effective === 'absent') counts.unexcusedAbsences += 1;
    if (day.timeOff && !day.timeOff.approved) counts.pendingLeaveDays += 1;
  }
  return counts;
}

/* ── who a fingerprint code is ───────────────────────────────────── */

/**
 * code → person, for one organization. `hrCode` is the address of the HR
 * profile page (the HR file's code, or the Odoo-only code), `odooId` the key
 * into Odoo time off.
 */
async function directory(user, { refresh = false, timeOffTimeoutMs = 4000 } = {}) {
  const organizationId = organizationOf(user);
  const [state, index, timeOff] = await Promise.all([
    organizationState(organizationId),
    odooEmployeeIndex({ timeoutMs: timeOffTimeoutMs, refresh }),
    odooTimeOff({ timeoutMs: timeOffTimeoutMs, refresh }),
  ]);
  const profiles = [...state.profiles.values()];
  const resolver = odooResolver(profiles, index);
  const byComparable = new Map();
  for (const profile of profiles) byComparable.set(comparableCode(profile.employeeCode), profile);
  const cacheByCode = new Map();
  const records = (code) => {
    const profile = byComparable.get(comparableCode(code)) ?? null;
    const odoo = profile ? resolver.odooFor(profile.employeeCode) : index ? odooEmployeeByKey(String(code), index) : null;
    return { profile, odoo };
  };
  const person = (code) => {
    const key = comparableCode(code);
    if (cacheByCode.has(key)) return cacheByCode.get(key);
    const { profile, odoo } = records(code);
    const hrCode = profile?.employeeCode ?? (odoo ? resolver.codeFor(odoo.id) : null);
    const place = profile || odoo ? peopleOrganization(profile ?? {}, odoo, index) : null;
    const result = {
      hrCode,
      inHrFile: Boolean(profile),
      odooId: odoo?.id ?? null,
      nameArabic: profile?.nameArabic ?? '',
      nameEnglish: odoo?.name || profile?.nameEnglish || '',
      department: place?.department ?? '',
      sector: place?.sector ?? '',
      organizationSource: place?.organizationSource ?? 'device',
      title: String(odoo?.job_title || (Array.isArray(odoo?.job_id) ? odoo.job_id[1] : '') || profile?.title || ''),
      photoUrl: hrCode && odoo && knownPhoto(odoo.id) !== false ? photoUrlFor(hrCode) : null,
      linkedUserId: profile?.linkedUserId ?? null,
    };
    cacheByCode.set(key, result);
    return result;
  };
  const policy = (row) => {
    const { profile, odoo } = records(row.code);
    return policyFor(row.department, profile ?? {}, row, odoo ?? {});
  };
  return { profiles, resolver, index, timeOff, person, policy };
}

function rights(user) {
  return {
    people: can(user, PERMISSIONS.HR_VIEW),
    personnel: can(user, PERMISSIONS.HR_PERSONNEL_VIEW),
  };
}

/** Company-wide attendance is for HR and Personnel viewers. */
function requireWide(user) {
  const r = rights(user);
  if (!r.people && !r.personnel) throw forbidden(PERMISSIONS.HR_VIEW);
}

/**
 * Adds the HR person to anything carrying a fingerprint `code`, and puts them
 * in their Odoo department (HR file when Odoo has none, the device's last).
 */
export function withPerson(item, person) {
  if (!item || typeof item !== 'object' || item.code === undefined) return item;
  const who = person(item.code);
  const deviceDepartment = String(item.department ?? '');
  return {
    ...item,
    hr: who,
    department: who.department || deviceDepartment,
    sector: who.sector || '',
    deviceDepartment,
    ...(item.title !== undefined || who.title ? { title: who.title || String(item.title ?? '') } : {}),
  };
}

const PRESENT_TODAY = ['ontime', 'present', 'late', 'incomplete', 'in', 'excused'];
const EXPECTED_TODAY = [...PRESENT_TODAY, 'absent', 'pending'];
const ratio = (part, whole) => (whole ? part / whole : null);
const mean = (values) => {
  const kept = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  return kept.length ? kept.reduce((sum, value) => sum + value, 0) / kept.length : null;
};
const sum = (rows, key) => rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);

/**
 * The service's departments report, regrouped by the department each member
 * has after `withPerson` (Odoo's). Every figure is re-added from the members'
 * own summaries and strips after approved time off has been applied.
 */
export function regroupDepartments(serviceDepartments, settings = {}) {
  const departments = serviceDepartments ?? [];
  const workDays = [...new Set(departments.flatMap((department) => (department.daily ?? []).map((point) => point.date)))].sort();
  const groups = new Map();
  for (const member of departments.flatMap((department) => department.members ?? [])) {
    const key = member.department || '';
    groups.set(key, [...(groups.get(key) ?? []), member]);
  }
  const grace = Number(settings.grace_minutes) || 0;
  const result = [...groups].map(([name, members]) => {
    const expected = members.reduce((total, member) => total + (member.adjusted_expected_days ?? member.expected_days ?? 0), 0);
    const present = sum(members, 'present_days');
    const late = sum(members, 'late_days');
    const judged = sum(members, 'judged_days');
    const todayCount = (statuses) => members.filter((member) => statuses.includes(member.today)).length;
    const byDay = members.map((member) => new Map(member.strip ?? []));
    const daily = workDays.map((date) => {
      const statuses = byDay.map((days) => days.get(date)).filter(Boolean);
      const dayExpected = statuses.filter((status) => EXPECTED_TODAY.includes(status)).length;
      const dayPresent = statuses.filter((status) => PRESENT_TODAY.includes(status)).length;
      return { date, rate: ratio(dayPresent, dayExpected), present: dayPresent, expected: dayExpected, late: statuses.filter((status) => status === 'late').length, absent: statuses.filter((status) => status === 'absent').length };
    });
    const teams = new Map();
    for (const member of members) teams.set(member.team || '', (teams.get(member.team || '') ?? 0) + 1);
    const schedules = new Set(members.map((member) => member.effective_schedule || 'fixed'));
    const flexible = schedules.size === 1 && schedules.has('flexible');
    const starts = new Set(members.filter((member) => member.effective_schedule === 'fixed').map((member) => member.shift_start_minute).filter((value) => typeof value === 'number'));
    const sectors = new Map();
    for (const member of members) if (member.sector) sectors.set(member.sector, (sectors.get(member.sector) ?? 0) + 1);
    return {
      name,
      sector: [...sectors].sort((left, right) => right[1] - left[1])[0]?.[0] ?? '',
      employees: members.length,
      schedule: flexible ? 'flexible' : 'fixed',
      late_after: !flexible && starts.size === 1 ? [...starts][0] + grace : null,
      attendance_rate: ratio(present, expected),
      punctuality: ratio(judged - late, judged),
      present_days: present,
      expected_days: expected,
      late_days: late,
      absent_days: members.reduce((total, member) => total + (member.unexcusedAbsences ?? member.absent_days ?? 0), 0),
      late_minutes: sum(members, 'late_minutes'),
      avg_arrival: mean(members.map((member) => member.avg_arrival)),
      avg_hours: mean(members.map((member) => member.avg_hours)),
      overtime_hours: sum(members, 'overtime_hours'),
      today: {
        here: todayCount(PRESENT_TODAY),
        late: todayCount(['late']),
        missing: todayCount(['absent', 'pending']),
        in_office: members.filter((member) => member.in_office).length,
      },
      teams: [...teams].sort((left, right) => right[1] - left[1]),
      daily,
      members,
    };
  });
  result.sort((left, right) => Number(left.name === '') - Number(right.name === '') || right.employees - left.employees || left.name.localeCompare(right.name));
  return result;
}

/** Today's approved leave per Odoo id, for the "absent but on leave" split. */
function leaveToday(timeOff, today) {
  const map = new Map();
  for (const leave of attendanceLeaves(timeOff)) {
    if (leave.state !== 'validate' || !leave.from || !leave.to || leave.from > today || leave.to < today) continue;
    const request = { type: leave.type.name, color: leave.type.color, away: Boolean(leave.type.away), approved: true, from: leave.from, to: leave.to, days: leave.days, hours: Boolean(leave.hours), half: Boolean(leave.half) };
    if (preferredLeave(map.get(leave.odooEmployeeId), request)) map.set(leave.odooEmployeeId, request);
  }
  return map;
}

function fullDayLeaveOn(timeOff, odooId, day) {
  const leave = leaveToday(timeOff, day).get(odooId);
  return leave && !partialLeave(leave) ? leave : null;
}

function stripWithLeave(strip, odooId, timeOff) {
  if (!Array.isArray(strip) || !strip.length) return [];
  const leaves = leavesByDay(attendanceLeaves(timeOff), odooId, strip[0][0], strip.at(-1)[0]);
  return strip.map(([day, status]) => {
    const off = leaves.get(day) ?? null;
    return { date: day, status, effective: effectiveStatus(status, off), timeOff: off };
  });
}

const excusedAbsence = (day) => day.status === 'absent' && (day.effective === 'leave' || day.effective === 'away');

function adjustedAttendance(row, days) {
  const removed = days.filter(excusedAbsence).length;
  const expected = Math.max(0, (row.expected_days ?? 0) - removed);
  return {
    ...reconciledCounts(days),
    unexcusedAbsences: Math.max(0, (row.absent_days ?? days.filter((day) => day.status === 'absent').length) - removed),
    adjusted_expected_days: expected,
    adjusted_attendance_rate: removed ? ratio(row.present_days ?? 0, expected) : row.attendance_rate ?? null,
  };
}

const STRIP_DAYS = 62; // The fingerprint service caps each employee strip at 62 days.

function stripRanges(from, to) {
  const ranges = [];
  if (!isIsoDate(from) || !isIsoDate(to)) return ranges;
  for (let start = from; start <= to;) {
    const end = addCalendarDays(start, STRIP_DAYS - 1);
    ranges.push({ from: start, to: end < to ? end : to });
    start = addCalendarDays(end, 1);
  }
  return ranges;
}

function canAdjust(timeOff, { from, to }) {
  return attendanceLeaves(timeOff).some((leave) => leave.state === 'validate' && !partialLeave(leave) && leave.from <= to && leave.to >= from);
}

async function reportStrips(periods, range) {
  const strips = new Map();
  const windows = await Promise.all(periods.map((period) => upstream('/dashboard/api/employees', { ...period, site: range.site }, { refresh: range.refresh })));
  for (const window of windows) {
    for (const row of window?.employees ?? []) {
      if (!Array.isArray(row.strip)) continue;
      const entry = strips.get(row.code) ?? { points: [], employee: row };
      entry.points.push(...row.strip);
      strips.set(row.code, entry);
    }
  }
  return strips;
}

async function overviewCorrections(kpis, period, range, people) {
  if (!kpis || !canAdjust(people.timeOff, period)) return null;
  const strips = await reportStrips(stripRanges(period.from, period.to), range).catch(() => null);
  if (!strips?.size) return null;
  const byDay = new Map();
  const leaders = [];
  let removed = 0;
  for (const [code, { points, employee }] of strips) {
    const days = stripWithLeave(points, people.person(code).odooId, people.timeOff);
    const covered = days.filter(excusedAbsence).length;
    removed += covered;
    const value = days.filter((day) => day.effective === 'absent').length;
    const expected = value + days.filter((day) => PRESENT_TODAY.includes(day.effective)).length;
    if (value && expected >= 3 && employee.active) leaders.push({ code, name: employee.name, department: employee.department, value });
    for (const day of days) {
      if (!excusedAbsence(day) && !(day.status === 'pending' && ['leave', 'away'].includes(day.effective))) continue;
      const counts = byDay.get(day.date) ?? { absent: 0, pending: 0 };
      counts[day.status] += 1;
      byDay.set(day.date, counts);
    }
  }
  const absent = Math.max(0, kpis.absent_days - removed);
  leaders.sort((left, right) => right.value - left.value);
  return {
    byDay,
    leaders: leaders.slice(0, 5).map((row) => withPerson(row, people.person)),
    kpis: { ...kpis, absent_days: absent, attendance_rate: ratio(kpis.present_days, kpis.present_days + absent) },
  };
}

function adjustedPoint(point, counts) {
  if (!point || !counts || (!counts.absent && !counts.pending)) return point;
  const absent = Math.max(0, point.absent - counts.absent);
  const pending = Math.max(0, point.pending - counts.pending);
  const expected = Math.max(0, point.expected - (point.absent - absent) - (point.pending - pending));
  return { ...point, absent, pending, expected, rate: ratio(point.present, expected) };
}

async function attendanceMembers(rows, period, range, people) {
  const periods = stripRanges(period?.from, period?.to);
  const earlier = periods.length > 1
    ? await reportStrips(periods, range).catch(() => new Map())
    : new Map();
  return rows.map((row) => {
    const enriched = withPerson(row, people.person);
    const odooId = enriched.hr?.odooId;
    const days = stripWithLeave(earlier.get(row.code)?.points ?? row.strip, odooId, people.timeOff);
    const todayOff = row.today && isIsoDate(period?.today)
      ? leavesByDay(attendanceLeaves(people.timeOff), odooId, period.today, period.today).get(period.today)
      : null;
    return {
      ...enriched,
      strip: days.map((day) => [day.date, day.effective]),
      ...adjustedAttendance(row, days),
      today: effectiveStatus(row.today, todayOff),
      ...policyPreview(row, period, people, enriched.hr),
    };
  });
}

async function coverReportDates(people, from, to) {
  if (isIsoDate(from) && isIsoDate(to)) people.timeOff = await attendanceTimeOff(people.timeOff, from, to);
}

/** The list can preview arrivals, rest and approved leave. Complete workday
 * assessments use the individual punch history from the profile endpoint. */
function policyPreview(row, range, people, hr) {
  const policy = people.policy(row);
  const date = range?.today;
  if (!isIsoDate(date) || !row.today) return { policy };
  const preview = evaluateAttendance({
    days: [{ date, status: row.today, type: row.today, first: row.today_first }],
    range: { today: date, to: date },
    policy,
    timeOff: people.timeOff,
    odooId: hr?.odooId,
  });
  return { policy, todayPolicy: preview.days[0].policy };
}

/* ── readers ──────────────────────────────────────────────────────── */

const off = () => ({ connected: false });

/** Today, the range figures, the live feed, devices: the attendance home. */
export async function attendanceOverview(user, range = {}) {
  requireWide(user);
  if (!attendanceConfigured()) return off();
  const [data, people] = await Promise.all([upstream('/dashboard/api/overview', range, { refresh: range.refresh }), directory(user, range)]);
  const snapshotDay = data?.range?.snapshot ?? data?.range?.today ?? localDay();
  const period = data?.range ?? {};
  const length = (Date.parse(period.to) - Date.parse(period.from)) / 86400000 + 1;
  const previousPeriod = data?.previous && isIsoDate(period.from) && isIsoDate(period.to) && length > 0
    ? { from: addCalendarDays(period.from, -length), to: addCalendarDays(period.from, -1) }
    : null;
  await coverReportDates(people, previousPeriod?.from ?? period.from, period.to);
  const { person, timeOff } = people;
  const onLeave = leaveToday(timeOff, snapshotDay);
  const timeOffConnected = Boolean(people.index && timeOff && !timeOff.refreshError && !timeOff.attendanceTruncated);
  const requests = new Map();
  for (const request of attendanceLeaves(timeOff)) {
    if (!PENDING_STATES.has(request.state) || !request.from || !request.to || request.from > snapshotDay || request.to < snapshotDay) continue;
    const current = requests.get(request.odooEmployeeId);
    if (!current || (partialLeave(current) && !partialLeave(request))) requests.set(request.odooEmployeeId, request);
  }
  const [current, previous] = await Promise.all([
    overviewCorrections(data?.kpis, period, range, people),
    previousPeriod ? overviewCorrections(data.previous, previousPeriod, range, people) : null,
  ]);
  const groups = {};
  for (const [status, rows] of Object.entries(data?.snapshot?.people ?? {})) {
    groups[status] = (rows ?? []).map((row) => {
      const enriched = withPerson(row, person);
      const leave = enriched.hr?.odooId !== null ? onLeave.get(enriched.hr?.odooId) ?? null : null;
      const preview = snapshotDay === data?.range?.today
        ? policyPreview({ ...row, today: status, today_first: row.first }, data.range, people, enriched.hr)
        : {};
      const pending = requests.get(enriched.hr?.odooId);
      const leaveCheck = enriched.hr?.odooId == null ? 'unlinked' : timeOffConnected ? 'verified' : 'unavailable';
      return {
        ...enriched, ...preview, timeOff: leave, leaveCheck,
        pendingTimeOff: pending ? { type: pending.type.name, state: pending.state, partial: Boolean(partialLeave(pending)) } : null,
        effective: effectiveStatus(status, leave),
      };
    });
  }
  // The service calls a one-punch day "in" whatever the time; someone who is in
  // but arrived after shift start + grace is late today, and stays marked in.
  const lateIn = (groups.in ?? []).filter((row) => Number(row.late) > 0).map((row) => ({ ...row, effective: 'late' }));
  if (lateIn.length) {
    groups.in = groups.in.filter((row) => !(Number(row.late) > 0));
    groups.late = [...(groups.late ?? []), ...lateIn];
  }
  // Absent (or not yet in) people who are on approved leave move to their own lists.
  const regrouped = { ...groups, leave: [], away: [] };
  for (const status of ['absent', 'pending']) {
    regrouped[status] = (groups[status] ?? []).filter((row) => row.effective === status);
    for (const row of groups[status] ?? []) if (row.effective === 'leave' || row.effective === 'away') regrouped[row.effective].push(row);
  }
  const leaders = Object.fromEntries(Object.entries(data?.leaders ?? {}).map(([key, rows]) => [key, (rows ?? []).map((row) => withPerson(row, person))]));
  if (current) leaders.absent = current.leaders;
  const snapshotCounts = Object.fromEntries(['absent', 'pending'].map((status) => [status, (groups[status]?.length ?? 0) - regrouped[status].length]));
  return {
    connected: true,
    ...data,
    ...(current ? { kpis: current.kpis, daily: (data.daily ?? []).map((point) => adjustedPoint(point, current.byDay.get(point.date))) } : {}),
    ...(previous ? { previous: previous.kpis } : {}),
    snapshot: { ...(data?.snapshot ?? {}), day: adjustedPoint(data?.snapshot?.day, snapshotCounts), people: regrouped },
    leaders,
    feed: (data?.feed ?? []).map((row) => withPerson(row, person)),
    timeOff: { connected: timeOffConnected },
  };
}

/**
 * Today's punches for the system itself (the agent's daily check-in), not for
 * a person: no permission check, and only what the check-in needs — the
 * fingerprint code, the first and last punch of the day ("HH:MM:SS", Cairo
 * time, as the service reports them) and whether they are in the office now.
 * `null` when the service is not configured or not reachable.
 */
export async function punchesToday({ refresh = false } = {}) {
  if (!attendanceConfigured()) return null;
  let data;
  try {
    data = await upstream('/dashboard/api/overview', {}, { refresh });
  } catch {
    return null;
  }
  const day = data?.range?.snapshot ?? data?.range?.today ?? localDay();
  const people = [];
  for (const [status, rows] of Object.entries(data?.snapshot?.people ?? {})) {
    if (status === 'absent' || status === 'pending') continue;
    for (const row of rows ?? []) {
      if (!row?.code || !/^\d{1,2}:\d{2}(:\d{2})?$/.test(String(row.first ?? ''))) continue;
      people.push({
        code: String(row.code),
        name: String(row.name ?? ''),
        first: String(row.first),
        last: /^\d{1,2}:\d{2}(:\d{2})?$/.test(String(row.last ?? '')) ? String(row.last) : null,
        inOffice: row.in_office === true,
        status,
      });
    }
  }
  return { day, people };
}

/**
 * Days at work per fingerprint code over a range, for the system itself (the
 * sales KPI divides talk time by them), not for a person: no permission check,
 * and only the code, name, job title, department and the count. A day counts
 * when the service judged the person at work (`PRESENT_STATUSES`), today's
 * one-punch "in" included. `null` when the service is not configured.
 */
export async function presenceByCode(range) {
  if (!attendanceConfigured()) return null;
  const data = await upstream('/dashboard/api/employees', range);
  return (data?.employees ?? []).map((row) => ({
    code: comparableCode(row.code),
    name: String(row.name ?? ''),
    title: String(row.title ?? ''),
    department: String(row.department ?? ''),
    active: row.active !== false,
    presentDays: (Array.isArray(row.strip) ? row.strip : []).filter(([, status]) => PRESENT_STATUSES.has(status)).length,
  }));
}

/** Every tracked employee in the range, with their strip reconciled against time off. */
export async function attendanceEmployees(user, range = {}) {
  requireWide(user);
  if (!attendanceConfigured()) return off();
  const [data, people] = await Promise.all([upstream('/dashboard/api/employees', range, { refresh: range.refresh }), directory(user, range)]);
  await coverReportDates(people, data?.range?.from, data?.range?.to);
  const { person, timeOff } = people;
  const employees = await attendanceMembers(data?.employees ?? [], data?.range, range, people);
  const departments = [...new Set(employees.map((row) => row.department).filter(Boolean))].sort((left, right) => left.localeCompare(right));
  return { connected: true, ...data, employees, departments, excluded: (data?.excluded ?? []).map((row) => withPerson(row, person)), timeOff: { connected: Boolean(timeOff) } };
}

/** One entry per department with members and a daily series. */
export async function attendanceDepartments(user, range = {}) {
  requireWide(user);
  if (!attendanceConfigured()) return off();
  const [data, people] = await Promise.all([upstream('/dashboard/api/departments', range, { refresh: range.refresh }), directory(user, range)]);
  await coverReportDates(people, data?.range?.from, data?.range?.to);
  const source = data?.departments ?? [];
  const members = await attendanceMembers(source.flatMap((department) => department.members ?? []), data?.range, range, people);
  const placed = [{ members, daily: source.flatMap((department) => department.daily ?? []) }];
  const departments = regroupDepartments(placed, data?.settings).map((department) => ({
    ...department,
    policy: policyFor(department.name),
  }));
  return { connected: true, ...data, departments };
}

/**
 * The fingerprint code for an HR address: the HR file's code itself, or the
 * registration number of someone only Odoo has. `o<id>` people have none.
 */
function fingerprintCode(code, people) {
  const text = String(code ?? '').trim();
  const profile = people.profiles.find((item) => item.employeeCode === text) ?? null;
  if (profile) return comparableCode(profile.employeeCode);
  const odoo = people.index ? odooEmployeeByKey(text, people.index) : null;
  const registration = String(odoo?.registration_number ?? '').trim();
  if (registration) return comparableCode(registration);
  return /^o\d+$/i.test(text) ? null : comparableCode(text);
}

/** Who may read one person's attendance: HR, Personnel, the person, their manager tree. */
function mayRead(user, code, people) {
  const r = rights(user);
  if (r.people || r.personnel) return true;
  const profile = people.profiles.find((item) => item.employeeCode === String(code)) ?? null;
  if (profile && profile.linkedUserId === user.id) return true;
  if (!people.index) return false;
  return Boolean(teamReach(user, people.profiles, people.resolver, people.index)?.codes.has(String(code)));
}

/**
 * One person's days in the range: every day with its punches, the time off
 * covering it and the status that leaves, plus the summary with leave days
 * taken out of absence.
 */
export async function employeeAttendance(user, code, range = {}) {
  return employeeAttendanceFor(user, code, range, await directory(user, range));
}

async function employeeAttendanceFor(user, code, range, people) {
  if (!mayRead(user, code, people)) throw forbidden(PERMISSIONS.HR_VIEW);
  if (!attendanceConfigured()) return off();
  const fingerprint = fingerprintCode(code, people);
  if (!fingerprint || !CODE.test(fingerprint)) return { connected: true, found: false, fingerprintCode: null, policy: people.policy({ code }) };
  const data = await upstream(`/dashboard/api/employees/${encodeURIComponent(fingerprint)}`, range, { refresh: range.refresh });
  if (!data) return { connected: true, found: false, fingerprintCode: fingerprint, policy: people.policy({ code }) };
  const who = people.person(fingerprint);
  const rangeFrom = data.range?.from ?? range.from ?? localDay();
  const rangeTo = data.range?.to ?? range.to ?? localDay();
  const timeOff = await attendanceTimeOff(people.timeOff, rangeFrom, rangeTo);
  const leaves = leavesByDay(attendanceLeaves(timeOff), who.odooId, rangeFrom, rangeTo);
  const days = (data.days ?? []).map((day) => {
    const timeOff = leaves.get(day.date) ?? null;
    return { ...day, timeOff, effective: effectiveStatus(day.status, timeOff) };
  });
  // Attendance rate with approved leave and away days taken out of the expected days.
  const summary = data.employee ?? {};
  const policy = people.policy({ ...summary, code: fingerprint });
  const policyRange = {
    to: rangeTo,
    today: data.range?.today ?? localDay(),
    syncedThrough: String(data.range?.data_until ?? '').replace(' ', 'T'),
  };
  let boundaryDay;
  let boundaryMissing = false;
  // A checkout between midnight and 04:00 belongs to the preceding workday,
  // even when the user ended the report on that day.
  if (policy.plan && !policy.exempt && isIsoDate(rangeTo) && rangeTo < policyRange.today && days.at(-1)?.date === rangeTo) {
    const next = addCalendarDays(rangeTo, 1);
    boundaryMissing = true;
    if (policyRange.syncedThrough >= `${next}T04:00`) {
      const continuation = await upstream(`/dashboard/api/employees/${encodeURIComponent(fingerprint)}`, { from: next, to: next, site: range.site }, { refresh: range.refresh })
        .catch(() => null);
      boundaryDay = continuation?.days?.find((day) => day.date === next);
      boundaryMissing = !boundaryDay;
    }
  }
  const compliance = evaluateAttendance({ days, policy, boundaryDay, boundaryMissing, range: policyRange, timeOff, odooId: who.odooId });
  const today = days.find((day) => day.date === data.range?.today) ?? null;
  return {
    connected: true,
    found: true,
    fingerprintCode: fingerprint,
    hr: who,
    range: data.range,
    settings: data.settings,
    shift: data.shift,
    policy,
    compliance: compliance.counts,
    employee: {
      ...summary,
      ...adjustedAttendance(summary, days),
    },
    today: today ? { date: today.date, status: today.status, effective: today.effective, first: today.first, last: today.last, worked: today.worked, late: today.late, punches: today.punches, timeOff: today.timeOff, inOffice: Boolean(summary.in_office), policy: compliance.days.find((day) => day.date === today.date)?.policy } : null,
    days: compliance.days,
    devices: data.devices ?? [],
    weekdayArrival: data.weekday_arrival ?? [],
    timeOff: { connected: Boolean(timeOff) },
  };
}

/** Leave balances for one Odoo person, from Odoo allocations, by type. */
function balancesFor(timeOff, odooId) {
  if (!timeOff || odooId === null || odooId === undefined) return [];
  const byType = new Map();
  for (const allocation of timeOff.allocations ?? []) {
    if (allocation.odooEmployeeId !== odooId || allocation.state !== 'validate') continue;
    const key = allocation.type.name || String(allocation.type.id);
    const current = byType.get(key) ?? { type: allocation.type.name, allocated: 0, taken: 0, remaining: 0 };
    current.allocated += allocation.days;
    current.taken += allocation.taken;
    current.remaining = Math.round((current.allocated - current.taken) * 100) / 100;
    byType.set(key, current);
  }
  return [...byType.values()];
}

/**
 * Everything a chat assistant needs to answer "tell me about X": who they
 * are, today at the fingerprint device, the month's attendance with leave
 * laid over it, leave balances and requests. Pay, bank and identity numbers
 * are left out on purpose; they stay on the full profile endpoints.
 */
export async function employeeSnapshot(user, code, range = {}) {
  const people = await directory(user, range);
  if (!mayRead(user, code, people)) throw forbidden(PERMISSIONS.HR_VIEW);
  const profile = people.profiles.find((item) => item.employeeCode === String(code)) ?? null;
  const odooRow = profile ? people.resolver.odooFor(profile.employeeCode) : people.index ? odooEmployeeByKey(String(code), people.index) : null;
  if (!profile && !odooRow) throw new HRError('hr_employee_not_found', 404);
  const odooPublic = odooRow ? people.resolver.publicFor(odooRow) : null;
  const odooId = odooRow?.id ?? null;
  const today = localDay();
  const reportDay = isIsoDate(range.reportDay) ? range.reportDay : today;
  const [attendance, reportTimeOff] = await Promise.all([
    employeeAttendanceFor(user, code, range, people).catch((error) => ({ connected: false, error: error?.code ?? 'attendance_unavailable' })),
    attendanceTimeOff(people.timeOff, reportDay < today ? reportDay : today, reportDay > today ? reportDay : today),
  ]);
  const reportRequest = leavesByDay(attendanceLeaves(reportTimeOff), odooId, reportDay, reportDay).get(reportDay);
  const requests = (people.timeOff?.leaves ?? [])
    .filter((leave) => leave.odooEmployeeId === odooId)
    .map((leave) => ({ type: leave.type.name, away: leave.type.away, from: leave.from, to: leave.to, days: leave.days, state: leave.state, partial: Boolean(partialLeave(leave)) }));
  const absences = attendance?.found ? attendance.days.filter((day) => day.effective === 'absent').map((day) => day.date) : [];
  const lateDays = attendance?.found ? attendance.days.filter((day) => day.effective === 'late').map((day) => ({ date: day.date, first: day.first, lateMinutes: Math.round(day.late) })) : [];
  const summary = attendance?.found ? attendance.employee : null;
  return {
    employeeCode: profile?.employeeCode ?? (odooRow ? people.resolver.codeFor(odooRow.id) : String(code)),
    profileUrl: `/hr/people/${encodeURIComponent(profile?.employeeCode ?? String(code))}`,
    name: { arabic: profile?.nameArabic ?? '', english: profile?.nameEnglish || odooPublic?.name || '' },
    job: {
      title: profile?.title || odooPublic?.jobTitle || '',
      department: profile?.department || odooPublic?.department || '',
      sector: profile?.sector ?? '',
      manager: profile?.directManager || odooPublic?.manager?.name || '',
      hiringDate: profile?.hiringDate ?? odooPublic?.since ?? null,
      status: profile?.status ?? (odooRow?.active ? 'active' : 'unknown'),
      workEmail: profile?.companyEmail || odooPublic?.workEmail || '',
      workLocation: odooPublic?.workLocation ?? '',
      inHrFile: Boolean(profile),
      inOdoo: Boolean(odooRow),
    },
    attendance: attendance?.found
      ? {
          period: { from: attendance.range?.from, to: attendance.range?.to, dataUntil: attendance.range?.data_until },
          shift: summary.shift,
          schedule: summary.effective_schedule,
          today: attendance.today,
          policy: attendance.policy,
          compliance: attendance.compliance,
          lastPunch: summary.last_seen,
          inOfficeNow: Boolean(summary.in_office),
          expectedDays: summary.adjusted_expected_days,
          presentDays: summary.present_days,
          absentDays: summary.unexcusedAbsences,
          unexcusedAbsences: summary.unexcusedAbsences,
          leaveDays: summary.leaveDays,
          awayDays: summary.awayDays,
          lateDays: summary.late_days,
          excusedDays: summary.excusedDays,
          earlyLeaveDays: summary.early_days,
          missingPunchDays: summary.incomplete_days,
          attendanceRate: summary.adjusted_attendance_rate,
          attendanceRateWithoutLeave: summary.adjusted_attendance_rate,
          punctuality: summary.punctuality,
          score: summary.score,
          averageArrivalMinute: summary.avg_arrival,
          averageDepartureMinute: summary.avg_departure,
          averageHours: summary.avg_hours,
          totalHours: summary.total_hours,
          overtimeHours: summary.overtime_hours,
          lateMinutes: summary.late_minutes,
          absences,
          lateDaysList: lateDays,
        }
      : { connected: attendance?.connected ?? false, found: false, note: attendance?.connected ? 'No fingerprint record for this code.' : 'Attendance service not connected.' },
    timeOff: {
      connected: Boolean(odooId && reportTimeOff && !reportTimeOff.refreshError && !reportTimeOff.attendanceTruncated),
      workbook: profile?.leave ? { availableNow: profile.leave.availableNow ?? null, annualUsed: profile.leave.annualUsed ?? null, sickRemaining: profile.leave.sickRemaining ?? null } : null,
      balances: balancesFor(people.timeOff, odooId),
      onLeaveToday: fullDayLeaveOn(reportTimeOff, odooId, today),
      reportDay,
      onReportDay: reportRequest ? { ...reportRequest, partial: Boolean(partialLeave(reportRequest)) } : null,
      upcoming: requests.filter((leave) => leave.state === 'validate' && leave.from > today),
      pending: requests.filter((leave) => PENDING_STATES.has(leave.state)),
      takenThisYear: requests.filter((leave) => leave.state === 'validate' && leave.to <= today),
    },
    notes: [
      'Minutes are minutes after midnight, Cairo time.',
      'Attendance rate without leave takes approved Odoo leave and away days out of the expected days.',
      'Pay, bank and identity numbers are not part of this summary.',
    ],
  };
}

/**
 * Find people by code, Arabic or English name, or e-mail — for chat lookups.
 *
 * Every name a person is known by is gathered under their code first — the HR
 * file's Arabic and English names, Odoo's name and work e-mail, and the name on
 * the fingerprint devices — then matched with shared/personMatch.js, which
 * forgives spacing («عبد الله»/«عبدالله»), ة/ه and ى/ي, Latin spellings
 * (Mohamed/Mohammed, Atia/Attia) and Arabic typed for an English-only name.
 */
export async function searchPeople(user, query, limit = 8) {
  const text = String(query ?? '').trim();
  if (!text) return { matches: [] };
  const r = rights(user);
  const wide = r.people || r.personnel;
  const [people, roster] = await Promise.all([directory(user), wide ? fingerprintRoster() : []]);
  const team = wide || !people.index ? null : teamReach(user, people.profiles, people.resolver, people.index);
  const allowed = (code, profile) => wide || (profile && profile.linkedUserId === user.id) || Boolean(team?.codes.has(code));

  const byKey = new Map(); // comparableCode -> { code, profile, names, extra }
  const add = (code, profile, names, extra) => {
    if (!code) return;
    const key = comparableCode(code);
    const entry = byKey.get(key);
    if (entry) entry.names.push(...names);
    else byKey.set(key, { code, profile, names: [...names], extra });
  };
  for (const profile of people.profiles) {
    const odoo = people.resolver.odooFor(profile.employeeCode);
    add(profile.employeeCode, profile, [profile.nameArabic, profile.nameEnglish, profile.companyEmail, odoo?.name, odoo?.work_email], {
      nameArabic: profile.nameArabic, nameEnglish: profile.nameEnglish || odoo?.name || '', title: profile.title, department: profile.department, status: profile.status, source: 'hr', linkedUserId: profile.linkedUserId ?? null,
    });
  }
  for (const row of people.resolver.odooOnly ?? []) {
    const odoo = people.resolver.publicFor(row);
    add(people.resolver.codeFor(row.id), null, [odoo.name, odoo.workEmail], { nameArabic: '', nameEnglish: odoo.name, title: odoo.jobTitle, department: odoo.department, status: 'active', source: 'odoo' });
  }
  // The fingerprint devices know some people by a name HR spells differently, and a few only by theirs.
  for (const row of roster) {
    if (row?.code === undefined || !row.name) continue;
    const key = comparableCode(row.code);
    if (byKey.has(key)) byKey.get(key).names.push(row.name);
    else {
      const hrCode = people.person(row.code).hrCode;
      if (hrCode && byKey.has(comparableCode(hrCode))) byKey.get(comparableCode(hrCode)).names.push(row.name);
      else add(String(row.code), null, [row.name], { ...(/[\u0600-\u06ff]/.test(row.name) ? { nameArabic: row.name, nameEnglish: '' } : { nameArabic: '', nameEnglish: row.name }), title: '', department: row.department ?? '', status: 'active', source: 'fingerprint' });
    }
  }

  const candidates = [...byKey.values()].filter(({ code, profile }) => allowed(code, profile));
  const exactCode = candidates.filter(({ code }) => comparableCode(code) === comparableCode(text));
  const scored = exactCode.length
    ? exactCode.map(({ code, extra }) => ({ score: 100, employeeCode: code, ...extra }))
    : matchPeople(text, candidates.map((entry) => ({ id: entry.code, names: entry.names.filter(Boolean), entry }))).matches
        .map((match) => ({ score: searchScore(match, text), employeeCode: match.entry.code, ...match.entry.extra }));
  scored.sort((left, right) => right.score - left.score || String(left.nameEnglish).localeCompare(String(right.nameEnglish)));
  return { matches: scored.slice(0, Math.max(1, Math.min(25, Number(limit) || 8))) };
}

/**
 * matchPeople's ranking on the 0–100 scale callers read: 100 a code or
 * e-mail, 90–95 every word exact, 80–89 every word a spelling of the name,
 * under 70 only prefixes (a suggestion, never taken as the person).
 */
function searchScore(match, text) {
  if (match.score >= 100) return 100;
  const typed = Math.max(1, normalizePersonName(text).split(' ').filter(Boolean).length);
  const perWord = Math.min(3, (match.score - (match.firstNameHit ? 0.5 : 0) - (match.leadingHit ? 0.25 : 0)) / typed);
  if (!match.strong) return Math.round(50 + 6 * perWord);
  // The name typed opens theirs (first and father's name, in order): above someone who only has both words somewhere.
  return Math.round(74 + 5 * perWord + (match.firstNameHit ? 5 : 0) + (match.leadingHit ? 3 : 0));
}

/** The fingerprint service's people (code, name, department); empty when it is off or slow. */
async function fingerprintRoster() {
  if (!attendanceConfigured()) return [];
  let timer;
  try {
    const data = await Promise.race([
      upstream('/dashboard/api/employees', {}),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), 5000); }),
    ]);
    return [...(data?.employees ?? []), ...(data?.excluded ?? [])];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export const __test = { reset: () => { cache.clear(); inflight.clear(); }, fingerprintCode, rangeQuery };
