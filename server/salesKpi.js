/**
 * Sales KPI board — the month's KPI for every salesperson, team leader,
 * supervisor and sales admin, computed live from what the other systems
 * already know. The rules are in `shared/salesKpi.js`; this file only gathers
 * the facts and joins them on the employee code:
 *
 *   Insights Hub `/api/teams`   quotas, paid collections, achievement, the
 *                               units-and-teams rollup (`targetUnits`) and each
 *                               salesperson's PBX talk time (`agents[].talkSeconds`)
 *   fingerprint attendance      days at work in the month (the calls half is an
 *                               average per day at work)
 *   Odoo hr.employee            resolves Hub ids that are not an employee code
 *                               (an e-mail, a `workbook:` slug) to one
 *   salesKpiSettings            HR's role overrides (who is an admin, who leads
 *                               which team) over the defaults in the rules file
 *
 * Nothing is stored except the role overrides: the KPI is derived on read, so a
 * collection posted late in the Hub corrects the KPI without anyone re-entering it.
 *
 * The Hub is read server to server with INSIGHTS_INTERNAL_SECRET (the same
 * credential the price book uses); the browser never talks to it.
 */

import { findOne, getStore, createIfAbsent, now } from './store.js';
import { makeCache } from './cache.js';
import { can, departmentKpiOnly, PERMISSIONS } from '../shared/permissions.js';
import { organizationOf } from '../shared/organization.js';
import { localDay } from '../shared/recruitment/sla.js';
import {
  SALES_KPI_ROLES,
  buildSalesKpiBoard,
  effectiveRoles,
  salesKpiRange,
  summarize,
} from '../shared/salesKpi.js';
import { presenceByCode } from './hr/attendance.js';
import { comparableCode, comparableEmail, comparableName, odooEmployeeIndex } from './hr/odooPeople.js';
import { performanceTeamFor } from './hr/performanceAccess.js';

const DEFAULT_HUB = 'https://engosoft-insights-hub-production.up.railway.app';
const HUB_TIMEOUT_MS = 90_000;
const hubCache = makeCache(10 * 60_000);

export class SalesKpiError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const hubUrl = () => (process.env.INSIGHTS_HUB_URL || DEFAULT_HUB).trim().replace(/\/+$/, '');
const hubSecret = () => (process.env.INSIGHTS_INTERNAL_SECRET || '').trim();
const settingsId = (organizationId) => `sales-kpi:${organizationId}`;

/** `/api/teams` for one window, cached ten minutes; the last good answer survives a blip. */
async function fetchTeams({ from, to }, fetchFn = fetch) {
  if (!hubSecret()) throw new SalesKpiError('sales_kpi_hub_not_configured', 503);
  const url = `${hubUrl()}/api/teams?${new URLSearchParams({ from, to })}`;
  return hubCache.get(url, async () => {
    let response;
    try {
      response = await fetchFn(url, {
        headers: { accept: 'application/json', 'x-service-secret': hubSecret(), 'user-agent': 'Engosoft-Workspace/1.0' },
        signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
      });
    } catch (error) {
      console.warn('[sales-kpi] Insights Hub unreachable:', error?.message ?? error);
      throw new SalesKpiError('sales_kpi_hub_unavailable', 503);
    }
    if (!response.ok) {
      console.warn(`[sales-kpi] Insights Hub answered HTTP ${response.status}`);
      throw new SalesKpiError(response.status === 401 ? 'sales_kpi_hub_unauthorized' : 'sales_kpi_hub_unavailable', 503);
    }
    const body = await response.json();
    return { agents: body.agents ?? [], targetUnits: body.targetUnits ?? null, fetchedAt: new Date().toISOString() };
  });
}

const firstWords = (name, count = 3) => comparableName(name).split(' ').filter(Boolean).slice(0, count).join(' ');

/**
 * Hub id → employee code. Most Hub ids already are the code. The others are an
 * Odoo login e-mail or a `workbook:` slug for someone the target sheet named
 * before HR filed them; those resolve through Odoo, by e-mail or by a name that
 * matches exactly one active employee. Never a fuzzy guess: no match is no code.
 */
