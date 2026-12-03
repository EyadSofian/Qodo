import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERMISSIONS } from '../shared/permissions.js';
import { kpiTemplateById } from '../shared/kpi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = 48_000 + Math.floor(Math.random() * 1_000);
const ORIGIN = `http://127.0.0.1:${PORT}`;

let dataDirectory;
let server;
let adminCookie;
let memberCookie;
let observerCookie;
let memberId;
let odoo;

const accountingTemplates = ['receivables', 'banks', 'treasury'].map((role) => ({
  id: 'accounting_' + role + '_oct26', department: 'finance', audience: 'employee',
  ar: 'بطاقة اختبار', en: 'Test ' + role, descAr: 'اختبار', descEn: 'Test',
  sourceFile: 'Test workbook', checklistMode: 'none', scoringMode: 'accounting_workbook',
  groups: [{
    id: 'indicators', ar: 'المؤشرات', en: 'Indicators', weight: 100, minimumRatio: null, incentiveBands: null, checklist: [],
    kpis: ['row-1', 'row-2'].map(id => ({ id, ar: id, weight: 1, target: 100, direction: 'higher', unit: '%', inputScale: 1, bands: null, source: 'Test verification' })),
  }],
}));

const learningTemplate = {
  id: 'instructional_designer', department: 'elearning', audience: 'employee',
  ar: 'مصمم تعليمي', en: 'Instructional Designer (ID)',
  descAr: 'قالب اختباري', descEn: 'Test template', sourceFile: 'Test catalogue', checklistMode: 'none',
  groups: [{
    id: 'delivery', ar: 'التسليم', en: 'Delivery', weight: 100, minimumRatio: null, incentiveBands: null, checklist: [],
    kpis: [{
      id: 'ID-01', ar: 'التسليم', en: 'Delivery', weight: 100, target: 0.5,
      direction: 'higher', unit: 'نسبة', inputScale: 100, bands: null,
    }],
  }],
};

const learningManagerTemplate = { ...learningTemplate, id: 'elearning_manager', audience: 'manager' };
const supportTemplate = { ...learningTemplate, id: 'learning_moderator' };
const videoTemplate = { ...learningTemplate, id: 'learning_video_editor' };
const idProfiles = {
  assignments: [
    { odooId: 406, templateIds: ['learning_moderator'], aliases: ['متخصص الموقع'] },
    { odooId: 403, templateIds: ['learning_video_editor'] },
  ],
  managerDepartmentId: 101,
  employees: [
    { odooId: 404, fields: [{ id: 'course-count', ar: 'عدد الدورات', en: 'Course count', type: 'count' }] },
    { odooId: 406, fields: [{ id: 'website-work', ar: 'تطوير الموقع', en: 'Website development', type: 'text', group: 'development' }] },
  ],
};

const odooEmployees = [
  { id: 600, name: 'Reporting Supervisor', active: true, work_email: 'team-viewer@test.local', department_id: false },
  { id: 601, name: 'Reporting Employee', active: true, department_id: [102, 'Sales'], parent_id: [600, 'Reporting Supervisor'] },
  { id: 401, name: 'Department Manager', active: true, work_email: 'kpi-manager@test.local', department_id: [101, 'E-Learning'] },
  { id: 402, name: 'Instructional Designer', active: true, work_email: 'same@test.local', department_id: [103, 'Instructional Design'] },
  { id: 403, name: 'Other Department', active: true, work_email: 'other@test.local', department_id: [102, 'Sales'], parent_id: [401, 'Department Manager'] },
  { id: 404, name: 'أحمد المِصري', active: true, registration_number: '704', department_id: [102, 'Sales'] },
  { id: 405, name: 'Archived Designer', active: false, department_id: [103, 'Instructional Design'] },
  { id: 501, name: 'Accounting Manager', active: true, work_email: 'accounting@test.local', department_id: [201, 'ACCOUNTING DEPARTMENT'] },
  { id: 502, name: 'Treasury Accountant', active: true, department_id: [201, 'ACCOUNTING DEPARTMENT'], parent_id: [501, 'Accounting Manager'] },
  { id: 406, name: 'Website Specialist', active: true, department_id: [102, 'Sales'] },
];

