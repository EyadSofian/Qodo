import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { PERMISSIONS } from '../shared/permissions.js';
import { MAX_HR_WORKBOOK_BYTES } from './hrWorkbook.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = 47_000 + Math.floor(Math.random() * 1_000);
const ORIGIN = `http://127.0.0.1:${PORT}`;

let dataDirectory;
let server;
let adminCookie;
let employeeCookie;
let observerCookie;
let payrollCookie;

before(async () => {
  dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'qodo-hr-test-'));
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDirectory,
      PORT: String(PORT),
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminPass123!',
      SESSION_SECRET: 'hr-test-session-secret-1234567890123',
      SSO_SECRET: 'hr-test-sso-secret-1234567890123456',
      HR_TELEGRAM_WEBHOOK_SECRET: 'hr-webhook-secret-123456',
      HR_TELEGRAM_CHAT_IDS: '12345',
      HR_FX_LIVE: 'off',
      OPENAI_API_KEY: '',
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
  throw new Error(`HR test server did not start.\n${errors}`);
});

after(async () => {
  if (server && !server.killed) server.kill();
  if (dataDirectory?.startsWith(os.tmpdir())) {
    await fs.rm(dataDirectory, { recursive: true, force: true });
  }
});

async function request(pathname, { method = 'GET', body, cookie, headers = {}, raw = false } = {}) {
  const response = await fetch(`${ORIGIN}/api${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return {
    status: response.status,
    data,
    cookie: response.headers.get('set-cookie')?.split(';')[0] ?? null,
  };
}

async function login(email, password) {
  const result = await request('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.cookie;
}

async function createUser(body) {
  const result = await request('/users', { method: 'POST', body, cookie: adminCookie });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.user;
}

async function workbookBuffer(kind) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(kind === 'master' ? 'Engosoft Data-Base' : 'Sheet1');
  if (kind === 'master') {
    sheet.addRow(['Company Information']);
    sheet.addRow([
      'Emp ID', 'Name English', 'Name', 'Sector', 'Department', 'Title', 'Direct Manager',
      'Hiring Date', 'Employee Status', 'Company Email address', 'Personal Mail', 'Mobile Number',
      'National ID', 'Gender', 'Birth Date', 'Address', 'CIB Name', 'CIB Status', 'CIB Number',
      'Document Rate', 'ID', 'Photo', 'CV',
    ]);
    sheet.addRow([
      611, 'Eyad Employee', 'إياد الموظف', 'Technology', 'AI', 'AI Engineer', 'CEO',
      new Date('2026-01-15'), 'Active', 'member@test.local', 'personal@test.local', '01000000000',
      '29901011234567', 'Male', new Date('1999-01-01'), 'Cairo', 'CIB', 'Active', '10001',
      0.6, 1, 1, 1,
    ]);
    sheet.addRow([
      307, 'Former Employee', 'موظف سابق', 'Development', 'Odoo', 'Implementor', 'Manager',
      new Date('2024-01-01'), 'In-Active', 'former@test.local', '', '', '28801011234567',
      'Male', new Date('1988-01-01'), 'Giza', '', '', '', 0.2, 1, 0, 0,
    ]);
  } else if (kind === 'payroll') {
    sheet.addRow(['NO.', 'Emp ID', 'Name English', 'Title', 'KPI`S CONT', 'Department', 'Hiring Date', 'status', new Date('2026-08-01')]);
    sheet.addRow([null, null, null, null, null, null, null, null, new Date('2026-08-01'), 'KPI`S ', 'Total']);
    sheet.addRow(['1', 611, 'Eyad Employee', 'AI Engineer', 'YES', 'AI', new Date('2026-01-15'), 'Active', 27_500, 2_500, 30_000]);
    // The real sheet merges every plain heading across both header rows.
    for (const column of 'ABCDEFGH') sheet.mergeCells(`${column}1:${column}2`);
  } else if (kind === 'organization') {
    sheet.addRow(['Emp ID', 'Employee Name', 'Department', 'Job Name', 'Team Leader', 'Supervisor', 'Manager']);
    sheet.addRow([307, 'Former Employee', 'Odoo', 'Implementor', '-', '-', '-']);
    sheet.addRow([611, 'Eyad Employee', 'AI', 'AI Engineer', '-', '-', 'Former Employee']);
  } else if (kind === 'leave') {
    sheet.name = 'Annual Balance';
    sheet.addRow([
      'Staff ID', 'Agent Name', 'Project', 'Hiring date', 'Status', 'Team Leader', 'Supervisor',
      'Transferred Balance From 2025', '2026 current balance', 'YTD limit', 'Total Remaining',
      'Sick Balance', 'Total Sick Consumption', 'Remaining Sick',
      'Total Consumption per Employee', 'Remaining',
    ]);
    sheet.addRow([611, 'Eyad Employee', 'AI Engineer', new Date('2026-01-15'), 'Active', 'Lead', 'Manager', 2, 21, 14, 12, 7, 1, 6, 4, 10]);
    const updates = workbook.addWorksheet('Updates');
    updates.addRow(['Staff ID', 'Agent Name', 'Date', 'Code', 'Comment']);
    updates.addRow([611, 'Eyad Employee', new Date('2026-08-01'), 'Annual', 'Vacation']);
    updates.addRow([611, 'Eyad Employee', new Date('2026-08-15'), 'Half Annual', 'Half day']);
  } else if (kind === 'offices') {
    sheet.name = 'مكتب ا';
    sheet.addRow(['اسم المكتب', 'عدد الوحدات', 'اسماء الموجودين', 'عدد الوحدات المتاحة', 'تعديلات']);
    sheet.addRow(['HR Test Room', 2, 'اياد', 1, 'Current allocation']);
  } else {
    sheet.addRow(['Recruitment requests 8-2026']);
    sheet.addRow([
      'NO.', 'Total', 'Number needed', 'Accepted NUMB.', 'FeedBack', 'Department',
      'Vacancy Reason', 'Status', 'priority', 'Seniority', 'Location', 'Assigned to I',
      'Assigned to II', 'Hiring Period', 'Active Date', 'Due date / Time of hire',
      'Actual Hiring Date', 'Received Requirements', 'Published', 'Received Candidate',
      'Salary Range', 'Actual Salary', 'Interviewer', 'Validation',
    ]);
    sheet.addRow([
      1, 'Vedio LMS TeamLeader', 1, 0, 'Urgent', 'AI', 'Replacement', 'Active', 'High', 'Senior',
      'Cairo', 'Karim', '', 15, new Date('2026-08-20'), new Date('2026-09-04'), '',
      'Done', 'Done', 'Wiat', '20k-30k', '', 'Eyad', 'Approved',
    ]);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('HR imports reconcile on employee code and preserve least-privilege profiles', async () => {
  adminCookie = await login('admin@test.local', 'AdminPass123!');
  const employee = await createUser({
    name: 'Eyad Employee', email: 'member@test.local', password: 'Member123!', role: 'member', department: 'general',
  });
  await createUser({
    name: 'HR Observer', email: 'observer@test.local', password: 'Observer123!', role: 'member', department: 'hr',
    permissions: [PERMISSIONS.APPS_VIEW, PERMISSIONS.TASKS_VIEW, PERMISSIONS.HR_VIEW],
  });
  await createUser({
    name: 'Payroll Owner', email: 'payroll@test.local', password: 'Payroll123!', role: 'member', department: 'hr',
    permissions: [
      PERMISSIONS.APPS_VIEW,
      PERMISSIONS.TASKS_VIEW,
      PERMISSIONS.HR_VIEW,
      PERMISSIONS.HR_MANAGE,
      PERMISSIONS.HR_PAYROLL,
    ],
  });

  const master = await request('/hr/imports/master', {
    method: 'POST', cookie: adminCookie, body: await workbookBuffer('master'), raw: true,
    headers: { 'X-File-Name': encodeURIComponent('employees.xlsx') },
  });
  assert.equal(master.status, 200, JSON.stringify(master.data));
  assert.equal(master.data.dataset.summary.rows, 2);
  assert.equal(master.data.dataset.summary.active, 1);

  const payroll = await request('/hr/imports/payroll', {
    method: 'POST', cookie: adminCookie, body: await workbookBuffer('payroll'), raw: true,
    headers: { 'X-File-Name': encodeURIComponent('payroll-2026-08.xlsx') },
  });
  assert.equal(payroll.status, 200, JSON.stringify(payroll.data));
  assert.equal(payroll.data.dataset.summary.totalPayroll, 30_000);
  const imported = await request('/hr/employees/611', { cookie: adminCookie });
  const { baseSalary, kpiAmount, totalSalary } = imported.data.employee.payroll;
  assert.deepEqual({ baseSalary, kpiAmount, totalSalary }, { baseSalary: 27_500, kpiAmount: 2_500, totalSalary: 30_000 });

  const oversized = await request('/hr/imports/payroll', {
    method: 'POST', cookie: adminCookie, body: Buffer.alloc(MAX_HR_WORKBOOK_BYTES + 1), raw: true,
  });
  assert.equal(oversized.status, 413, JSON.stringify(oversized.data));
  assert.equal(oversized.data.error, 'hr_file_too_large');

  employeeCookie = await login(employee.email, 'Member123!');
  observerCookie = await login('observer@test.local', 'Observer123!');
  payrollCookie = await login('payroll@test.local', 'Payroll123!');

  const selfDashboard = await request('/hr/dashboard', { cookie: employeeCookie });
  assert.equal(selfDashboard.status, 200);
  assert.equal(selfDashboard.data.permissions.selfOnly, true);
  assert.deepEqual(selfDashboard.data.employees.map((row) => row.employeeCode), ['611']);
  assert.equal(selfDashboard.data.summary.employees, 1);
  assert.equal(Object.hasOwn(selfDashboard.data, 'recruitment'), false);
  assert.equal(selfDashboard.data.summary.openRecruitmentRequests, 0);

  const ownProfile = await request('/hr/employees/611', { cookie: employeeCookie });
  assert.equal(ownProfile.status, 200);
  assert.equal(ownProfile.data.employee.payroll.totalSalary, 30_000);
  assert.equal(ownProfile.data.employee.nationalId, '29901011234567');

  const forbiddenProfile = await request('/hr/employees/307', { cookie: employeeCookie });
  assert.equal(forbiddenProfile.status, 403);

  const observerDashboard = await request('/hr/dashboard', { cookie: observerCookie });
  assert.equal(observerDashboard.data.employees.length, 2);
  assert.equal(Object.hasOwn(observerDashboard.data.employees[0], 'totalSalary'), false);
  const observerProfile = await request('/hr/employees/611', { cookie: observerCookie });
  assert.equal(observerProfile.data.employee.nationalId, '••••4567');
  assert.equal(observerProfile.data.employee.payroll, null);

  const payrollDashboard = await request('/hr/dashboard', { cookie: payrollCookie });
  assert.equal(payrollDashboard.status, 200);
  assert.equal(payrollDashboard.data.analytics.payroll.totalEgp, 30_000);
  assert.equal(payrollDashboard.data.analytics.payroll.rate.sell, 50.27);
  assert.ok(Math.abs(payrollDashboard.data.analytics.payroll.totalUsd - (30_000 / 50.27)) < 0.001);

  const updated = await request('/hr/employees/611/payroll', {
    method: 'PATCH', cookie: payrollCookie, body: { totalSalary: 31_500, baseSalary: 28_500 },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.employee.payroll.totalSalary, 31_500);

  const mismatch = await request('/hr/imports/payroll', {
    method: 'POST', cookie: adminCookie, body: await workbookBuffer('master'), raw: true,
    headers: { 'X-File-Name': encodeURIComponent('wrong.xlsx') },
  });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.data.error, 'hr_source_mismatch');
});

test('organization, leave, and office workbooks become one linked employee profile', async () => {
  for (const source of ['organization', 'leave', 'offices']) {
    const imported = await request(`/hr/imports/${source}`, {
      method: 'POST', cookie: adminCookie, body: await workbookBuffer(source), raw: true,
      headers: { 'X-File-Name': encodeURIComponent(`${source}.xlsx`) },
    });
    assert.equal(imported.status, 200, JSON.stringify(imported.data));
    assert.equal(imported.data.dataset.source, source);
  }

  const dashboard = await request('/hr/dashboard', { cookie: payrollCookie });
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.data.summary.organizationPositions, 2);
  assert.equal(dashboard.data.summary.leaveEmployees, 1);
  assert.equal(dashboard.data.summary.leaveRecords, 2);
  assert.equal(dashboard.data.analytics.leave.annualDays, 1.5);
  assert.equal(dashboard.data.organization.find((row) => row.employeeCode === '611').managerPositionId, 'employee:307');

  const ownProfile = await request('/hr/employees/611', { cookie: employeeCookie });
  assert.equal(ownProfile.status, 200);
  assert.equal(ownProfile.data.employee.leave.availableNow, 10);
  assert.deepEqual(ownProfile.data.employee.leave.records.map((row) => row.days), [0.5, 1]);
  assert.equal(ownProfile.data.employee.organizationPosition.title, 'AI Engineer');

  const plan = await request('/offices', { cookie: adminCookie });
  assert.equal(plan.status, 200);
  const room = plan.data.offices.find((office) => office.nameAr === 'HR Test Room');
  assert.ok(room);
  assert.equal(room.counts.units, 2);
  assert.equal(room.seats.find((seat) => seat.occupantName === 'اياد').employeeCode, '611');
  assert.equal(
    plan.data.unlinked.some((entry) => entry.name === 'اياد'),
    false,
    'a seat matched to an HR employee is not reported as needing profile review'
  );
});

test('a recruitment workbook becomes Qodo requests that auto-close when filled', async () => {
  const recruitment = await request('/hr/imports/recruitment', {
    method: 'POST', cookie: adminCookie, body: await workbookBuffer('recruitment'), raw: true,
    headers: { 'X-File-Name': encodeURIComponent('recruitment-2026-08.xlsx') },
  });
  assert.equal(recruitment.status, 200, JSON.stringify(recruitment.data));
  assert.equal(recruitment.data.dataset.summary.rows, 1);
  assert.equal(recruitment.data.migration.created, 1);

  const before = await request('/hr/dashboard', { cookie: payrollCookie });
  assert.equal(before.data.summary.openRecruitmentRequests, 1);
  assert.equal(before.data.summary.openPositions, 1);
  assert.equal(Object.hasOwn(before.data, 'recruitment'), false, 'recruitment is no longer served from the workbook payload');

  const list = await request('/hr/recruitment/requests', { cookie: payrollCookie });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  const job = list.data.requests[0];
  assert.equal(job.title, 'Video LMS Team Leader');
  assert.equal(job.status, 'hiring');
  assert.equal(job.legacy.stages.receivedCandidates, 'wait');

  const observerCannotMap = await request(`/hr/recruitment/requests/${encodeURIComponent(job.id)}/odoo-link`, {
    method: 'PUT', cookie: observerCookie, body: { jobId: null },
  });
  assert.equal(observerCannotMap.status, 403);

  const clearedManualLink = await request(`/hr/recruitment/${encodeURIComponent(job.id)}/odoo-link`, {
    method: 'PUT', cookie: payrollCookie, body: { jobId: null },
  });
  assert.equal(clearedManualLink.status, 200, JSON.stringify(clearedManualLink.data));
  assert.equal(clearedManualLink.data.link, null);

  const missingOdooJob = await request(`/hr/recruitment/requests/${encodeURIComponent(job.id)}/odoo-link`, {
    method: 'PUT', cookie: payrollCookie, body: { jobId: 999_999_999 },
  });
  assert.equal(missingOdooJob.status, 404);
  assert.equal(missingOdooJob.data.error, 'hr_odoo_job_not_found');

  const filled = await request(`/hr/recruitment/requests/${encodeURIComponent(job.id)}/accepted`, {
    method: 'POST', cookie: payrollCookie, body: { accepted: 1 },
  });
  assert.equal(filled.status, 200, JSON.stringify(filled.data));
  assert.equal(filled.data.request.status, 'completed');

  const after = await request('/hr/dashboard', { cookie: payrollCookie });
  assert.equal(after.data.summary.openRecruitmentRequests, 0);
});

test('the Telegram endpoint rejects unauthorised webhook calls before downloading files', async () => {
  const missingSecret = await request('/hr/telegram', {
    method: 'POST',
    body: { message: { chat: { id: 12345 }, document: { file_id: 'never-downloaded', file_name: 'payroll.xlsx' } } },
  });
  assert.equal(missingSecret.status, 403);

  const wrongChat = await request('/hr/telegram', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'hr-webhook-secret-123456' },
    body: { message: { chat: { id: 99999 }, document: { file_id: 'never-downloaded', file_name: 'payroll.xlsx' } } },
  });
  assert.equal(wrongChat.status, 403);
  assert.equal(wrongChat.data.error, 'hr_telegram_chat_forbidden');
});

