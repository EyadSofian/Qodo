/**
 * Team scoreboards (rules in shared/teamScoreboards.js).
 *
 * Who is on a team is Odoo's answer, read live: everyone active in the team's
 * Odoo department (and the departments under it) plus anyone who reports to the
 * team's manager. The manager is the department's Odoo manager, or — when Odoo
 * leaves that blank, as it does for Quality — the one person in the department
 * the others report to. Move someone in Odoo and they move here.
 *
 * Who may do what:
 *   HR (admin, hr.manage, hr.performance.review)   read and write every team
 *   hr.view                                         read every team
 *   the team's manager                              read and write their team
 *   anyone above the manager in Odoo's tree         read that team
 *
 * Stored: one `teamScoreboards` document per team, person (Odoo id) and month.
 */

import { getStore, find, findOne, createIfAbsent, now } from './store.js';
import { can, departmentKpiOnly, PERMISSIONS } from '../shared/permissions.js';
import { organizationOf } from '../shared/organization.js';
import { localDay } from '../shared/recruitment/sla.js';
import {
  PERFORMANCE_TEAMS,
  TEAM_SCOREBOARD_LIMITS,
  TEAM_SCOREBOARD_STATUSES,
  TeamScoreboardError,
  carriedItems,
  cleanTeamItems,
  performanceTeamById,
  scoreTeamScoreboard,
} from '../shared/teamScoreboards.js';
import { organizationState } from './hrModule.js';
import { odooEmployeeIndex } from './hr/odooPeople.js';
import { odooResolver } from './hr/odooHR.js';
import { ownOdooEmployee, teamOdooIds } from './hr/teamReach.js';

export { TeamScoreboardError };

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const normalise = (value) => String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const scoreboardId = (organizationId, teamId, odooId, month) => `team-scoreboard:${organizationId}:${teamId}:o${odooId}:${month}`;

/* ── the team, from Odoo ──────────────────────────────────────────── */