export function codeResolver({ index, presentCodes }) {
  const activeRows = (index?.rows ?? []).filter((row) => row.active && row.registration_number);
  const byShortName = new Map();
  for (const row of activeRows) {
    const key = firstWords(row.name);
    if (!key) continue;
    byShortName.set(key, byShortName.has(key) ? null : row);
  }
  const codeOf = (row) => (row?.registration_number ? comparableCode(row.registration_number) : null);
  return (employeeId, name) => {
    const id = String(employeeId ?? '').trim();
    if (/^\d{1,8}$/.test(id)) {
      const code = comparableCode(id);
      if (presentCodes.has(code) || index?.byCode?.get(code)) return code;
      // The plan once named a person by their Odoo record id rather than their code.
      const viaRecord = codeOf(index?.byId?.get(Number(id)));
      return viaRecord ?? code;
    }
    if (id.includes('@')) {
      const viaEmail = codeOf(index?.byEmail?.get(comparableEmail(id)));
      if (viaEmail) return viaEmail;
    }
    const exact = codeOf(index?.byName?.get(comparableName(name)));
    if (exact) return exact;
    return codeOf(byShortName.get(firstWords(name)) ?? null);
  };
}

/** Every person on the month's quota roster, placed in their unit and team. */
export function rosterMembers(teams, resolveCode) {
  const units = teams.targetUnits;
  const talkByEmployee = new Map();
  for (const agent of teams.agents ?? []) {
    if (agent?.target?.employeeId) talkByEmployee.set(agent.target.employeeId, agent.talkSeconds ?? null);
  }
  const place = (member, unit, team) => ({
    employeeId: member.employeeId,
    code: resolveCode(member.employeeId, member.name),
    name: member.name,
    target: member.target,
    paidRevenue: member.paidRevenue,
    achievement: member.achievement,
    unit,
    team,
    // A leader's approved personal sales sit in the team total, not on a quota of their own.
    leaderPersonalSales: Boolean(member.leaderPersonalSales),
    talkSeconds: talkByEmployee.has(member.employeeId) ? talkByEmployee.get(member.employeeId) : null,
  });
  const out = [];
  for (const unit of units?.units ?? []) {
    for (const team of unit.leaders ?? []) for (const member of team.members ?? []) out.push(place(member, unit.key, team.key));
  }
  for (const member of [...(units?.standalone ?? []), ...(units?.unassigned ?? [])]) out.push(place(member, null, null));
  return out.filter((member) => !member.leaderPersonalSales);
}

/* ── who may see what ─────────────────────────────────────────────── */

const canSeeAll = (user) => user?.role === 'admin' || can(user, PERMISSIONS.HR_VIEW) || can(user, PERMISSIONS.HR_MANAGE);

export function canEditSalesRoles(user) {
  return user?.role === 'admin' || (can(user, PERMISSIONS.HR_MANAGE) && !departmentKpiOnly(user));
}

async function ownCodes(user) {
  const document = await findOne('hrEmployeeLinks', (item) => item.id === `hr-links:${organizationOf(user)}`);
  return new Set(Object.entries(document?.links ?? {}).filter(([, userId]) => userId === user.id).map(([code]) => comparableCode(code)));
}

/** `{ all: true }`, or the codes this person may see and whether that is only themself. */
async function viewerScope(user) {
  if (canSeeAll(user)) return { all: true, selfOnly: false };
  const scope = await performanceTeamFor(user);
  if (scope) {
    if (scope.kpiDepartments && !scope.kpiDepartments.has('sales')) throw new SalesKpiError('forbidden', 403);
    return { all: false, selfOnly: false, codes: new Set([...scope.codes].map(comparableCode)) };
  }
  const codes = await ownCodes(user);
  if (!codes.size) throw new SalesKpiError('forbidden', 403);
  return { all: false, selfOnly: true, codes };
}

/* ── settings ─────────────────────────────────────────────────────── */

export async function salesKpiSettings(organizationId) {
  const doc = await findOne('salesKpiSettings', (item) => item.id === settingsId(organizationId));
  return doc ?? { id: settingsId(organizationId), organizationId, roles: {} };
}

