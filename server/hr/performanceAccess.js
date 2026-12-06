import { departmentKpiOnly, performanceOnly } from '../../shared/permissions.js';
import { DEFAULT_ORGANIZATION_ID, organizationOf } from '../../shared/organization.js';
import { idAssessmentProfiles } from '../kpiIdAssessment.js';
import { find } from '../store.js';
import { organizationState } from '../hrModule.js';
import { comparableCode, comparableEmail, odooDepartmentName, odooEmployeeIndex } from './odooPeople.js';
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

const catalogueDepartments = new Map([
  ['elearning', 'elearning'], ['elearning sector', 'elearning'], ['e learning', 'elearning'], ['e learning sector', 'elearning'],
  ['instructional design', 'elearning'], ['التعليم الإلكتروني', 'elearning'],
  ['hr', 'hr'], ['hr sector', 'hr'], ['human resources', 'hr'], ['human resources sector', 'hr'], ['الموارد البشرية', 'hr'],
  ['marketing', 'marketing'], ['marketing sector', 'marketing'], ['marketing b2c sector', 'marketing'],
  ['marketing b2b sector', 'marketing'], ['التسويق', 'marketing'],
  ['sales', 'sales'], ['sales director', 'sales'], ['sales sector', 'sales'], ['sales operations', 'sales'],
  ['accounting department', 'finance'], ['finance', 'finance'], ['finance account', 'finance'],
  ['finance and accounting', 'finance'], ['المحاسبة', 'finance'], ['الحسابات', 'finance'],
  ['operation', 'sales'], ['operations', 'sales'], ['المبيعات والعمليات', 'sales'],
]);