const odooDepartments = [
  { id: 201, name: 'ACCOUNTING DEPARTMENT', active: true, parent_id: false, manager_id: false },
  { id: 101, name: 'E-Learning', active: true, manager_id: [401, 'Department Manager'], parent_id: false },
  { id: 102, name: 'Sales', active: true, manager_id: false, parent_id: false },
  { id: 103, name: 'Instructional Design', active: true, manager_id: [401, 'Department Manager'], parent_id: [101, 'E-Learning'] },
];

before(async () => {
  odoo = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const rpc = JSON.parse(body);
    const [, , , model, method] = rpc.params.args;
    const records = model === 'hr.department' ? odooDepartments : model === 'hr.employee' ? odooEmployees : [];
    const result = method === 'fields_get'
      ? Object.fromEntries(records.flatMap((row) => Object.keys(row).map((field) => [field, {}])))
      : method === 'search_read' ? records : [];
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  });
  await new Promise((resolve) => odoo.listen(0, '127.0.0.1', resolve));
  dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'qodo-kpi-test-'));
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDirectory,
      PORT: String(PORT),
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminPass123!',
      SESSION_SECRET: 'kpi-test-session-secret-1234567890123',
      SSO_SECRET: 'kpi-test-sso-secret-1234567890123456',
      OPENAI_API_KEY: '',
      ODOO_URL: `http://127.0.0.1:${odoo.address().port}`,
      ODOO_DB: 'test',
      ODOO_LOGIN: 'app',
      ODOO_API_KEY: 'test-key',
      ODOO_UID: '1',
      KPI_EXTRA_TEMPLATES_JSON: JSON.stringify([learningTemplate, learningManagerTemplate, supportTemplate, videoTemplate, ...accountingTemplates]),
      KPI_ID_PRODUCTIVITY_PROFILES_JSON: JSON.stringify(idProfiles),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let errors = '';
  server.stderr.on('data', (chunk) => { errors += chunk.toString(); });
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      if ((await fetch(`${ORIGIN}/api/health`)).ok) return;
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`KPI test server did not start.\n${errors}`);
});

after(async () => {
  if (server && !server.killed) server.kill();
  if (odoo) await new Promise((resolve) => odoo.close(resolve));
  if (dataDirectory?.startsWith(os.tmpdir())) {
    await fs.rm(dataDirectory, { recursive: true, force: true });
  }
});