/** Validate one override. `null` removes it and the default (or job title) applies again. */
export function cleanRole(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || !SALES_KPI_ROLES.includes(value.role)) throw new SalesKpiError('sales_kpi_role_invalid');
  const out = { role: value.role };
  if (value.role === 'leader') {
    if (typeof value.team !== 'string' || !/^[a-z0-9-]{1,60}$/.test(value.team)) throw new SalesKpiError('sales_kpi_team_required');
    out.team = value.team;
  }
  if (value.role === 'supervisor') {
    if (typeof value.unit !== 'string' || !/^[a-z0-9-]{1,60}$/.test(value.unit)) throw new SalesKpiError('sales_kpi_unit_required');
    out.unit = value.unit;
  }
  if (typeof value.name === 'string' && value.name.trim()) out.name = value.name.trim().slice(0, 120);
  return out;
}

export async function setSalesKpiRole(user, code, value) {
  if (!canEditSalesRoles(user)) throw new SalesKpiError('forbidden', 403);
  const key = comparableCode(code);
  if (!key || key.length > 60) throw new SalesKpiError('sales_kpi_code_invalid');
  const role = cleanRole(value);
  const organizationId = organizationOf(user);
  await createIfAbsent('salesKpiSettings', { id: settingsId(organizationId), organizationId, roles: {} });
  const store = await getStore();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await salesKpiSettings(organizationId);
    const roles = { ...(current.roles ?? {}) };
    if (role) roles[key] = { ...role, updatedBy: user.id, updatedAt: now() };
    else delete roles[key];
    const updated = await store.update('salesKpiSettings', current.id, { roles, updatedBy: user.id }, current);
    if (updated) return { code: key, role: role ? roles[key] : null };
  }
  throw new SalesKpiError('sales_kpi_conflict', 409);
}

/* ── the board ────────────────────────────────────────────────────── */

const currentMonth = () => localDay().slice(0, 7);

/**
 * The board for a month (default: this month). `deps` exists for tests: it
 * swaps the Hub, attendance and Odoo readers for fixtures.
 */
export async function salesKpiBoard(user, { month } = {}, deps = {}) {
  const period = month || currentMonth();
  const range = salesKpiRange(period, localDay());
  if (!range) throw new SalesKpiError('sales_kpi_month_invalid');
  const viewer = deps.viewer ?? await viewerScope(user);
  const organizationId = organizationOf(user);

  const [teams, presence, index, settings] = await Promise.all([
    (deps.fetchTeams ?? fetchTeams)(range),
    (deps.presence ?? presenceByCode)(range).catch((error) => {
      console.warn('[sales-kpi] attendance unavailable:', error?.code ?? error?.message ?? error);
      return null;
    }),
    deps.index !== undefined ? deps.index : odooEmployeeIndex({ timeoutMs: 6000 }),
    deps.settings ?? salesKpiSettings(organizationId),
  ]);

  const people = presence ?? [];
  const resolveCode = codeResolver({ index, presentCodes: new Set(people.map((person) => person.code)) });
  const members = rosterMembers(teams, resolveCode);
  const roles = effectiveRoles(settings.roles, people.filter((person) => person.active));
  const board = buildSalesKpiBoard({ units: teams.targetUnits, members, people, roles });

  const visible = viewer.all ? board.rows : board.rows.filter((row) => row.code && viewer.codes.has(row.code));
  return {
    month: period,
    range,
    fetchedAt: teams.fetchedAt,
    stale: Boolean(teams.stale),
    attendanceConnected: presence !== null,
    canEditRoles: canEditSalesRoles(user),
    selfOnly: viewer.selfOnly,
    rules: board.rules,
    department: viewer.selfOnly ? null : board.department,
    units: viewer.selfOnly ? [] : board.units,
    rows: visible,
    summary: viewer.all ? board.summary : summarize(visible),
    unresolved: viewer.all ? members.filter((member) => !member.code).map(({ employeeId, name }) => ({ employeeId, name })) : [],
  };
}
