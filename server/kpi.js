/**
 * KPI scorecards — one stored document per person, per template, per month.
 *
 * A scorecard stores target overrides applied to a month. Keep a template's
 * ID and scoring definition stable after use and give policy revisions a new ID.
 *
 * Scoring itself is not stored. It is derived on read from the entry and the
 * template, which is what keeps a fixed rounding rule or a corrected band from
 * leaving stale grades behind in the database.
 */

import crypto from 'node:crypto';
import { createIfAbsent, find, findOne, getStore, now } from './store.js';
import { can, departmentKpiOnly, isActiveUser, PERMISSIONS } from '../shared/permissions.js';
import { normaliseArabic } from '../shared/eventsSchedule.js';
import { DEFAULT_ORGANIZATION_ID, organizationOf } from '../shared/organization.js';
import { kpiOdooEmployee, performanceTeamFor, performanceSubjectAllowed } from './hr/performanceAccess.js';
import { odooResolver } from './hr/odooHR.js';
import { comparableCode, odooEmployeeIndex } from './hr/odooPeople.js';
import { organizationState } from './hrModule.js';
import { KPI_CHECK_STATES, KPI_STATUSES, kpiTemplateSummary, scoreScorecard } from '../shared/kpi.js';
import { KPI_TEMPLATES, kpiTemplateById } from './kpiCatalogue.js';
import { ID_TEMPLATE, idAssessmentFields, idAssessmentProfiles } from './kpiIdAssessment.js';

const CHECK_STATES = new Set(KPI_CHECK_STATES.map((state) => state.id));
const MAX_NOTE = 500;
const MAX_SCORECARD_NOTES = 2000;
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