test('performance-only managers can read their scoped KPI and performance but no other HR endpoint or write', async () => {
  const manager=await createUser({name:'Performance Manager',email:'performance@test.local',password:'Performance123!',role:'manager',department:'general',permissions:[PERMISSIONS.APPS_VIEW,PERMISSIONS.HR_PERFORMANCE_TEAM_VIEW]});
  const cookie=await login('performance@test.local','Performance123!');
  const access=await request('/hr/access',{cookie});
  assert.equal(access.status,200);
  assert.equal(access.data.access.performanceOnly,true);
  assert.equal(access.data.access.performance,true);
  for(const key of ['people','team','manage','payroll','recruitment','personnel','personnelManage','settings','requests','kpiReview','rewards','offers'])assert.equal(access.data.access[key],false,key);
  assert.deepEqual((await request('/hr/performance',{cookie})).data.rows,[],'no identity never opens everyone');
  assert.equal((await request('/hr/employees/611/link',{method:'PUT',cookie:adminCookie,body:{userId:manager.id}})).status,200);
  const performance=await request('/hr/performance',{cookie});
  assert.equal(performance.status,200);
  assert.deepEqual(performance.data.rows.map((row)=>row.employeeCode),['611']);
  assert.equal(performance.data.canReview,false);
  for(const route of ['/hr/overview','/hr/dashboard','/hr/people','/hr/employees/611','/hr/employees/611/odoo','/hr/people/611/photo','/hr/organization','/hr/payroll','/hr/imports','/hr/settings','/hr/reports','/hr/personnel','/hr/personnel/leave','/hr/recruitment/overview','/hr/recruitment/requests','/hr/recruitment/offers/catalog','/offices','/offices/bootstrap','/hr-operations/plans'])assert.equal((await request(route,{cookie})).status,403,route);
  const review=await request('/hr/performance/reviews/611/2026-Q4',{cookie});
  assert.equal(review.status,200);assert.equal(review.data.canEdit,false);
  assert.equal((await request('/hr/performance/reviews/307/2026-Q4',{cookie})).status,403);
  assert.equal((await request('/hr/performance/reviews/611/2026-Q4',{cookie,method:'PUT',body:{summary:'No writes'}})).status,403);
  const ownCard=await request('/kpi/scorecards',{cookie:adminCookie,method:'POST',body:{templateId:'hr_manager',period:'2026-11',subjectType:'employee',subjectId:'611'}});
  const administrator=(await request('/auth/me',{cookie:adminCookie})).data.user;
  const peerCard=await request('/kpi/scorecards',{cookie:adminCookie,method:'POST',body:{templateId:'hr_manager',period:'2026-11',subjectType:'user',subjectId:administrator.id}});
  assert.equal(ownCard.status,201,JSON.stringify(ownCard.data));
  assert.equal(peerCard.status,201,JSON.stringify(peerCard.data));
  const kpi=await request('/kpi/overview',{cookie});
  assert.equal(kpi.status,200);assert.equal(kpi.data.permissions.canManage,false);
  assert.deepEqual(kpi.data.scorecards.map((card)=>card.id),[ownCard.data.scorecard.id]);
  assert.equal((await request(`/kpi/scorecards/${ownCard.data.scorecard.id}`,{cookie})).status,200);
  assert.equal((await request(`/kpi/scorecards/${peerCard.data.scorecard.id}`,{cookie})).status,403);
  assert.equal((await request('/kpi/scorecards',{cookie,method:'POST',body:{}})).status,403);
});