test('department KPI editors can file draft measurements and evidence only inside their Odoo department', async () => {
  const email = 'kpi-manager@test.local';
  const password = 'DepartmentKpi123!';
  const admin = await login('admin@test.local', 'AdminPass123!');
  const editor = await request('/users', {
    method: 'POST', cookie: admin,
    body: {
      name: 'Department Manager', email, password, role: 'member', department: 'training',
      permissions: [PERMISSIONS.APPS_VIEW, PERMISSIONS.HR_KPI_DEPARTMENT_EDIT, PERMISSIONS.HR_RECRUITMENT_REQUEST, PERMISSIONS.HR_MANAGE],
    },
  });
  assert.equal(editor.status, 201);
  const cookie = await login(email, password);
  const { data: { access } } = await request('/hr/access', { cookie });
  assert.equal(access.departmentKpiOnly, true);
  assert.equal(access.performanceOnly, true);
  assert.equal(access.requests, false);
  for (const path of ['/hr/people', '/hr/performance', '/hr/recruitment/requests', '/hr/payroll']) {
    assert.equal((await request(path, { cookie })).status, 403, path);
  }

  const templateId = 'instructional_designer';
  const period = '2026-11';
  const catalogue = await request('/kpi/catalogue', { cookie });
  assert.deepEqual(catalogue.data.templates.map(({ id }) => id), [templateId, 'elearning_manager', supportTemplate.id, videoTemplate.id]);
  const crossDepartmentCard = await request('/kpi/scorecards', {
    method: 'POST', cookie: admin,
    body: { templateId: 'hr_manager', period, subjectId: editor.data.user.id, subjectType: 'user' },
  });
  assert.equal(crossDepartmentCard.status, 201);
  const crossPath = `/kpi/scorecards/${crossDepartmentCard.data.scorecard.id}`;
  assert.equal((await request(crossPath, { cookie: admin })).status, 200);
  assert.equal((await request(crossPath, { cookie })).status, 403);
  assert.equal((await request(crossPath, { method: 'PATCH', cookie, body: { notes: 'wrong department' } })).status, 403);
  assert.equal((await request('/kpi/scorecards', {
    method: 'POST', cookie, body: { templateId: 'hr_manager', period, subjectId: 'o402', subjectType: 'employee' },
  })).status, 403);
  const createDraft = (subjectId, subjectType = 'employee') => request('/kpi/scorecards', {
    method: 'POST', cookie, body: { templateId, period, subjectId, subjectType },
  });
  assert.equal((await createDraft('o403')).status, 403);
  assert.equal((await createDraft('Some name', 'record')).status, 403);
  const search = (query, selectedTemplate = templateId) => {
    const params = new URLSearchParams({ templateId: selectedTemplate, q: query });
    return request(`/kpi/subjects?${params}`, { cookie });
  };
  const found = await search('designer instructional');
  assert.equal(found.status, 200);
  assert.deepEqual(found.data.employees.map(({ odooId, department }) => [odooId, department]), [[402, 'Instructional Design']]);
  assert.deepEqual((await search('Other Department')).data.employees, []);
  assert.deepEqual((await search('Archived Designer')).data.employees, []);
  assert.equal((await search('Other Department', 'hr_manager')).status, 403);

  const createOdooDraft = (subjectOdooId) => request('/kpi/scorecards', {
    method: 'POST', cookie, body: { templateId, period, subjectType: 'employee', subjectOdooId },
  });
  assert.equal((await createOdooDraft(403)).status, 403);
  const repeated = await Promise.all([createOdooDraft(402), createOdooDraft(402)]);
  assert.deepEqual(repeated.map(({ status }) => status).sort(), [201, 409]);
  const card = repeated.find(({ status }) => status === 201).data.scorecard;
  assert.equal(card.subjectName, 'Instructional Designer');
  assert.equal(card.subjectOdooId, 402);
  assert.equal(card.subjectId, 'o402');
  assert.equal((await createDraft('o402')).status, 409);
  const path = `/kpi/scorecards/${card.id}`;
  const edit = (body) => request(path, { method: 'PATCH', cookie, body });
  const measured = await edit({ values: {
    'ID-01': { actual: 0.4, note: 'https://engosoft.com/evidence' },
  } });
  assert.equal(measured.status, 200);
  assert.equal(measured.data.scorecard.values['ID-01'].note, 'https://engosoft.com/evidence');
  assert.equal(measured.data.scorecard.result.approved.percent, 80);
  assert.equal(measured.data.scorecard.incentives, undefined);
  assert.equal((await edit({ notes: 'Outdated', expectedUpdatedAt: 'earlier' })).status, 409);
  assert.equal((await edit({ incentives: {} })).status, 403);
  assert.equal((await request(path, { method: 'DELETE', cookie })).status, 403);
  assert.equal((await request(`${path}/status`, { method: 'POST', cookie, body: { status: 'final' } })).status, 403);

  const overview = await request('/kpi/overview', { cookie });
  assert.deepEqual(overview.data.departmentSubjects.map(({ id }) => id), ['o401', 'o402']);
  assert.deepEqual(overview.data.templates.map(({ id, department }) => [id, department]), [
    [templateId, 'elearning'], ['elearning_manager', 'elearning'], [supportTemplate.id, 'elearning'], [videoTemplate.id, 'elearning'],
  ]);
  assert.ok(overview.data.departmentSubjects.every(({ department }) => department === 'elearning'));
  assert.deepEqual(overview.data.scorecards.map(({ id }) => id), [card.id]);
});