export class KPIError extends Error {
  constructor(code, status = 400, details) {
    super(code);
    this.name = 'KPIError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const linkDocumentId = (organizationId) => `hr-links:${organizationId}`;

/**
 * A deterministic id, so filing the same month for the same person twice is a
 * conflict the store can refuse rather than a duplicate nobody notices.
 */
export function scorecardId(organizationId, templateId, subjectType, subjectId, period) {
  const digest = crypto
    .createHash('sha256')
    .update([organizationId, templateId, subjectType, subjectId, period].join(':'))
    .digest('hex')
    .slice(0, 28);
  return `kpi-${digest}`;
}

function requireTemplate(templateId) {
  const template = kpiTemplateById(templateId);
  if (!template) throw new KPIError('kpi_template_unknown', 400);
  return template;
}

function requirePeriod(period) {
  const value = String(period || '').trim();
  if (!PERIOD.test(value)) throw new KPIError('kpi_period_invalid', 400);
  return value;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Narrow a submitted patch to rows this template actually declares.
 *
 * Everything unknown is rejected rather than dropped: a typo'd KPI id means
 * the caller believes it recorded a number that would silently never be
 * scored.
 */
export function cleanEntry(template, patch, assessmentFields) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new KPIError('kpi_patch_invalid', 400);
  }
  const kpis = new Map(template.groups.flatMap((group) => group.kpis.map((kpi) => [kpi.id, kpi])));
  const checks = new Set(template.groups.flatMap((group) => group.checklist.map((item) => item.id)));
  const incentiveGroups = new Set(
    template.groups.filter((group) => Array.isArray(group.incentiveBands)).map((group) => group.id)
  );
  const entry = {};

  if (patch.values !== undefined) {
    if (!patch.values || typeof patch.values !== 'object' || Array.isArray(patch.values)) {
      throw new KPIError('kpi_values_invalid', 400);
    }
    entry.values = {};
    for (const [kpiId, raw] of Object.entries(patch.values)) {
      if (!kpis.has(kpiId)) throw new KPIError('kpi_unknown_indicator', 400, { kpiId });
      const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : { actual: raw };
      const actual = finiteOrNull(value.actual);
      const target = finiteOrNull(value.target);
      if (template.scoringMode === 'accounting_workbook' && ((actual !== null && actual < 0) || (target !== null && target <= 0))) {
        throw new KPIError('kpi_workbook_value_invalid', 400);
      }
      const note = String(value.note ?? '').trim().slice(0, MAX_NOTE);
      // An emptied field is an erased measurement, not a zero.
      if (actual === null && target === null && !note) continue;
      entry.values[kpiId] = { actual, target, note };
    }
  }

  if (patch.checks !== undefined) {
    if (!patch.checks || typeof patch.checks !== 'object' || Array.isArray(patch.checks)) {
      throw new KPIError('kpi_checks_invalid', 400);
    }
    entry.checks = {};
    for (const [checkId, state] of Object.entries(patch.checks)) {
      if (!checks.has(checkId)) throw new KPIError('kpi_unknown_check', 400, { checkId });
      if (state === null || state === '') continue;
      if (!CHECK_STATES.has(state)) throw new KPIError('kpi_check_state_invalid', 400, { checkId });
      entry.checks[checkId] = state;
    }
  }

  if (patch.incentives !== undefined) {
    if (!patch.incentives || typeof patch.incentives !== 'object' || Array.isArray(patch.incentives)) {
      throw new KPIError('kpi_incentives_invalid', 400);
    }
    entry.incentives = {};
    for (const [groupId, amount] of Object.entries(patch.incentives)) {
      if (!incentiveGroups.has(groupId)) throw new KPIError('kpi_unknown_incentive', 400, { groupId });
      const value = finiteOrNull(amount);
      if (value === null) continue;
      if (value < 0) throw new KPIError('kpi_incentive_negative', 400, { groupId });
      entry.incentives[groupId] = value;
    }
  }

  if (patch.assessmentValues !== undefined) {
    const values = patch.assessmentValues;
    if (!assessmentFields || !values || typeof values !== 'object' || Array.isArray(values)) {
      throw new KPIError('kpi_assessment_invalid', 400);
    }
    const fields = new Map(assessmentFields.map((field) => [field.id, field]));
    entry.assessmentValues = {};
    for (const [id, value] of Object.entries(values)) {
      const field = fields.get(id);
      if (!field || (value !== null && (field.type === 'count'
        ? !Number.isSafeInteger(value) || value < 0
        : typeof value !== 'string'))) {
        throw new KPIError('kpi_assessment_invalid', 400, { id });
      }
      entry.assessmentValues[id] = typeof value === 'string' ? value.trim().slice(0, 1000) || null : value;
    }
  }

  if (patch.notes !== undefined) entry.notes = String(patch.notes ?? '').trim().slice(0, MAX_SCORECARD_NOTES);

  if (!Object.keys(entry).length) throw new KPIError('kpi_patch_empty', 400);
  return entry;
}

/** Employee codes this account owns, so a person can read their own card. */
async function ownEmployeeCodes(user) {
  const document = await findOne(
    'hrEmployeeLinks',
    (item) => item.id === linkDocumentId(organizationOf(user))
  );
  return new Set(
    Object.entries(document?.links ?? {})
      .filter(([, userId]) => userId === user.id)
      .map(([employeeCode]) => employeeCode)
  );
}

function isSubject(scorecard, user, codes) {
  if (scorecard.subjectType === 'user') return scorecard.subjectId === user.id;
  return codes.has(scorecard.subjectId);
}

function publicScorecard(scorecard, template, { includeEntry = true, departmentOnly = false, assessmentFields } = {}) {
  const result = scoreScorecard(template, departmentOnly ? { ...scorecard, incentives: {} } : scorecard);
  return {
    id: scorecard.id,
    templateId: scorecard.templateId,
    audience: template.audience,
    templateAr: template.ar,
    templateEn: template.en,
    period: scorecard.period,
    subjectType: scorecard.subjectType,
    subjectId: scorecard.subjectId,
    subjectOdooId: scorecard.subjectOdooId,
    subjectName: scorecard.subjectName,
    subjectAliases: scorecard.subjectAliases ?? [],
    status: scorecard.status,
    notes: scorecard.notes ?? '',
    sourceSummary: includeEntry ? scorecard.sourceSummary : undefined,
    values: includeEntry ? scorecard.values ?? {} : undefined,
    checks: includeEntry ? scorecard.checks ?? {} : undefined,
    assessment: includeEntry && assessmentFields ? {
      fields: assessmentFields,
      values: Object.fromEntries(assessmentFields.flatMap(({ id }) =>
        Object.hasOwn(scorecard.assessmentValues ?? {}, id) ? [[id, scorecard.assessmentValues[id]]] : [])),
    } : undefined,
    incentives: includeEntry && !departmentOnly ? scorecard.incentives ?? {} : undefined,
    createdBy: scorecard.createdBy ?? null,
    updatedBy: scorecard.updatedBy ?? null,
    updatedAt: scorecard.updatedAt ?? null,
    finalizedAt: scorecard.finalizedAt ?? null,
    finalizedBy: scorecard.finalizedBy ?? null,
    result,
  };
}

function templatesForScope(scope) {
  return scope?.kpiDepartments
    ? KPI_TEMPLATES.filter((template) => scope.kpiDepartments.has(template.department))
    : KPI_TEMPLATES;
}

function extraKpiSubject(scope, card, template) {
  if (template?.department !== 'elearning' || card.subjectType !== 'employee') return undefined;
  return scope?.extraKpiSubjects.find((person) => person.templateIds.includes(template.id) && (
    card.subjectOdooId !== undefined ? person.odooId === card.subjectOdooId : person.code === String(card.subjectId)
  ));
}

function scorecardInScope(scope, card, template) {
  if (!scope.subjectKpiDepartments) return performanceSubjectAllowed(scope, card);
  const key = card.subjectType === 'employee' && card.subjectOdooId
    ? `odoo:${card.subjectOdooId}`
    : `${card.subjectType}:${card.subjectId}`;
  const department = scope.subjectKpiDepartments.get(key);
  return Boolean((department && department === template?.department) || extraKpiSubject(scope, card, template));
}

export async function kpiCatalogueFor(user) {
  return templatesForScope(departmentKpiOnly(user) ? await performanceTeamFor(user) : null);
}

async function kpiOdooDirectory(organizationId) {
  // This Odoo connection belongs to the Engosoft organization.
  if (organizationId !== DEFAULT_ORGANIZATION_ID) throw new KPIError('kpi_odoo_unavailable', 503);
  const [state, index] = await Promise.all([
    organizationState(organizationId),
    odooEmployeeIndex({ timeoutMs: 6000, allowStale: false }),
  ]);
  if (!index) throw new KPIError('kpi_odoo_unavailable', 503);
  const resolver = odooResolver([...state.profiles.values()], { ...index, byName: new Map() });
  return { index, personFor: (row) => kpiOdooEmployee(resolver, index, state.profiles, row) };
}

async function assessmentFieldsFor(card, template, scope) {
  if (template.id !== ID_TEMPLATE) return undefined;
  if (card.subjectType !== 'employee' || organizationOf(card) !== DEFAULT_ORGANIZATION_ID || !idAssessmentProfiles.people.size) {
    return idAssessmentFields();
  }
  if (card.subjectOdooId !== undefined) return idAssessmentFields(card.subjectOdooId);
  if (scope?.subjectKpiDepartments) {
    const person = extraKpiSubject(scope, card, template)
      ?? scope.subjects.find(({ id }) => id === card.subjectId)?.person;
    return idAssessmentFields(person?.odooId);
  }

  // Older cards may carry the verified employee code rather than the Odoo ID.
  try {
    const { index, personFor } = await kpiOdooDirectory(organizationOf(card));
    for (const id of idAssessmentProfiles.people.keys()) {
      const row = index.byId.get(id);
      if (row?.active && personFor(row).code === card.subjectId) return idAssessmentFields(id);
    }
  } catch (error) {
    if (error.code !== 'kpi_odoo_unavailable') throw error;
  }
  return idAssessmentFields();
}

const normaliseEmployeeQuery = (value) => normaliseArabic(value)
  .normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export async function searchKpiEmployees(user, templateId, query) {
  const template = requireTemplate(templateId);
  const raw = String(query ?? '').trim().slice(0, 100);
  const needle = normaliseEmployeeQuery(raw);
  if (needle.length < 2) return [];
  if (organizationOf(user) !== DEFAULT_ORGANIZATION_ID) throw new KPIError('kpi_odoo_unavailable', 503);

  const scope = departmentKpiOnly(user) ? await performanceTeamFor(user) : null;
  if (scope && !scope.odooDepartmentsAvailable) throw new KPIError('kpi_odoo_unavailable', 503);
  if (scope && !scope.kpiDepartments.has(template.department)) throw new KPIError('forbidden', 403);
  let people;
  if (scope) {
    people = scope.subjects
      .map(({ person }) => person)
      .filter(({ odooId }) => scope.subjectKpiDepartments.get(`odoo:${odooId}`) === template.department);
    if (template.department === 'elearning') {
      people.push(...scope.extraKpiSubjects.filter((person) => person.templateIds.includes(template.id)));
    }
  } else {
    const { index, personFor } = await kpiOdooDirectory(organizationOf(user));
    people = index.rows.filter(({ active }) => active).map(personFor);
  }

  const terms = needle.split(' ');
  const rank = (person) => {
    const aliases = idAssessmentProfiles.assignments.get(person.odooId)?.aliases ?? [];
    const names = [person.nameArabic, person.nameEnglish, person.odooName, ...aliases].map(normaliseEmployeeQuery);
    const codes = [person.code, person.registrationNumber].filter(Boolean).map(comparableCode);
    if (codes.includes(comparableCode(raw))) return 4;
    if (names.includes(needle)) return 3;
    if (names.some((name) => name.startsWith(needle))) return 2;
    return names.some((name) => terms.every((term) => name.includes(term))) ? 1 : 0;
  };

  return people.map((person) => ({ person, rank: rank(person) }))
    .filter(({ rank }) => rank)
    .sort((left, right) => right.rank - left.rank || left.person.odooName.localeCompare(right.person.odooName))
    .slice(0, 10)
    .map(({ person }) => ({
      odooId: person.odooId,
      employeeCode: person.registrationNumber || person.code,
      nameArabic: person.nameArabic,
      nameEnglish: person.nameEnglish,
      odooName: person.odooName,
      title: person.title,
      department: person.department,
    }));
}

export async function kpiOverviewFor(user) {
  const organizationId = organizationOf(user);
  const scope = await performanceTeamFor(user);
  const canRead = can(user, PERMISSIONS.HR_VIEW) || Boolean(scope);
  const departmentOnly = departmentKpiOnly(user);
  const canManage = !departmentOnly && can(user, PERMISSIONS.HR_MANAGE);
  const [stored, codes] = await Promise.all([
    find('kpiScorecards', (item) => organizationOf(item) === organizationId),
    ownEmployeeCodes(user),
  ]);

  const scorecards = stored
    .map((item) => {
      const template = kpiTemplateById(item.templateId);
      if (!template) return null;
      const visible = scope ? scorecardInScope(scope, item, template) : canRead || isSubject(item, user, codes);
      return visible ? publicScorecard(item, template, { includeEntry: false, departmentOnly }) : null;
    })
    .filter(Boolean)
    .sort(
      (left, right) =>
        right.period.localeCompare(left.period)
        || left.subjectName.localeCompare(right.subjectName, 'ar')
    );

  return {
    permissions: { canRead, canManage, selfOnly: !canRead },
    departmentSubjects: departmentOnly ? scope.subjects.flatMap(({ id, name, type }) => {
      const department = scope.subjectKpiDepartments.get(`employee:${id}`);
      return department ? [{ id, name, type, department }] : [];
    }) : undefined,
    teamSubjects: scope && !departmentOnly ? scope.subjects.filter(({ id }) => id !== scope.rootCode).map(({ id, name, type }) => ({ id, name, type })) : undefined,
    templates: templatesForScope(scope).map(kpiTemplateSummary),
    periods: [...new Set(scorecards.map((item) => item.period))].sort().reverse(),
    scorecards,
  };
}

export async function kpiScorecardFor(user, id) {
  const scorecard = await findOne(
    'kpiScorecards',
    (item) => item.id === String(id) && organizationOf(item) === organizationOf(user)
  );
  if (!scorecard) throw new KPIError('kpi_scorecard_not_found', 404);
  const scope = await performanceTeamFor(user);
  if (scope ? !scorecardInScope(scope, scorecard, kpiTemplateById(scorecard.templateId))
    : !can(user, PERMISSIONS.HR_VIEW) && !isSubject(scorecard, user, await ownEmployeeCodes(user))) {
    throw new KPIError('forbidden', 403);
  }
  const template = requireTemplate(scorecard.templateId);
  return publicScorecard(scorecard, template, {
    departmentOnly: departmentKpiOnly(user),
    assessmentFields: await assessmentFieldsFor(scorecard, template, scope),
  });
}

/**
 * Resolve who a scorecard is about, and refuse a subject the workspace cannot
 * name — an unnamed card is one nobody can audit later.
 */
async function resolveSubject(organizationId, subjectType, subjectId, subjectName) {
  const id = String(subjectId || '').trim();
  if (!id) throw new KPIError('kpi_subject_required', 400);

  if (subjectType === 'user') {
    const account = await findOne(
      'users',
      (item) => item.id === id && organizationOf(item) === organizationId
    );
    if (!account || !isActiveUser(account)) throw new KPIError('kpi_subject_not_found', 404);
    return { subjectType: 'user', subjectId: id, subjectName: account.name };
  }

  if (subjectType === 'employee') {
    const dataset = await findOne(
      'hrDatasets',
      (item) => item.id === `hr-dataset:${organizationId}:master`
    );
    const employee = (dataset?.payload?.employees ?? []).find((row) => row.employeeCode === id);
    if (!employee) throw new KPIError('kpi_subject_not_found', 404);
    return {
      subjectType: 'employee',
      subjectId: id,
      subjectName: employee.nameArabic || employee.nameEnglish || id,
    };
  }

  // A name the workbooks carry for somebody who has no workspace account yet.
  // The alternative was to refuse the approved sheets until every person on
  // them had been onboarded, which would have meant not loading them at all.
  if (subjectType === 'record') {
    const name = String(subjectName || id).trim().slice(0, 120);
    if (!name) throw new KPIError('kpi_subject_required', 400);
    return { subjectType: 'record', subjectId: name, subjectName: name };
  }

  throw new KPIError('kpi_subject_type_invalid', 400);
}

async function resolveOdooSubject(organizationId, subjectOdooId, subjectType, scope, template) {
  if (subjectType !== 'employee' || !Number.isSafeInteger(subjectOdooId) || subjectOdooId < 1) {
    throw new KPIError('kpi_subject_type_invalid', 400);
  }
  if (organizationId !== DEFAULT_ORGANIZATION_ID) throw new KPIError('kpi_odoo_unavailable', 503);
  let person;
  if (scope) {
    person = scope.subjects.find(({ person }) => person.odooId === subjectOdooId)?.person
      ?? extraKpiSubject(scope, { subjectType, subjectOdooId }, template);
    if (!person) throw new KPIError('forbidden', 403);
  } else {
    const { index, personFor } = await kpiOdooDirectory(organizationId);
    const row = index.byId.get(subjectOdooId);
    if (row?.active) person = personFor(row);
    if (!person) throw new KPIError('kpi_subject_not_found', 404);
  }
  return {
    subjectType,
    subjectId: person.code,
    subjectOdooId,
    subjectName: person.nameArabic || person.nameEnglish || person.odooName,
  };
}

export async function createScorecard({
  organizationId, templateId, period, subjectType, subjectId, subjectName, subjectOdooId, actorId, user,
}) {
  const template = requireTemplate(templateId);
  const month = requirePeriod(period);
  if (template.retired) throw new KPIError('kpi_template_retired', 409);
  const departmentOnly = departmentKpiOnly(user);
  const scope = departmentOnly ? await performanceTeamFor(user) : null;
  if (scope && !scorecardInScope(scope, { subjectType, subjectId, subjectOdooId }, template)) {
    throw new KPIError('forbidden', 403);
  }
  const employee = scope?.subjects.find((person) => subjectType === 'employee' && person.id === String(subjectId));
  const assignedEmployee = extraKpiSubject(scope, { subjectType, subjectId, subjectOdooId }, template);
  const selectedOdooId = subjectOdooId === undefined ? assignedEmployee?.odooId : subjectOdooId;
  let subject;
  if (selectedOdooId !== undefined) {
    subject = await resolveOdooSubject(organizationId, selectedOdooId, subjectType, scope, template);
    const sameEmployee = await findOne('kpiScorecards', (card) => organizationOf(card) === organizationId
      && card.templateId === template.id && card.period === month && card.subjectOdooId === selectedOdooId);
    if (sameEmployee) throw new KPIError('kpi_scorecard_exists', 409, { id: sameEmployee.id });
  } else {
    subject = employee
      ? { subjectType, subjectId: employee.id, subjectName: employee.name }
      : await resolveSubject(organizationId, subjectType, subjectId, subjectName);
  }
  const id = scorecardId(organizationId, template.id, subject.subjectType, subject.subjectId, month);

  const { doc, created } = await createIfAbsent('kpiScorecards', {
    id,
    organizationId,
    templateId: template.id,
    period: month,
    ...subject,
    values: {},
    checks: {},
    incentives: {},
    notes: '',
    status: 'draft',
    createdBy: actorId,
    updatedBy: actorId,
  });
  if (!created) throw new KPIError('kpi_scorecard_exists', 409, { id });
  return publicScorecard(doc, template, { departmentOnly, assessmentFields: await assessmentFieldsFor(doc, template, scope) });
}

export async function updateScorecard({ organizationId, id, patch, actorId, user }) {
  const current = await findOne(
    'kpiScorecards',
    (item) => item.id === String(id) && organizationOf(item) === organizationId
  );
  if (!current) throw new KPIError('kpi_scorecard_not_found', 404);
  const departmentOnly = departmentKpiOnly(user);
  const scope = departmentOnly ? await performanceTeamFor(user) : null;
  if (scope && !scorecardInScope(scope, current, kpiTemplateById(current.templateId))) {
    throw new KPIError('forbidden', 403);
  }
  // A finalised month is the record management signed. Reopen it deliberately
  // rather than letting a stray edit rewrite a grade already acted on.
  if (current.status === 'final') throw new KPIError('kpi_scorecard_final', 409);
  if (patch?.expectedUpdatedAt != null && patch.expectedUpdatedAt !== current.updatedAt) {
    throw new KPIError('kpi_scorecard_conflict', 409);
  }

  const template = requireTemplate(current.templateId);
  if (departmentOnly && patch?.incentives !== undefined) throw new KPIError('forbidden', 403);
  const assessmentFields = await assessmentFieldsFor(current, template, scope);
  const entry = cleanEntry(template, patch, assessmentFields);
  const next = {
    values: entry.values ?? current.values ?? {},
    checks: entry.checks ?? current.checks ?? {},
    incentives: entry.incentives ?? current.incentives ?? {},
    notes: entry.notes ?? current.notes ?? '',
    updatedBy: actorId,
  };
  if (entry.assessmentValues) {
    next.assessmentValues = { ...current.assessmentValues, ...entry.assessmentValues };
    for (const [id, value] of Object.entries(entry.assessmentValues)) {
      if (value === null) delete next.assessmentValues[id];
    }
  }
  const updated = await (await getStore()).update('kpiScorecards', current.id, next, current);
  if (!updated) throw new KPIError('kpi_scorecard_conflict', 409);
  return publicScorecard(updated, template, { departmentOnly, assessmentFields });
}

export async function setScorecardStatus({ organizationId, id, status, actorId }) {
  if (!KPI_STATUSES.includes(status)) throw new KPIError('kpi_status_invalid', 400);
  const current = await findOne(
    'kpiScorecards',
    (item) => item.id === String(id) && organizationOf(item) === organizationId
  );
  if (!current) throw new KPIError('kpi_scorecard_not_found', 404);

  const template = requireTemplate(current.templateId);
  const result = scoreScorecard(template, current);
  // Finalising a half-measured month would publish a grade drawn from whichever
  // rows happened to be filled in, so the completeness rule is enforced here
  // rather than left to the UI.
  if (status === 'final' && !result.completeness.complete) {
    throw new KPIError('kpi_scorecard_incomplete', 409, {
      measured: result.completeness.measured,
      kpis: result.completeness.kpis,
      answered: result.completeness.answered,
      checks: result.completeness.checks,
    });
  }

  const updated = await (await getStore()).update('kpiScorecards', current.id, {
    status,
    finalizedAt: status === 'final' ? now() : null,
    finalizedBy: status === 'final' ? actorId : null,
    updatedBy: actorId,
  }, current);
  if (!updated) throw new KPIError('kpi_scorecard_conflict', 409);
  return publicScorecard(updated, template, { assessmentFields: await assessmentFieldsFor(updated, template) });
}

export async function deleteScorecard({ organizationId, id }) {
  const current = await findOne(
    'kpiScorecards',
    (item) => item.id === String(id) && organizationOf(item) === organizationId
  );
  if (!current) throw new KPIError('kpi_scorecard_not_found', 404);
  if (current.status === 'final') throw new KPIError('kpi_scorecard_final', 409);
  if (!await (await getStore()).remove('kpiScorecards', current.id, current)) {
    throw new KPIError('kpi_scorecard_conflict', 409);
  }
  return { id: current.id };
}