test('a performance-only manager who may request jobs gets the requests area and nothing more', async () => {
  await createUser({name:'Marketing Manager',email:'mkt-manager@test.local',password:'Marketing123!',role:'manager',department:'marketing',permissions:[PERMISSIONS.APPS_VIEW,PERMISSIONS.HR_PERFORMANCE_TEAM_VIEW,PERMISSIONS.HR_RECRUITMENT_REQUEST,PERMISSIONS.HR_RECRUITMENT_REVIEW]});
  const cookie=await login('mkt-manager@test.local','Marketing123!');
  const access=(await request('/hr/access',{cookie})).data.access;
  assert.equal(access.performanceOnly,true);
  assert.equal(access.requests,true);
  const created=await request('/hr/recruitment/requests',{cookie,method:'POST',body:{title:'Senior content creator',department:'Marketing',departmentId:'marketing',location:'Cairo',headcount:1,classification:'instructor',reason:'new',responsibilities:'Own the content calendar.',requirements:'Four years of content work.',priority:'required',targetWorkingDays:30,submit:true}});
  assert.equal(created.status,201,JSON.stringify(created.data));
  const id=created.data.request.id;
  // A manager who reviews their own department skips their own review step.
  assert.equal(created.data.request.status,'pending_approval');
  assert.equal(created.data.request.requestedByName,'Marketing Manager');
  const mine=await request('/hr/recruitment/requests?scope=mine',{cookie});
  assert.equal(mine.status,200);
  assert.ok(mine.data.requests.some((row)=>row.id===id));
  assert.equal((await request(`/hr/recruitment/requests/${id}`,{cookie})).status,200);
  // Final approval stays with the approver.
  assert.equal((await request(`/hr/recruitment/requests/${id}/approve`,{cookie,method:'POST',body:{decision:'approve'}})).status,403);
  for(const route of ['/hr/dashboard','/hr/people','/hr/payroll','/hr/recruitment/overview','/hr/recruitment/capacity','/hr/recruitment/kpi','/hr/recruitment/offers/catalog','/hr/personnel'])assert.equal((await request(route,{cookie})).status,403,route);
});