test('the sector manager can fill named productivity and common ID fields without cross-template HR access', async () => {
  const cookie = await login('kpi-manager@test.local', 'DepartmentKpi123!');
  const requestCard = (subjectOdooId, templateId = 'instructional_designer') => request('/kpi/scorecards', {
    method: 'POST', cookie,
    body: { templateId, period: '2027-01', subjectType: 'employee', subjectOdooId },
  });
  const searchNamed = (templateId) => request('/kpi/subjects?' + new URLSearchParams({ templateId, q: 'Website Specialist' }), { cookie });
  assert.deepEqual((await searchNamed('instructional_designer')).data.employees.map(({ odooId }) => odooId), [406]);
  assert.deepEqual((await searchNamed('elearning_manager')).data.employees, []);
  const aliasSearch = await request('/kpi/subjects?' + new URLSearchParams({
    templateId: supportTemplate.id, q: 'متخصص الموقع',
  }), { cookie });
  assert.deepEqual(aliasSearch.data.employees.map(({ odooId }) => odooId), [406]);
  assert.equal((await requestCard(406, supportTemplate.id)).status, 201);
  assert.equal((await requestCard(406, videoTemplate.id)).status, 403);
  assert.equal((await requestCard(403, videoTemplate.id)).status, 201);
  assert.equal((await requestCard(403, supportTemplate.id)).status, 403);

  assert.equal((await requestCard(404, 'elearning_manager')).status, 403);
  assert.equal((await requestCard(403)).status, 403);

  const courseCard = await requestCard(404);
  assert.equal(courseCard.status, 201);
  const { scorecard } = courseCard.data;
  assert.deepEqual(scorecard.assessment.fields.map(({ id, section }) => [id, section]), [
    ['course-count', 'productivity'], ['attitude', 'attitude'], ['impression', 'impression'],
  ]);
  const path = '/kpi/scorecards/' + scorecard.id;
  const edit = (assessmentValues) => request(path, { method: 'PATCH', cookie, body: { assessmentValues } });
  assert.equal((await edit({ 'course-count': -1 })).status, 400);
  assert.equal((await edit({ 'course-count': 2.5 })).status, 400);
  assert.equal((await edit({ 'website-work': 'Wrong employee' })).status, 400);
  assert.equal((await edit({ 'course-count': 0, attitude: ' Works well with peers ' })).status, 200);
  assert.equal((await edit({ impression: 'Steady progress' })).status, 200);
  const saved = (await request(path, { cookie })).data.scorecard;
  assert.deepEqual(saved.assessment.values, { 'course-count': 0, attitude: 'Works well with peers', impression: 'Steady progress' });
  assert.equal(saved.result.approved.percent, scorecard.result.approved.percent);
  assert.equal((await edit({ attitude: null })).data.scorecard.assessment.values.attitude, undefined);
  const overview = (await request('/kpi/overview', { cookie })).data;
  assert.ok(overview.scorecards.some(({ id }) => id === scorecard.id));
  assert.ok(!overview.departmentSubjects.some(({ id }) => id === scorecard.subjectId));

  const website = await requestCard(406);
  assert.equal(website.status, 201);
  assert.deepEqual(website.data.scorecard.assessment.fields.map(({ id }) => id), ['website-work', 'attitude', 'impression']);
  const other = await requestCard(402);
  assert.equal(other.status, 201);
  assert.deepEqual(other.data.scorecard.assessment.fields.map(({ id }) => id), ['attitude', 'impression']);

  const managerCard = await requestCard(402, 'elearning_manager');
  assert.equal(managerCard.status, 201);
  assert.equal(managerCard.data.scorecard.assessment, undefined);
  assert.equal((await request('/kpi/scorecards/' + managerCard.data.scorecard.id, {
    method: 'PATCH', cookie, body: { assessmentValues: { attitude: 'Out of template' } },
  })).status, 400);
});

