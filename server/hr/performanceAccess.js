import { departmentKpiOnly, performanceOnly } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import { find } from '../store.js';
import { organizationState } from '../hrModule.js';
import { comparableCode, comparableEmail, odooEmployeeIndex } from './odooPeople.js';
import { odooResolver } from './odooHR.js';
import { ownOdooEmployee, teamOdooIds } from './teamReach.js';

function parentDepartmentIds(departments, startId) {
  const parents = new Set();
  let parentId = departments.get(startId)?.parent_id?.[0];
  while (parentId && parentId !== startId && !parents.has(parentId)) {
    parents.add(parentId);
    parentId = departments.get(parentId)?.parent_id?.[0];
  }
  return parents;
}

/** Explicit managed branches, the sole managed branch, or the employee's own unit. */
function kpiDepartmentIds(user, employee, departments) {
  if (!employee?.active) return new Set();
  const managed = [...departments.values()].filter((area) => area.active && area.manager_id?.[0] === employee.id);
  const managedIds = new Set(managed.map(({ id }) => id));
  const topLevel = managed.filter(({ id }) => ![...parentDepartmentIds(departments, id)].some((parentId) => managedIds.has(parentId)));
  const selected = user.kpiDepartmentIds ?? topLevel.map(({ id }) => id);
  if (!user.kpiDepartmentIds && topLevel.length > 1) return new Set();
  if (selected.some((id) => !managedIds.has(id))) return new Set();
  if (!selected.length) {
    const ownDepartment = employee.department_id?.[0];
    return new Set(managed.length || !ownDepartment ? [] : [ownDepartment]);
  }
  return new Set([...selected, ...[...departments.values()]
    .filter(({ id, active }) => active && selected.some((root) => parentDepartmentIds(departments, id).has(root)))
    .map(({ id }) => id)]);
}

/** KPI edits require a verified Odoo identity and a verified department scope. */
export function resolvePerformanceTeam(user, profiles, index, accounts = []) {
  const divisionScoped = departmentKpiOnly(user);
  const lookup = divisionScoped && index ? { ...index, byName: new Map() } : index;
  const resolver = odooResolver(profiles, lookup);
  const root = index ? ownOdooEmployee(user, profiles, resolver, index) : null;
  const departmentIds = divisionScoped && index?.departmentsLoaded !== false
    ? kpiDepartmentIds(user, root, index?.departments ?? new Map())
    : new Set();
  const odooIds = divisionScoped
    ? new Set((index?.rows ?? []).filter((row) => row.active && departmentIds.has(row.department_id?.[0])).map((row) => row.id))
    : root ? teamOdooIds(index.rows, root.id) : new Set();
  if (root && !divisionScoped) odooIds.add(root.id);
  const people = [...odooIds].map((id) => {
    const person = resolver.person(id);
    if (!divisionScoped || person.inHrFile || !person.code) return person;
    if (!profiles.some((profile) => profile.employeeCode === person.code)
      && (person.code === `o${id}` || index.byCode.get(comparableCode(person.code))?.id === id)) return person;
    return { ...person, code: `o${id}` };
  });
  const codes = new Set(people.map((person) => person.code).filter(Boolean));
  const userIds = new Set(divisionScoped ? [] : [user.id]);
  for (const profile of profiles) {
    if (!divisionScoped && profile.linkedUserId === user.id) codes.add(profile.employeeCode);
    if (codes.has(profile.employeeCode) && profile.linkedUserId) userIds.add(profile.linkedUserId);
  }
  const emails = new Set((index?.rows ?? []).filter((row) => odooIds.has(row.id)).map((row) => comparableEmail(row.work_email)).filter(Boolean));
  for (const account of accounts) {
    const email = comparableEmail(account.email);
    if (organizationOf(account) === organizationOf(user) && emails.has(email)
      && (!divisionScoped || odooIds.has(index.byEmail.get(email)?.id))) userIds.add(account.id);
  }
  const subjects = people.filter((person) => person.code).map((person) => ({
    id: person.code,
    name: person.nameArabic || person.nameEnglish || person.code,
    type: 'employee',
  }));
  return { codes, userIds, subjects };
}

export async function performanceTeamFor(user, state) {
  if (!performanceOnly(user)) return null;
  const [resolvedState, index, accounts] = await Promise.all([
    state ?? organizationState(organizationOf(user)),
    odooEmployeeIndex({ timeoutMs: 6000, allowStale: !departmentKpiOnly(user) }),
    find('users', (account) => organizationOf(account) === organizationOf(user)),
  ]);
  return resolvePerformanceTeam(user, [...resolvedState.profiles.values()], index, accounts);
}

export function performanceSubjectAllowed(scope, scorecard) {
  return scorecard.subjectType === 'employee' ? scope.codes.has(String(scorecard.subjectId))
    : scorecard.subjectType === 'user' && scope.userIds.has(String(scorecard.subjectId));
}