test('email-bound HR invitations preserve least privilege through signup and approval', async () => {
  const email='new-hr@example.test';
  const permissions=[PERMISSIONS.APPS_VIEW,PERMISSIONS.HR_VIEW,PERMISSIONS.HR_RECRUITMENT_VIEW,PERMISSIONS.HR_RECRUITMENT_REQUEST,PERMISSIONS.HR_RECRUITMENT_ASSIGN,PERMISSIONS.HR_RECRUITMENT_OFFERS,PERMISSIONS.HR_PERSONNEL_VIEW,PERMISSIONS.HR_PERSONNEL_MANAGE];
  const invalid=await request('/invites',{cookie:adminCookie,method:'POST',body:{label:'Invalid',email:'not-an-email'}});
  assert.equal(invalid.status,400);
  const created=await request('/invites',{cookie:adminCookie,method:'POST',body:{label:'HR onboarding',email,emailDomain:'example.test',departments:['hr'],subteam:'recruitment',jobRole:'recruiter',role:'member',permissions,appIds:['hr'],visibilityScope:'own',maxUses:1,expiresInDays:14}});
  assert.equal(created.status,201,JSON.stringify(created.data));
  const token=created.data.invite.token;
  const publicInvite=await request(`/invites/token/${token}`);
  assert.equal(publicInvite.status,200);assert.equal(publicInvite.data.invite.email,email);assert.equal(publicInvite.data.invite.requiresApproval,true);
  assert.equal(publicInvite.data.invite.subteam,'recruitment');
  assert.equal(publicInvite.data.invite.permissions,undefined);
  const wrong=await request(`/invites/token/${token}/accept`,{method:'POST',body:{name:'Wrong user',email:'someone-else@example.test',password:'NewHrPass123!',department:'hr'}});
  assert.equal(wrong.status,400);assert.equal(wrong.data.error,'invite_email_mismatch');
  const wrongTeam=await request(`/invites/token/${token}/accept`,{method:'POST',body:{name:'New HR',email,password:'NewHrPass123!',department:'hr',subteam:'payroll',jobRole:'payroll_specialist'}});
  assert.equal(wrongTeam.status,400);assert.equal(wrongTeam.data.error,'invalid_subteam');
  const accepted=await request(`/invites/token/${token}/accept`,{method:'POST',body:{name:'New HR Specialist',email,password:'NewHrPass123!',department:'hr',permissions:[PERMISSIONS.HR_PAYROLL],appIds:null,role:'admin',status:'active'}});
  assert.equal(accepted.status,201,JSON.stringify(accepted.data));assert.equal(accepted.data.status,'pending_approval');
  const users=await request('/users',{cookie:adminCookie});
  const added=users.data.users.find((u)=>u.email===email);
  assert.equal(added.status,'pending');assert.equal(added.role,'member');assert.deepEqual(added.appIds,['hr']);assert.deepEqual(added.permissions,permissions);
  assert.equal((await request(`/invites/token/${token}`)).status,404);
  assert.equal((await request('/auth/login',{method:'POST',body:{email,password:'NewHrPass123!'}})).status,403);
  const approval=await request(`/users/${added.id}`,{cookie:adminCookie,method:'PATCH',body:{status:'active'}});
  assert.equal(approval.status,200,JSON.stringify(approval.data));
  const cookie=await login(email,'NewHrPass123!');
  const access=await request('/hr/access',{cookie});
  assert.equal(access.status,200);assert.equal(access.data.access.people,true);assert.equal(access.data.access.payroll,false);assert.equal(access.data.access.manage,false);
  assert.equal((await request('/hr/payroll',{cookie})).status,403);
  for(const route of ['/mail/bootstrap','/calendar/events','/tasks/counts','/projects','/learning-production','/events','/prices','/search?q=test','/assistant','/management','/booking'])assert.equal((await request(route,{cookie})).status,403,route);
  const apps=await request('/apps',{cookie});assert.equal(apps.status,200);assert.deepEqual(apps.data.apps.map((app)=>app.id),['hr']);
  // Salary stays hidden on other employees and on the linked HR user's own profile.
  assert.equal((await request('/hr/employees/611/link',{method:'PUT',cookie:adminCookie,body:{userId:added.id}})).status,200);
  const profile=await request('/hr/employees/611',{cookie});assert.equal(profile.status,200);assert.equal(profile.data.employee.payroll,null);assert.equal(profile.data.employee.bankAccount,'');
  assert.equal((await request('/hr/imports/payroll',{method:'POST',cookie,body:{}})).status,403);
  assert.equal((await request('/hr/employees/611/payroll',{method:'PATCH',cookie,body:{totalSalary:1}})).status,403);
});