async function request(pathname, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(`${ORIGIN}/api${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? null };
}

async function login(email, password) {
  const result = await request('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.cookie;
}

test('the catalogue is readable by anyone signed in and filing a card is not', async () => {
  adminCookie = await login('admin@test.local', 'AdminPass123!');

  const created = await request('/users', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      name: 'KPI Member', email: 'member@test.local', password: 'Member123!',
      role: 'member', department: 'hr',
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  memberId = created.data.user.id;

  const observer = await request('/users', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      name: 'KPI Observer', email: 'observer@test.local', password: 'Observer123!',
      role: 'member', department: 'hr',
      permissions: [PERMISSIONS.APPS_VIEW, PERMISSIONS.TASKS_VIEW, PERMISSIONS.HR_VIEW],
    },
  });
  assert.equal(observer.status, 201, JSON.stringify(observer.data));

  memberCookie = await login('member@test.local', 'Member123!');
  observerCookie = await login('observer@test.local', 'Observer123!');

  assert.equal((await request('/kpi/catalogue')).status, 401);
  const catalogue = await request('/kpi/catalogue', { cookie: memberCookie });
  assert.equal(catalogue.status, 200);
  assert.deepEqual(catalogue.data.templates.filter(({ department }) => department === 'elearning'), [
    learningTemplate, learningManagerTemplate, supportTemplate, videoTemplate,
  ]);

  // Reading the catalogue is not permission to grade anyone with it.
  const refused = await request('/kpi/scorecards', {
    method: 'POST', cookie: memberCookie,
    body: { templateId: 'hr_manager', period: '2026-07', subjectType: 'user', subjectId: memberId },
  });
  assert.equal(refused.status, 403);
  const observerRefused = await request('/kpi/scorecards', {
    method: 'POST', cookie: observerCookie,
    body: { templateId: 'hr_manager', period: '2026-07', subjectType: 'user', subjectId: memberId },
  });
  assert.equal(observerRefused.status, 403, 'hr.view alone must not be able to file a scorecard');
});

test('HR finds Arabic Odoo names and assigns cards to employees without a Qodo HR record', async () => {
  const params = new URLSearchParams({ q: 'احمد المصري', templateId: 'sales_operations_manager' });
  const path = `/kpi/subjects?${params}`;
  assert.equal((await request(path, { cookie: memberCookie })).status, 403);
  assert.equal((await request(path, { cookie: observerCookie })).status, 403);
  const found = await request(path, { cookie: adminCookie });
  assert.equal(found.status, 200);
  assert.deepEqual(found.data.employees.map(({ odooId, employeeCode }) => [odooId, employeeCode]), [[404, '704']]);
  const body = { templateId: 'sales_operations_manager', period: '2026-12', subjectType: 'employee' };
  assert.equal((await request('/kpi/scorecards', { method: 'POST', cookie: adminCookie, body: { ...body, subjectOdooId: 405 } })).status, 404);
  const created = await request('/kpi/scorecards', { method: 'POST', cookie: adminCookie, body: { ...body, subjectOdooId: 404 } });
  assert.equal(created.status, 201);
  assert.equal(created.data.scorecard.subjectOdooId, 404);
  assert.equal(created.data.scorecard.subjectId, '704');
  const read = await request(`/kpi/scorecards/${created.data.scorecard.id}`, { cookie: adminCookie });
  assert.equal(read.data.scorecard.subjectOdooId, 404);
});

test('a scorecard scores what was recorded and refuses what the template does not declare', async () => {
  const created = await request('/kpi/scorecards', {
    method: 'POST', cookie: adminCookie,
    body: { templateId: 'hr_manager', period: '2026-07', subjectType: 'user', subjectId: memberId },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { id } = created.data.scorecard;
  assert.equal(created.data.scorecard.status, 'draft');
  assert.equal(created.data.scorecard.result.approved.percent, null);

  // The same person, template and month is one record, not two.
  const duplicate = await request('/kpi/scorecards', {
    method: 'POST', cookie: adminCookie,
    body: { templateId: 'hr_manager', period: '2026-07', subjectType: 'user', subjectId: memberId },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error, 'kpi_scorecard_exists');

  const bogus = await request(`/kpi/scorecards/${id}`, {
    method: 'PATCH', cookie: adminCookie, body: { values: { 'kpi-not-real': { actual: 1 } } },
  });
  assert.equal(bogus.status, 400);
  assert.equal(bogus.data.error, 'kpi_unknown_indicator');

  const badState = await request(`/kpi/scorecards/${id}`, {
    method: 'PATCH', cookie: adminCookie, body: { checks: { 'chk-1-1': 'excellent' } },
  });
  assert.equal(badState.status, 400);
  assert.equal(badState.data.error, 'kpi_check_state_invalid');

  const scored = await request(`/kpi/scorecards/${id}`, {
    method: 'PATCH', cookie: adminCookie,
    body: {
      values: {
        'kpi-1-1': { actual: 5 }, 'kpi-1-2': { actual: 3 },
        'kpi-1-3': { actual: 4 }, 'kpi-1-4': { actual: 5 },
      },
    },
  });
  assert.equal(scored.status, 200, JSON.stringify(scored.data));
  const planning = scored.data.scorecard.result.groups.find((group) => group.id === 'axis-1');
  assert.ok(Math.abs(planning.score - 19) < 1e-6, `planning axis scored ${planning.score}`);
  // The four untouched axes stay out of the denominator instead of scoring zero.
  assert.equal(scored.data.scorecard.result.approved.max, 20);
  assert.equal(Math.round(scored.data.scorecard.result.approved.percent), 95);
  assert.equal(scored.data.scorecard.result.completeness.complete, false);
});

test('finalising is refused until every row is answered, and then the record locks', async () => {
  const template = kpiTemplateById('personnel_specialist');
  const created = await request('/kpi/scorecards', {
    method: 'POST', cookie: adminCookie,
    body: { templateId: template.id, period: '2026-07', subjectType: 'user', subjectId: memberId },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { id } = created.data.scorecard;

  const tooEarly = await request(`/kpi/scorecards/${id}/status`, {
    method: 'POST', cookie: adminCookie, body: { status: 'final' },
  });
  assert.equal(tooEarly.status, 409);
  assert.equal(tooEarly.data.error, 'kpi_scorecard_incomplete');

  const filled = await request(`/kpi/scorecards/${id}`, {
    method: 'PATCH', cookie: adminCookie,
    body: {
      values: Object.fromEntries(
        template.groups.flatMap((group) => group.kpis.map((kpi) => [kpi.id, { actual: 1 }]))
      ),
      checks: Object.fromEntries(
        template.groups.flatMap((group) => group.checklist.map((item) => [item.id, 'done']))
      ),
    },
  });
  assert.equal(filled.status, 200, JSON.stringify(filled.data));
  assert.equal(filled.data.scorecard.result.completeness.complete, true);
  assert.equal(Math.round(filled.data.scorecard.result.approved.percent), 100);

  const finalised = await request(`/kpi/scorecards/${id}/status`, {
    method: 'POST', cookie: adminCookie, body: { status: 'final' },
  });
  assert.equal(finalised.status, 200, JSON.stringify(finalised.data));
  assert.equal(finalised.data.scorecard.status, 'final');
  assert.ok(finalised.data.scorecard.finalizedAt);

  // A signed month does not quietly accept another edit, or a delete.
  const locked = await request(`/kpi/scorecards/${id}`, {
    method: 'PATCH', cookie: adminCookie, body: { values: { [template.groups[0].kpis[0].id]: { actual: 0 } } },
  });
  assert.equal(locked.status, 409);
  assert.equal(locked.data.error, 'kpi_scorecard_final');
  assert.equal((await request(`/kpi/scorecards/${id}`, { method: 'DELETE', cookie: adminCookie })).status, 409);

  const reopened = await request(`/kpi/scorecards/${id}/status`, {
    method: 'POST', cookie: adminCookie, body: { status: 'draft' },
  });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.data.scorecard.status, 'draft');
  assert.equal(reopened.data.scorecard.finalizedAt, null);
});

test('a member reads their own scorecard and nobody else’s', async () => {
  const other = await request('/users', {
    method: 'POST', cookie: adminCookie,
    body: { name: 'Other Person', email: 'other@test.local', password: 'Other1234!', role: 'member', department: 'hr' },
  });
  assert.equal(other.status, 201, JSON.stringify(other.data));

  const theirs = await request('/kpi/scorecards', {
    method: 'POST', cookie: adminCookie,
    body: { templateId: 'marketing_manager', period: '2026-07', subjectType: 'user', subjectId: other.data.user.id },
  });
  assert.equal(theirs.status, 201);

  const overview = await request('/kpi/overview', { cookie: memberCookie });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.permissions.selfOnly, true);
  assert.ok(overview.data.templates.some(({ id }) => id === 'instructional_designer'));
  assert.ok(overview.data.scorecards.length >= 1);
  assert.ok(
    overview.data.scorecards.every((card) => card.subjectId === memberId),
    'a self-only member must not see another person in the list'
  );
  // The list view withholds the raw entry, and a direct read of somebody
  // else's card is refused outright.
  assert.equal(overview.data.scorecards[0].values, undefined);
  assert.equal((await request(`/kpi/scorecards/${theirs.data.scorecard.id}`, { cookie: memberCookie })).status, 403);

  // hr.view is enough to read the whole organisation's cards.
  const observed = await request('/kpi/overview', { cookie: observerCookie });
  assert.equal(observed.status, 200);
  assert.equal(observed.data.permissions.selfOnly, false);
  assert.ok(observed.data.scorecards.length >= 3);
  assert.equal(
    (await request(`/kpi/scorecards/${theirs.data.scorecard.id}`, { cookie: observerCookie })).status,
    200
  );
});

test('an unknown template, month or subject is rejected before anything is stored', async () => {
  const cases = [
    [{ templateId: 'nope', period: '2026-07', subjectType: 'user', subjectId: memberId }, 400, 'kpi_template_unknown'],
    [{ templateId: 'hr_manager', period: '2026-13', subjectType: 'user', subjectId: memberId }, 400, 'kpi_period_invalid'],
    [{ templateId: 'hr_manager', period: 'July', subjectType: 'user', subjectId: memberId }, 400, 'kpi_period_invalid'],
    [{ templateId: 'hr_manager', period: '2026-07', subjectType: 'ghost', subjectId: memberId }, 400, 'kpi_subject_type_invalid'],
    [{ templateId: 'hr_manager', period: '2026-07', subjectType: 'user', subjectId: 'missing' }, 404, 'kpi_subject_not_found'],
    [{ templateId: 'hr_manager', period: '2026-07', subjectType: 'employee', subjectId: '611' }, 404, 'kpi_subject_not_found'],
  ];
  for (const [body, status, code] of cases) {
    const result = await request('/kpi/scorecards', { method: 'POST', cookie: adminCookie, body });
    assert.equal(result.status, status, `${JSON.stringify(body)} -> ${JSON.stringify(result.data)}`);
    assert.equal(result.data.error, code);
  }
});


test('accounting editor uses workbook templates while legacy cards keep their definitions', async () => {
  const admin = await login('admin@test.local', 'AdminPass123!');
  const added = await request('/users', { method: 'POST', cookie: admin, body: {
    name: 'Accounting Manager', email: 'accounting@test.local', password: 'Accounting123!',
    department: 'finance', role: 'member', permissions: [PERMISSIONS.APPS_VIEW, PERMISSIONS.HR_KPI_DEPARTMENT_EDIT],
  } });
  assert.equal(added.status, 201);
  const cookie = await login('accounting@test.local', 'Accounting123!');
  const catalogue = await request('/kpi/catalogue', { cookie });
  assert.equal(catalogue.data.templates.filter(t => !t.retired).length, 3);
  assert.ok(catalogue.data.templates.filter(t => t.retired).length === 6);
  assert.ok(catalogue.data.templates.every(({ department }) => department === 'finance'));
  const overview = await request('/kpi/overview', { cookie });
  assert.deepEqual(overview.data.departmentSubjects.map(({ id }) => id), ['o501', 'o502']);
  const query = (q) => '/kpi/subjects?' + new URLSearchParams({ q, templateId: 'accounting_treasury_oct26' });
  assert.deepEqual((await request(query('Treasury'), { cookie })).data.employees.map(({ odooId }) => odooId), [502]);
  assert.deepEqual((await request(query('Instructional'), { cookie })).data.employees, []);
  const create = (subjectOdooId) => request('/kpi/scorecards', { method: 'POST', cookie, body: {
    templateId: 'accounting_treasury_oct26', period: '2026-11', subjectType: 'employee', subjectOdooId,
  } });
  assert.equal((await create(402)).status, 403);
  const created = await create(502);
  assert.equal(created.status, 201);
  const updated = await request('/kpi/scorecards/' + created.data.scorecard.id, { method: 'PATCH', cookie,
    body: { values: { 'row-1': { actual: 100 }, 'row-2': { actual: 100 } } },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.scorecard.result.approved.percent, 100);
  const cardPath = '/kpi/scorecards/' + created.data.scorecard.id;
  const invalid = await request(cardPath, { method: 'PATCH', cookie, body: { values: { 'row-1': { target: 0, actual: 50 } } } });
  assert.equal(invalid.status, 400);
  const partial = await request(cardPath, { method: 'PATCH', cookie, body: { values: { 'row-1': { target: 200, actual: 100 }, 'row-2': { actual: 50 } } } });
  assert.equal(partial.data.scorecard.result.workbook.totalTarget, 300);
  assert.equal(partial.data.scorecard.result.approved.percent, 50);
  const legacy = await request('/kpi/scorecards', { method: 'POST', cookie, body: {
    templateId: 'treasury_accountant', period: '2026-11', subjectType: 'employee', subjectOdooId: 502,
  } });
  assert.equal(legacy.status, 409);
  assert.equal(legacy.data.error, 'kpi_template_retired');

  assert.equal((await request('/hr/payroll', { cookie })).status, 403);
});


test('a reporting supervisor sees their Odoo roster and monthly cards without another team or HR edit access', async () => {
  const admin = await login('admin@test.local', 'AdminPass123!');
  const result = await request('/users', { method: 'POST', cookie: admin, body: {
    name: 'Reporting Supervisor', email: 'team-viewer@test.local', password: 'TeamViewer123!', role: 'member',
    permissions: [PERMISSIONS.APPS_VIEW, PERMISSIONS.HR_PERFORMANCE_TEAM_VIEW],
  }});
  assert.equal(result.status, 201);
  const cookie = await login('team-viewer@test.local', 'TeamViewer123!');
  const ownCard = await request('/kpi/scorecards', { method: 'POST', cookie: admin, body: {
    templateId: 'instructional_designer', period: '2026-11', subjectType: 'employee', subjectOdooId: 601,
  }});
  assert.equal(ownCard.status, 201);
  const overview = await request('/kpi/overview', { cookie });
  assert.equal(overview.status, 200);
  assert.deepEqual(overview.data.teamSubjects.map(person => person.name), ['Reporting Employee']);
  assert(overview.data.scorecards.some(card => card.id === ownCard.data.scorecard.id));
  assert(overview.data.scorecards.every(card => card.subjectOdooId === 601));
  assert.equal(overview.data.permissions.canManage, false);
  assert.equal((await request('/kpi/scorecards/' + ownCard.data.scorecard.id, {method:'PATCH', cookie, body:{notes:'change'}})).status,403);
  assert.equal((await request('/hr/payroll', {cookie})).status,403);
});