function departmentTree(departments, roots) {
  const ids = new Set(roots);
  let grew = true;
  while (grew) {
    grew = false;
    for (const department of departments.values()) {
      const parent = Array.isArray(department.parent_id) ? department.parent_id[0] : null;
      if (parent && ids.has(parent) && !ids.has(department.id)) {
        ids.add(department.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** `{ managerId, memberIds, departmentIds }` for one team, or null when Odoo does not have it. */
export function resolveTeamIds(team, index) {
  if (!index) return null;
  const departments = index.departments ?? new Map();
  const wanted = new Set(team.odooDepartments.map(normalise));
  const roots = [...departments.values()].filter((department) => department.active !== false && wanted.has(normalise(department.name))).map(({ id }) => id);
  if (!roots.length) return null;
  const departmentIds = departmentTree(departments, roots);
  const inDepartment = index.rows.filter((row) => row.active && Array.isArray(row.department_id) && departmentIds.has(row.department_id[0]));
  const inSet = new Set(inDepartment.map(({ id }) => id));

  let managerId = null;
  for (const id of roots) {
    const manager = departments.get(id)?.manager_id;
    const row = Array.isArray(manager) ? index.byId.get(manager[0]) : null;
    if (row?.active) {
      managerId = row.id;
      break;
    }
  }
  if (!managerId) {
    // Nobody is set as the department's manager: the top of the department is
    // whoever reports outside it; with several, the one with the most people under them.
    const tops = inDepartment.filter((row) => !(Array.isArray(row.parent_id) && inSet.has(row.parent_id[0])));
    const ranked = tops
      .map((row) => ({ row, below: [...teamOdooIds(index.rows, row.id)].filter((id) => inSet.has(id)).length }))
      .filter(({ below }) => below > 0)
      .sort((left, right) => right.below - left.below || left.row.id - right.row.id);
    managerId = ranked[0]?.row.id ?? null;
  }
  const memberIds = new Set(inSet);
  if (managerId) for (const id of teamOdooIds(index.rows, managerId)) memberIds.add(id);
  if (managerId) memberIds.delete(managerId);
  return { managerId, memberIds, departmentIds };
}

/** What this user may do with this team: `{ view, edit, as }`. */
export function teamAccess(user, ids, own, index) {
  if (user?.role === 'admin' || (!departmentKpiOnly(user) && (can(user, PERMISSIONS.HR_MANAGE) || can(user, PERMISSIONS.HR_PERFORMANCE_REVIEW)))) {
    return { view: true, edit: true, as: 'hr' };
  }
  if (!departmentKpiOnly(user) && can(user, PERMISSIONS.HR_VIEW)) return { view: true, edit: false, as: 'hr' };
  if (!ids?.managerId || !own?.active) return { view: false, edit: false, as: null };
  if (own.id === ids.managerId) return { view: true, edit: true, as: 'manager' };
  if (index && teamOdooIds(index.rows, own.id).has(ids.managerId)) return { view: true, edit: false, as: 'above' };
  return { view: false, edit: false, as: null };
}

async function context(user, deps = {}) {
  const index = deps.index !== undefined ? deps.index : await odooEmployeeIndex({ timeoutMs: 8000 });
  const profiles = deps.profiles ?? [...(await organizationState(organizationOf(user))).profiles.values()];
  const resolver = odooResolver(profiles, index);
  const own = index ? ownOdooEmployee(user, profiles, resolver, index) : null;
  return { index, resolver, own };
}

function personView(resolver, index, odooId) {
  const row = index.byId.get(odooId);
  const person = resolver.person(odooId);
  return {
    odooId,
    code: person.code,
    nameArabic: person.nameArabic,
    nameEnglish: person.nameEnglish || row?.name || '',
    title: row?.job_title || person.title || '',
    photoUrl: person.photoUrl,
    email: String(row?.work_email || ''),
  };
}

function requireTeam(teamId) {
  const team = performanceTeamById(teamId);
  if (!team) throw new TeamScoreboardError('team_not_found', 404);
  return team;
}

function requireMonth(month) {
  const value = month === undefined || month === null || month === '' ? localDay().slice(0, 7) : String(month);
  if (!MONTH.test(value) || value > localDay().slice(0, 7)) throw new TeamScoreboardError('team_scoreboard_month_invalid');
  return value;
}

async function openTeam(user, teamId, deps) {
  const team = requireTeam(teamId);
  const ctx = await context(user, deps);
  if (!ctx.index) throw new TeamScoreboardError('team_odoo_unavailable', 503);
  const ids = resolveTeamIds(team, ctx.index);
  const rights = teamAccess(user, ids, ctx.own, ctx.index);
  if (!rights.view) throw new TeamScoreboardError('forbidden', 403);
  if (!ids) throw new TeamScoreboardError('team_not_in_odoo', 404);
  return { team, ids, rights, ...ctx };
}

function publicBoard(board) {
  if (!board) return null;
  const scored = scoreTeamScoreboard(board);
  return {
    id: board.id,
    month: board.month,
    status: board.status,
    summary: board.summary ?? '',
    updatedAt: board.updatedAt,
    updatedByName: board.updatedByName ?? '',
    finalizedAt: board.finalizedAt ?? null,
    ...scored,
  };
}

/* ── reads ────────────────────────────────────────────────────────── */

/** The teams this user can open — the Performance page shows one tab per entry. */
export async function teamsFor(user, deps = {}) {
  const ctx = await context(user, deps);
  const out = [];
  for (const team of PERFORMANCE_TEAMS) {
    const ids = resolveTeamIds(team, ctx.index);
    const rights = teamAccess(user, ids, ctx.own, ctx.index);
    if (!rights.view) continue;
    out.push({ id: team.id, ar: team.ar, en: team.en, canEdit: rights.edit, members: ids?.memberIds.size ?? 0, connected: Boolean(ids) });
  }
  return out;
}

/** One team for one month: the manager, every member and their scoreboard. */
export async function teamBoard(user, teamId, { month } = {}, deps = {}) {
  const period = requireMonth(month);
  const { team, ids, rights, index, resolver } = await openTeam(user, teamId, deps);
  const organizationId = organizationOf(user);
  const boards = await find('teamScoreboards', (board) => organizationOf(board) === organizationId && board.teamId === team.id);
  const members = [...ids.memberIds]
    .map((odooId) => {
      const own = boards.find((board) => board.odooId === odooId && board.month === period) ?? null;
      const previous = boards
        .filter((board) => board.odooId === odooId && board.month < period && board.items?.length)
        .sort((left, right) => right.month.localeCompare(left.month))[0] ?? null;
      const history = boards
        .filter((board) => board.odooId === odooId && board.month <= period)
        .sort((left, right) => right.month.localeCompare(left.month))
        .slice(0, 6)
        .map((board) => ({ month: board.month, status: board.status, percent: scoreTeamScoreboard(board).percent }));
      return {
        person: personView(resolver, index, odooId),
        scoreboard: publicBoard(own),
        startFrom: own ? null : previous ? { month: previous.month, items: carriedItems(previous) } : null,
        history,
      };
    })
    .sort((left, right) => (left.person.nameArabic || left.person.nameEnglish).localeCompare(right.person.nameArabic || right.person.nameEnglish, 'ar'));
  const scored = members.map((member) => member.scoreboard?.percent).filter((value) => typeof value === 'number');
  return {
    team: { id: team.id, ar: team.ar, en: team.en },
    month: period,
    canEdit: rights.edit,
    viewerRole: rights.as,
    manager: ids.managerId ? personView(resolver, index, ids.managerId) : null,
    members,
    summary: {
      people: members.length,
      started: members.filter((member) => member.scoreboard).length,
      final: members.filter((member) => member.scoreboard?.status === 'final').length,
      average: scored.length ? Math.round((scored.reduce((sum, value) => sum + value, 0) / scored.length) * 10) / 10 : null,
    },
    limits: TEAM_SCOREBOARD_LIMITS,
  };
}

/* ── writes ───────────────────────────────────────────────────────── */

async function openMember(user, teamId, odooId, month, deps) {
  const opened = await openTeam(user, teamId, deps);
  if (!opened.rights.edit) throw new TeamScoreboardError('forbidden', 403);
  const id = Number(odooId);
  if (!Number.isInteger(id) || !opened.ids.memberIds.has(id)) throw new TeamScoreboardError('team_member_not_found', 404);
  const period = requireMonth(month);
  const organizationId = organizationOf(user);
  const docId = scoreboardId(organizationId, opened.team.id, id, period);
  const current = await findOne('teamScoreboards', (board) => board.id === docId);
  return { ...opened, odooId: id, period, organizationId, docId, current };
}

/** Create or replace the month's items and summary. A final month must be reopened first. */
export async function saveTeamScoreboard(user, teamId, odooId, month, body = {}, deps = {}) {
  const { team, odooId: id, period, organizationId, docId, current, resolver, index } = await openMember(user, teamId, odooId, month, deps);
  if (current?.status === 'final') throw new TeamScoreboardError('team_scoreboard_final', 409);
  if (current && body.expectedUpdatedAt && body.expectedUpdatedAt !== current.updatedAt) {
    throw new TeamScoreboardError('team_scoreboard_conflict', 409);
  }
  const items = cleanTeamItems(body.items ?? current?.items ?? []);
  const summary = String(body.summary ?? current?.summary ?? '').trim().slice(0, TEAM_SCOREBOARD_LIMITS.summary);
  const person = personView(resolver, index, id);
  const patch = {
    items,
    summary,
    code: person.code,
    name: person.nameArabic || person.nameEnglish,
    updatedBy: user.id,
    updatedByName: user.name ?? '',
  };
  if (!current) {
    const { doc, created } = await createIfAbsent('teamScoreboards', {
      id: docId,
      organizationId,
      teamId: team.id,
      odooId: id,
      month: period,
      status: 'draft',
      createdBy: user.id,
      ...patch,
    });
    if (!created) throw new TeamScoreboardError('team_scoreboard_conflict', 409);
    return publicBoard(doc);
  }
  const updated = await (await getStore()).update('teamScoreboards', current.id, patch, current);
  if (!updated) throw new TeamScoreboardError('team_scoreboard_conflict', 409);
  return publicBoard(updated);
}

/** Finalise (only a complete month) or reopen. */
export async function setTeamScoreboardStatus(user, teamId, odooId, month, status, deps = {}) {
  if (!TEAM_SCOREBOARD_STATUSES.includes(status)) throw new TeamScoreboardError('team_scoreboard_status_invalid');
  const { current } = await openMember(user, teamId, odooId, month, deps);
  if (!current) throw new TeamScoreboardError('team_scoreboard_not_found', 404);
  if (status === 'final') {
    const scored = scoreTeamScoreboard(current);
    if (!scored.complete) {
      throw new TeamScoreboardError('team_scoreboard_incomplete', 409, { answered: scored.answered, total: scored.total, weightTotal: scored.weightTotal });
    }
  }
  const updated = await (await getStore()).update('teamScoreboards', current.id, {
    status,
    finalizedAt: status === 'final' ? now() : null,
    finalizedBy: status === 'final' ? user.id : null,
    updatedBy: user.id,
    updatedByName: user.name ?? '',
  }, current);
  if (!updated) throw new TeamScoreboardError('team_scoreboard_conflict', 409);
  return publicBoard(updated);
}

/** Delete a draft month. */
export async function deleteTeamScoreboard(user, teamId, odooId, month, deps = {}) {
  const { current } = await openMember(user, teamId, odooId, month, deps);
  if (!current) throw new TeamScoreboardError('team_scoreboard_not_found', 404);
  if (current.status === 'final') throw new TeamScoreboardError('team_scoreboard_final', 409);
  if (!await (await getStore()).remove('teamScoreboards', current.id, current)) throw new TeamScoreboardError('team_scoreboard_conflict', 409);
  return { id: current.id };
}