test('monthly basic payroll is permission-scoped, reviewed, revisioned and locked after approval', async () => {
  const path='/hr/payroll/closings';
  assert.equal((await request(path,{cookie:employeeCookie})).status,403);
  const view=await createUser({name:'Payroll reader',email:'payroll-reader@test.local',password:'PayrollRead123!',role:'member',permissions:[PERMISSIONS.HR_PAYROLL]});
  const reader=await login(view.email,'PayrollRead123!');
  assert.equal((await request(path,{cookie:reader})).status,200);
  assert.equal((await request(path,{method:'POST',cookie:reader,body:{period:'2026-11',sourceConfirmed:true,policyConfirmed:true}})).status,403);
  const {data:{source}}=await request('/hr/payroll',{cookie:adminCookie});
  const created=await request(path,{method:'POST',cookie:adminCookie,body:{period:'2026-11',sourceConfirmed:true,policyConfirmed:true,sourceFileName:source.fileName,sourceImportedAt:source.importedAt}});
  assert.equal(created.status,200,JSON.stringify(created.data));
  let run=created.data;
  const endpoint=path+'/'+encodeURIComponent(run.id);
  assert.equal(run.status,'draft');assert.equal(run.range.from,'2026-10-20');
  assert(run.rows.some(r=>r.employeeCode==='611'));
  assert(run.unresolved>0);
  const fresh=await request(path,{method:'POST',cookie:adminCookie,body:{period:'2026-11',sourceConfirmed:true,policyConfirmed:true,sourceFileName:source.fileName,sourceImportedAt:source.importedAt,refresh:true,revision:run.revision}});assert.equal(fresh.status,200,JSON.stringify(fresh.data));run=fresh.data;assert.equal(run.history.at(-1).action,'refreshed');
  assert.equal((await request(endpoint+'/approve',{method:'POST',cookie:adminCookie,body:{revision:run.revision}})).status,409);
  assert.equal((await request(path,{method:'POST',cookie:adminCookie,body:{period:'2026-11',sourceConfirmed:true,policyConfirmed:true,sourceFileName:source.fileName,sourceImportedAt:source.importedAt}})).status,409);
  const patch=async body=>request(endpoint,{method:'PATCH',cookie:adminCookie,body:{revision:run.revision,...body}});
  assert.equal((await patch({employeeCode:'611',absenceDays:-1})).status,400);
  assert.equal((await patch({employeeCode:'611',baseSalary:9000})).status,400);
  for(const row of run.rows){const updated=await patch({employeeCode:row.employeeCode,baseSalary:9000,payableDays:30,absenceDays:2,latePenaltyDays:0.25,addition:0,administrativeDeduction:0,reviewed:true,reason:'Checked approved attendance evidence',excluded:row.employeeCode!=='611'});assert.equal(updated.status,200,JSON.stringify(updated.data));run=updated.data;}
  assert.equal(run.unresolved,0);assert.equal(run.totals.net,8325);
  const refreshReviewed=await request(path,{method:'POST',cookie:adminCookie,body:{period:'2026-11',sourceConfirmed:true,policyConfirmed:true,sourceFileName:source.fileName,sourceImportedAt:source.importedAt,refresh:true,revision:run.revision}});assert.equal(refreshReviewed.status,200,JSON.stringify(refreshReviewed.data));
  // A refresh keeps HR's review: hand-set figures, notes and the reviewed mark when the net is unchanged.
  run=refreshReviewed.data;assert.equal(run.history.at(-1).action,'refreshed');assert.equal(run.unresolved,0);assert.equal(run.totals.net,8325);
  assert.equal((await request(endpoint,{method:'PATCH',cookie:adminCookie,body:{revision:1,employeeCode:'611',reason:'stale'}})).status,409);
  assert.equal((await request(endpoint,{cookie:reader})).status,200);
  // A member without payroll rights cannot use even an exact run ID.
  assert.equal((await request(endpoint,{cookie:observerCookie})).status,403);
  const simultaneous=await Promise.all([patch({employeeCode:'611',reason:'Concurrent review A'}),patch({employeeCode:'611',reason:'Concurrent review B'})]);
  assert.deepEqual(simultaneous.map(r=>r.status).sort(),[200,409]);run=simultaneous.find(r=>r.status===200).data;
  const approved=await request(endpoint+'/approve',{method:'POST',cookie:adminCookie,body:{revision:run.revision}});
  assert.equal(approved.status,200,JSON.stringify(approved.data));assert.equal(approved.data.status,'approved');assert.equal(approved.data.lockedTotals.net,8325);
  assert.equal((await request(endpoint,{method:'PATCH',cookie:adminCookie,body:{revision:approved.data.revision,employeeCode:'611',absenceDays:0,reason:'edit'}})).status,409);
});