function catalogueDepartmentFor(departments, departmentId) {
  const ancestors = [...parentDepartmentIds(departments, departmentId)].reverse();
  for (const id of [...ancestors, departmentId]) {
    const name = departments.get(id)?.name?.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const matched = catalogueDepartments.get(name);
    if (matched) return matched;
  }
  return null;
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

export function kpiOdooEmployee(resolver, index, profileCodes, row) {
  const person = resolver.person(row.id);
  const odooCode = `o${row.id}`;
  const linkedProfile = resolver.odooFor(person.code)?.id === row.id ? person : null;
  const keepsCode = linkedProfile || (person.code && !profileCodes.has(person.code)
    && (person.code === odooCode || index.byCode.get(comparableCode(person.code))?.id === row.id));
  const odooName = String(row.name || '');
  return {
    code: keepsCode ? person.code : odooCode,
    odooId: row.id,
    odooName,
    nameArabic: linkedProfile?.nameArabic || '',
    nameEnglish: linkedProfile?.nameEnglish || odooName,
    title: row.job_title || linkedProfile?.title || '',
    registrationNumber: String(row.registration_number || ''),
    department: odooDepartmentName(row).split(' / ').at(-1) || linkedProfile?.department || '',
  };
}

/** KPI edits require a verified Odoo identity and a verified department scope. */
export function resolvePerformanceTeam(user, profiles, index, accounts = []) {
  const divisionScoped = departmentKpiOnly(user);
  const reportingScoped = divisionScoped && user.department === 'operations'
    && user.kpiScope === 'reporting_team' && user.kpiTeamDepartment === 'sales';
  const lookup = divisionScoped && index ? { ...index, byName: new Map() } : index;
  const resolver = odooResolver(profiles, lookup);
  const root = index ? ownOdooEmployee(user, profiles, resolver, index) : null;
  const departments = index?.departments ?? new Map();
  const odooDepartmentsAvailable = Boolean(index && index.departmentsLoaded !== false);
  const departmentIds = divisionScoped && !reportingScoped && odooDepartmentsAvailable
    ? kpiDepartmentIds(user, root, departments)
    : new Set();
  const byDepartmentId = new Map([...departmentIds].map((id) => [id, catalogueDepartmentFor(departments, id)]));
  const subjectKpiDepartments = divisionScoped ? new Map() : null;
  const reportingIds = reportingScoped && root?.active ? teamOdooIds(index.rows, root.id) : new Set();
  if (reportingScoped && root?.active) reportingIds.add(root.id);
  const departmentFor = (employeeId) => reportingScoped
    ? reportingIds.has(employeeId) ? 'sales' : null
    : byDepartmentId.get(index?.byId.get(employeeId)?.department_id?.[0]);
  const odooIds = reportingScoped ? reportingIds : divisionScoped
    ? new Set((index?.rows ?? []).filter((row) => row.active && departmentIds.has(row.department_id?.[0])).map((row) => row.id))
    : root ? teamOdooIds(index.rows, root.id) : new Set();
  if (root && !divisionScoped) odooIds.add(root.id);
  const profileCodes = new Set(profiles.map(({ employeeCode }) => employeeCode));
  const people = [...odooIds].map((id) => {
    if (!divisionScoped) return resolver.person(id);
    const person = kpiOdooEmployee(resolver, index, profileCodes, index.byId.get(id));
    const department = departmentFor(id);
    if (department) {
      subjectKpiDepartments.set(`employee:${person.code}`, department);
      subjectKpiDepartments.set(`odoo:${id}`, department);
    }
    return person;
  });
  const codes = new Set(people.map((person) => person.code).filter(Boolean));
  const userIds = new Set(divisionScoped ? [] : [user.id]);
  for (const profile of profiles) {
    if (!divisionScoped && profile.linkedUserId === user.id) codes.add(profile.employeeCode);
    if (!codes.has(profile.employeeCode) || !profile.linkedUserId) continue;
    userIds.add(profile.linkedUserId);
    const department = subjectKpiDepartments?.get(`employee:${profile.employeeCode}`);
    if (department) subjectKpiDepartments.set(`user:${profile.linkedUserId}`, department);
  }
  const emails = new Set((index?.rows ?? []).filter((row) => odooIds.has(row.id)).map((row) => comparableEmail(row.work_email)).filter(Boolean));
  for (const account of accounts) {
    const email = comparableEmail(account.email);
    const employeeId = divisionScoped ? index?.byEmail.get(email)?.id : null;
    if (organizationOf(account) !== organizationOf(user) || !emails.has(email)
      || (divisionScoped && !odooIds.has(employeeId))) continue;
    userIds.add(account.id);
    const key = `user:${account.id}`;
    const department = divisionScoped ? departmentFor(employeeId) : null;
    if (department && !subjectKpiDepartments.has(key)) subjectKpiDepartments.set(key, department);
  }
  const assignmentDepartment = departments.get(idAssessmentProfiles.managerDepartmentId);
  const canReviewAssignedEmployees = divisionScoped && organizationOf(user) === DEFAULT_ORGANIZATION_ID
    && departmentIds.has(assignmentDepartment?.id) && assignmentDepartment.manager_id?.[0] === root?.id;
  const extraKpiSubjects = canReviewAssignedEmployees
    ? [...idAssessmentProfiles.assignments].flatMap(([id, { templateIds }]) => {
      const row = index.byId.get(id);
      return row?.active && !odooIds.has(id) && templateIds.length
        ? [{ ...kpiOdooEmployee(resolver, index, profileCodes, row), templateIds }] : [];
    })
    : [];
  const subjects = people.filter((person) => person.code).map((person) => ({
    id: person.code,
    name: person.nameArabic || person.nameEnglish || person.code,
    type: 'employee',
    person,
  }));
  return {
    codes, userIds, subjects, subjectKpiDepartments, odooDepartmentsAvailable, extraKpiSubjects, odooIds,
    rootCode: root ? resolver.codeFor(root.id) : null,
    kpiDepartments: reportingScoped ? new Set(reportingIds.size ? ['sales'] : [])
      : divisionScoped ? new Set([...byDepartmentId.values()].filter(Boolean)) : null,
  };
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
  if (scorecard.subjectType === 'employee' && scorecard.subjectOdooId !== undefined) {
    return scope.odooIds.has(scorecard.subjectOdooId);
  }
  return scorecard.subjectType === 'employee' ? scope.codes.has(String(scorecard.subjectId))
    : scorecard.subjectType === 'user' && scope.userIds.has(String(scorecard.subjectId));
}
