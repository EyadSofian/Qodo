/**
 * The team's day from the daily check-ins — one function behind both the
 * manager screen (/checkins, server/routes/checkins.js) and the agent's
 * team_checkins tool, so the rule of who sees whom lives in one place:
 *
 * - admins (and anyone with tasks.view_all) see everyone, optionally one
 *   department;
 * - team managers — people who assign or review their team's work
 *   (tasks.assign / tasks.review) — see their own department;
 * - everyone else sees nobody (every member can view team tasks, so that key
 *   says nothing about managing).
 *
 * People in scope with no check-in that day are listed too, with the reason
 * when it is knowable: their HR file is not linked to their account (so the
 * fingerprint cannot reach them), or they turned check-ins off.
 */

import { find } from '../store.js';
import { organizationState } from '../hrModule.js';
import { PERMISSIONS, can, hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import { DEPARTMENTS, getDepartment } from '../../shared/departments.js';
import { currentDay, getDay, getPrefs } from './checkins.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 'everyone' | 'department' | null */
export function teamReach(viewer) {
  if (!isActiveUser(viewer)) return null;
  if (viewer.role === 'admin' || can(viewer, PERMISSIONS.TASKS_VIEW_ALL)) return 'everyone';
  if (can(viewer, PERMISSIONS.TASKS_ASSIGN) || can(viewer, PERMISSIONS.TASKS_REVIEW)) return 'department';
  return null;
}

function item(entry, day) {
  return {
    id: entry.id,
    title: entry.title,
    kind: entry.kind ?? 'task',
    expected: entry.expected ?? 'finish',
    status: entry.status ?? 'planned',
    progress: entry.progress ?? null,
    todayGoal: entry.todayGoal ?? null,
    note: entry.note ?? null,
    blocker: entry.blocker ?? null,
    waitingOn: entry.waitingOn ?? null,
    nextStep: entry.nextStep ?? null,
    since: entry.startedOn && entry.startedOn !== day ? entry.startedOn : null,
    unplanned: Boolean(entry.unplanned),
  };
}

/**
 * One day of the viewer's team. Throws `forbidden` (status 403) for people who
 * manage nobody.
 */
export async function teamDay(viewer, { day, department, onlyBlocked = false } = {}) {
  const reach = teamReach(viewer);
  if (!reach) throw Object.assign(new Error('team check-ins are for admins and team managers only'), { status: 403, code: 'forbidden' });
  const date = DAY.test(String(day || '')) ? day : currentDay();
  const scopeDepartment = reach === 'everyone' ? (DEPARTMENTS.some((d) => d.id === department) ? department : null) : viewer.department ?? null;

  const organizationId = organizationOf(viewer);
  const people = (await find('users', (person) => organizationOf(person) === organizationId && isActiveUser(person) && !hrWorkspaceOnly(person))).filter(
    (person) => !scopeDepartment || person.department === scopeDepartment
  );
  const state = await organizationState(organizationId).catch(() => null);
  const linked = new Set(
    [...(state?.profiles?.values() ?? [])].filter((profile) => profile.linkedUserId && profile.employeeCode).map((profile) => profile.linkedUserId)
  );

  const rows = [];
  const missing = [];
  for (const person of people) {
    const doc = await getDay(person.id, date);
    const base = {
      id: person.id,
      name: person.name,
      title: person.title ?? '',
      departmentId: person.department ?? 'general',
      department: getDepartment(person.department)?.ar ?? person.department ?? '',
    };
    if (!doc) {
      const prefs = await getPrefs(person.id);
      missing.push({ ...base, reason: prefs.enabled === false ? 'opted_out' : linked.has(person.id) ? 'no_checkin' : 'not_linked' });
      continue;
    }
    const plan = (doc.plan ?? []).map((entry) => item(entry, date));
    const row = {
      ...base,
      state: doc.state,
      firstPunch: doc.firstPunch ? String(doc.firstPunch).slice(0, 5) : null,
      morningAt: doc.morning?.time ?? null,
      eveningAt: doc.evening?.time ?? null,
      summary: doc.summary ?? null,
      items: plan,
      counts: {
        done: plan.filter((entry) => entry.status === 'done').length,
        progress: plan.filter((entry) => entry.status === 'progress').length,
        blocked: plan.filter((entry) => entry.status === 'blocked').length,
        open: plan.filter((entry) => ['planned', 'not_started'].includes(entry.status)).length,
      },
    };
    if (onlyBlocked && !row.counts.blocked) continue;
    rows.push(row);
  }
  rows.sort((a, b) => b.counts.blocked - a.counts.blocked || a.name.localeCompare(b.name, 'ar'));
  missing.sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  return {
    day: date,
    today: currentDay(),
    reach,
    department: scopeDepartment,
    departments: reach === 'everyone' ? DEPARTMENTS.map((d) => ({ id: d.id, ar: d.ar, en: d.en })) : [],
    people: rows,
    missing,
    totals: {
      people: rows.length,
      waitingForPlan: rows.filter((row) => row.state === 'awaiting_plan' || row.state === 'morning_failed').length,
      closed: rows.filter((row) => row.state === 'closed').length,
      done: rows.reduce((sum, row) => sum + row.counts.done, 0),
      progress: rows.reduce((sum, row) => sum + row.counts.progress, 0),
      blocked: rows.reduce((sum, row) => sum + row.counts.blocked, 0),
      missing: missing.length,
      notLinked: missing.filter((row) => row.reason === 'not_linked').length,
    },
  };
}