test('payroll settings: payroll readers see them, managers change them, and open statements follow', async () => {
  const reader=await login('payroll-reader@test.local','PayrollRead123!');
  assert.equal((await request('/hr/payroll/settings',{cookie:employeeCookie})).status,403);
  const overview=await request('/hr/payroll/settings',{cookie:reader});
  assert.equal(overview.status,200);
  assert.deepEqual([overview.data.defaults.medicalAmount,overview.data.defaults.socialAmount,overview.data.defaults.overtimeCap],[367,297,1000]);
  assert.equal((await request('/hr/payroll/settings',{method:'PUT',cookie:reader,body:{revision:0,overtimeCap:900}})).status,403);
  const {data:{source}}=await request('/hr/payroll',{cookie:adminCookie});
  const october=await request('/hr/payroll/closings',{method:'POST',cookie:adminCookie,body:{period:'2026-10',sourceConfirmed:true,policyConfirmed:true,sourceFileName:source.fileName,sourceImportedAt:source.importedAt}});
  assert.equal(october.status,200,JSON.stringify(october.data));
  const before=october.data.rows.find(r=>r.employeeCode==='611');
  assert.equal(before.medicalInsurance,0);
  const employee=await request('/hr/payroll/settings/employees/611',{cookie:reader});
  assert.equal(employee.status,200);assert.equal(employee.data.effective.medical.enabled,false);
  assert.equal((await request('/hr/payroll/settings/employees/611',{method:'PUT',cookie:reader,body:{revision:employee.data.revision,medical:{enabled:true}}})).status,403);
  assert.equal((await request('/hr/payroll/settings/employees/611',{method:'PUT',cookie:adminCookie,body:{revision:employee.data.revision,shift:{shiftStart:'25:00',restDays:[5]}}})).status,400);
  const saved=await request('/hr/payroll/settings/employees/611',{method:'PUT',cookie:adminCookie,body:{revision:employee.data.revision,medical:{enabled:true}}});
  assert.equal(saved.status,200,JSON.stringify(saved.data));
  assert.equal(saved.data.effective.medical.enabled,true);assert.equal(saved.data.effective.medical.amount,367);
  assert(saved.data.drafts.some(d=>d.period==='2026-10'&&d.updated));
  const after=(await request('/hr/payroll/closings/'+encodeURIComponent(october.data.id),{cookie:reader})).data.rows.find(r=>r.employeeCode==='611');
  assert.equal(after.medicalInsurance,367);assert.equal(after.amounts.medical,367);
  // A stale revision never overwrites someone else's change.
  assert.equal((await request('/hr/payroll/settings/employees/611',{method:'PUT',cookie:adminCookie,body:{revision:employee.data.revision,medical:null}})).status,409);
});
