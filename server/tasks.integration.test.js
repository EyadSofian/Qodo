import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canArchiveTask,
  canAssignUser,
  canDeleteTask,
  canEditTask,
  canManageTaskPlan,
  canViewTask,
  visiblePeople,
} from './taskAccess.js';
import { PERMISSIONS, can, visibilityFor } from '../shared/permissions.js';
import {
  canApproveWork,
  canPublish,
  canResetToPending,
  canReopen,
  canRespondToAssignment,
  canReview,
  canScoreWork,
  canStart,
  canSubmit,
  isDoer,
  mayWriteTask,
  stageWriteVerdict,
  taskState,
} from '../shared/workflow.js';
import { DEPARTMENTS, getStage, getSubteam, stageType } from '../shared/departments.js';
import {
  hasSignoffStage,
  stageForApproval,
  stageForReturn,
  stageForState,
} from '../shared/workflow.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = 32_000 + Math.floor(Math.random() * 4_000);
const ORIGIN = `http://127.0.0.1:${PORT}`;

let dataDirectory;
let server;
let odoo;

before(async () => {
  const employees = [
    { id: 1, active: true, name: 'Training Reviewer', work_email: 'training-reviewer@test.local', parent_id: false },
    { id: 2, active: true, name: 'Training Owner', work_email: 'training-owner@test.local', parent_id: [1, 'Training Reviewer'] },
  ];
  odoo = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const rpc = JSON.parse(body);
    const [, , , model, method] = rpc.params.args;
    const records = model === 'hr.employee' ? employees : [];
    const result = method === 'fields_get'
      ? Object.fromEntries(records.flatMap((row) => Object.keys(row).map((field) => [field, {}])))
      : method === 'search_read' ? records : [];
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  });
  await new Promise((resolve) => odoo.listen(0, '127.0.0.1', resolve));
  dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'engosoft-task-test-'));
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDirectory,
      PORT: String(PORT),
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminPass123!',
      SESSION_SECRET: 'test-session-secret-123456789012345',
      SSO_SECRET: 'test-sso-secret-123456789012345678',
      GOOGLE_CLIENT_ID: '',
      ODOO_URL: `http://127.0.0.1:${odoo.address().port}`,
      ODOO_DB: 'test',
      ODOO_LOGIN: 'app',
      ODOO_API_KEY: 'test-key',
      ODOO_UID: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let errorOutput = '';
  server.stderr.on('data', (chunk) => {
    errorOutput += chunk.toString();
  });

  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${ORIGIN}/api/health`);
      if (response.ok) return;
    } catch {
      // The child is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Test server did not start.\n${errorOutput}`);
});

after(async () => {
  if (server && !server.killed) server.kill();
  odoo?.close();
  if (dataDirectory?.startsWith(os.tmpdir())) {
    await fs.rm(dataDirectory, { recursive: true, force: true });
  }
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
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return {
    status: response.status,
    data,
    text,
    cookie: response.headers.get('set-cookie')?.split(';')[0] ?? null,
  };
}

/** Deliverables go up as raw bytes, so they need their own helper. */
async function upload(taskId, { name, type = 'application/pdf', bytes = 'demo' }, cookie) {
  const response = await fetch(`${ORIGIN}/api/tasks/${taskId}/attachments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(name),
      'X-File-Type': type,
      Cookie: cookie,
    },
    body: Buffer.from(bytes),
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}

async function login(email, password) {
  const response = await request('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(response.status, 200);
  assert.ok(response.cookie);
  return response.cookie;
}

async function create(pathname, body, cookie) {
  const response = await request(pathname, { method: 'POST', body, cookie });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  return response.data;
}

let manager;
let creative;
let managerCookie;
let creativeCookie;
let adminCookie;
let finalApprover;
let finalApproverCookie;
let completedMarketingTaskId;

test('tenant policy rejects cross-organization task and people access', () => {
  const managerA = {
    id: 'manager-a',
    organizationId: 'org-a',
    department: 'marketing',
    role: 'manager',
    status: 'active',
  };
  const adminA = { ...managerA, id: 'admin-a', role: 'admin' };
  const employeeB = {
    id: 'employee-b',
    organizationId: 'org-b',
    department: 'marketing',
    role: 'member',
    status: 'active',
  };
  const taskB = {
    id: 'task-b',
    organizationId: 'org-b',
    department: 'marketing',
    createdBy: employeeB.id,
    assigneeId: employeeB.id,
  };

  assert.equal(canViewTask(managerA, taskB), false);
  assert.equal(canViewTask(adminA, taskB), false);
  assert.equal(canAssignUser(managerA, employeeB, 'marketing'), false);
  assert.deepEqual(visiblePeople(adminA, [managerA, employeeB]).map((person) => person.id), [
    managerA.id,
  ]);
});

test('every department supports the complete task lifecycle', () => {
  for (const department of DEPARTMENTS) {
    const types = new Set(department.stages.map((stage) => stage.type));
    for (const required of ['open', 'active', 'review', 'done']) {
      assert.ok(types.has(required), `${department.id} is missing a ${required} stage`);
    }
  }
});

test('no column exists that the lifecycle can never move a task into', () => {
  // A stage a gate lands on is reachable, and so is anything a reviewer can drag
  // to. What must not exist is a *second* column of a type whose name promises
  // a lifecycle event — marketing's first "معتمدة" sat in the `open` group beside
  // "قيد الانتظار", so approving never put anything there while its label said
  // it had. The board is the record; a column that lies about the record is worse
  // than no column.
  //
  // The column is back, and this test is what says it is back *correctly*: it
  // carries its own canonical type, the approval gate lands on it, and the
  // publish action is the way out. Those three facts are the difference between
  // this and the trap that was removed.
  const marketing = DEPARTMENTS.find((department) => department.id === 'marketing');
  assert.deepEqual(
    marketing.stages.map((stage) => stage.id),
    ['pending', 'working', 'review', 'approved', 'rework', 'done', 'blocked']
  );
  assert.equal(marketing.stages.filter((stage) => stage.type === 'open').length, 1);
  assert.equal(marketing.stages.filter((stage) => stage.type === 'signoff').length, 1);
  assert.equal(marketing.stages.filter((stage) => stage.type === 'done').length, 1);

  // Reviewing lands on "قيد الموافقة", final approval on "منجزة", and returns on "إعادة عمل".
  assert.equal(stageForApproval('marketing', null), 'approved');
  assert.equal(stageForState('marketing', 'approved', null), 'done');
  assert.equal(stageForState('marketing', 'submitted', null), 'review');
  assert.equal(stageForReturn('marketing', null), 'rework');

  // Every other board is untouched: no sign-off column, so approving still
  // closes the task outright.
  assert.equal(hasSignoffStage('marketing'), true);
  for (const id of ['general', 'sales', 'operations', 'complaints', 'hr', 'training', 'finance', 'it']) {
    assert.equal(hasSignoffStage(id), false, `${id} should not declare a sign-off column`);
    assert.equal(stageForApproval(id, null), stageForState(id, 'approved', null), id);
  }

  // The id was freed when the old column was retired, and reusing it must not
  // resurrect the alias that sent those cards back to the top of the board.
  assert.equal(getStage('marketing', 'approved').id, 'approved');
  assert.equal(stageType('marketing', 'approved'), 'signoff');

  // Marketing gained a moderation sub-team; the tree is what staffing reads.
  assert.equal(getSubteam('marketing', 'moderation')?.en, 'Moderation');
});

test('team boundaries, performance privacy and export', async () => {
  adminCookie = await login('admin@test.local', 'AdminPass123!');

  manager = await create(
    '/users',
    {
      name: 'Mirna Marketing Manager',
      email: 'manager@test.local',
      password: 'Manager123!',
      role: 'manager',
      department: 'marketing',
      subteam: 'performance',
      jobRole: 'media_buyer',
    },
    adminCookie
  );
  creative = await create(
    '/users',
    {
      name: 'Creative Employee',
      email: 'creative@test.local',
      password: 'Creative123!',
      role: 'member',
      department: 'marketing',
      subteam: 'creative',
      jobRole: 'designer',
    },
    adminCookie
  );
  await create(
    '/users',
    {
      name: 'Sales Employee',
      email: 'sales@test.local',
      password: 'SalesPass123!',
      role: 'member',
      department: 'sales',
    },
    adminCookie
  );

  await create(
    '/tasks',
    {
      title: 'Launch campaign',
      description: 'Campaign assets',
      notes: 'Use approved brief',
      taskDate: '2026-07-26',
      department: 'marketing',
      subteam: 'creative',
      stage: 'working',
      assigneeId: creative.user.id,
      dueDate: '2026-07-30',
    },
    adminCookie
  );

  creativeCookie = await login('creative@test.local', 'Creative123!');
  const creativeTasks = await request('/tasks', { cookie: creativeCookie });
  assert.equal(creativeTasks.status, 200);
  assert.equal(creativeTasks.data.tasks.length, 1);
  assert.equal(creativeTasks.data.tasks[0].department, 'marketing');
  // A brand-new task carries no verdict of any kind.
  assert.equal(creativeTasks.data.tasks[0].score, null);
  assert.equal(creativeTasks.data.tasks[0].reviewDecision, null);
  assert.equal(creativeTasks.data.tasks[0].attachmentCount, 0);

  const creativeDirectory = await request('/auth/directory', { cookie: creativeCookie });
  assert.ok(creativeDirectory.data.users.every((person) => person.department === 'marketing'));

  const creativeOverview = await request('/tasks/overview?department=marketing', {
    cookie: creativeCookie,
  });
  assert.equal(creativeOverview.data.scope, 'self');
  assert.equal(creativeOverview.data.people.length, 1);
  assert.equal(creativeOverview.data.people[0].user.id, creative.user.id);

  // Filing work is the commissioning half of the contract, so an employee has
  // no route to it — not in another department and not in their own either.
  const crossTeam = await request('/tasks', {
    method: 'POST',
    cookie: creativeCookie,
    body: { title: 'Should fail', department: 'sales', stage: 'lead' },
  });
  assert.equal(crossTeam.status, 403);

  const ownTeam = await request('/tasks', {
    method: 'POST',
    cookie: creativeCookie,
    body: { title: 'A task for myself', department: 'marketing', stage: 'pending' },
  });
  assert.equal(ownTeam.status, 403);
  assert.equal(ownTeam.data.missing, 'tasks.create');

  managerCookie = await login('manager@test.local', 'Manager123!');
  const managerOverview = await request('/tasks/overview?department=marketing', {
    cookie: managerCookie,
  });
  assert.equal(managerOverview.data.scope, 'team');
  assert.equal(managerOverview.data.people.length, 2);

  const datedOverview = await request(
    '/tasks/overview?department=marketing&from=2026-07-26&to=2026-07-30',
    { cookie: managerCookie }
  );
  assert.equal(datedOverview.status, 200);
  assert.equal(datedOverview.data.period.workingDays, 5);
  const creativePeriod = datedOverview.data.people.find(
    (person) => person.user.id === creative.user.id
  );
  assert.equal(creativePeriod.daysWithoutTasks, 4);
  assert.deepEqual(creativePeriod.idleDates, [
    '2026-07-27',
    '2026-07-28',
    '2026-07-29',
    '2026-07-30',
  ]);

  const exported = await request('/tasks/export.csv?lang=en&department=marketing', {
    cookie: managerCookie,
  });
  assert.equal(exported.status, 200);
  assert.match(exported.text, /Launch campaign/);
  assert.match(exported.text, /Times returned/);

  const salesCookie = await login('sales@test.local', 'SalesPass123!');
  const salesTasks = await request('/tasks', { cookie: salesCookie });
  assert.equal(salesTasks.data.tasks.length, 0);
});

test('a score cannot be set before the work has been reviewed', async () => {
  const atCreation = await request('/tasks', {
    method: 'POST',
    cookie: adminCookie,
    body: { title: 'Scored too early', department: 'marketing', stage: 'working', score: 90 },
  });
  assert.equal(atCreation.status, 400);
  assert.equal(atCreation.data.error, 'score_before_review');

  const task = await create(
    '/tasks',
    { title: 'Not delivered yet', department: 'marketing', stage: 'working' },
    managerCookie
  );
  const onOpenTask = await request(`/tasks/${task.task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { score: 90 },
  });
  assert.equal(onOpenTask.status, 400);
  assert.equal(onOpenTask.data.error, 'score_before_review');
});

test('SSO verification requires the intended application audience', async () => {
  const issued = await request('/auth/sso/token', {
    method: 'POST',
    cookie: adminCookie,
    body: { appId: 'support' },
  });
  assert.equal(issued.status, 200);
  assert.ok(issued.data.token);

  const missingAudience = await request('/auth/sso/verify', {
    method: 'POST',
    body: { token: issued.data.token },
  });
  assert.equal(missingAudience.status, 400);
  assert.equal(missingAudience.data.error, 'audience_required');

  const wrongAudience = await request('/auth/sso/verify', {
    method: 'POST',
    body: { token: issued.data.token, audience: 'hr' },
  });
  assert.equal(wrongAudience.status, 401);

  const verified = await request('/auth/sso/verify', {
    method: 'POST',
    body: { token: issued.data.token, audience: 'support' },
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.data.user.organizationId, 'engosoft');
});

test('the board cannot be dragged past either gate', async () => {
  const { task } = await create(
    '/tasks',
    {
      title: 'Gate test',
      department: 'marketing',
      stage: 'working',
      assigneeId: creative.user.id,
    },
    managerCookie
  );

  // Employee drags it to "done": approving is not an authority they hold, so
  // this is not "use the review gate", it is simply refused.
  const employeeToDone = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: creativeCookie,
    body: { stage: 'done' },
  });
  assert.equal(employeeToDone.status, 403);
  assert.equal(employeeToDone.data.error, 'forbidden');

  // A manager cannot skip the score either — approving is an action, not a field.
  const managerToDone = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'done' },
  });
  assert.equal(managerToDone.status, 409);
  assert.equal(managerToDone.data.error, 'review_required');

  // And dropping onto the review column is a submission, with what that requires.
  const straightToReview = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: creativeCookie,
    body: { stage: 'review' },
  });
  assert.equal(straightToReview.status, 409);
  assert.equal(straightToReview.data.error, 'submit_required');

  // For the person doing the work a stage is the result of an action, never a
  // drag — so pushing their own card backwards out of the active column is not
  // an "ordinary move", it is refused outright.
  const employeeBackwards = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: creativeCookie,
    body: { stage: 'pending' },
  });
  assert.equal(employeeBackwards.status, 403);
  assert.equal(employeeBackwards.data.error, 'forbidden');

  // Nor sideways within the same canonical type. In marketing that is the move
  // out of "إعادة عمل" — where a manager put it — back into "قيد العمل", or
  // parking it in "متوقفة" to stop the clock on their own.
  for (const stage of ['rework', 'blocked']) {
    const sideways = await request(`/tasks/${task.id}`, {
      method: 'PATCH',
      cookie: creativeCookie,
      body: { stage },
    });
    assert.equal(sideways.status, 403, `employee moved the card to ${stage}`);
  }

  // Returning to Pending is now an explicit reset rather than a stage-only
  // patch, because its lifecycle stamps must move with it.
  const ordinaryMove = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'pending' },
  });
  assert.equal(ordinaryMove.status, 409);
  assert.equal(ordinaryMove.data.error, 'reset_pending_required');
  const resetToPending = await request(`/tasks/${task.id}/reset-to-pending`, {
    method: 'POST',
    cookie: managerCookie,
  });
  assert.equal(resetToPending.status, 200);
  assert.equal(resetToPending.data.task.stage, 'pending');

  const bornInReview = await request('/tasks', {
    method: 'POST',
    cookie: managerCookie,
    body: { title: 'No synthetic submission', department: 'marketing', stage: 'review' },
  });
  assert.equal(bornInReview.status, 409);
  assert.equal(bornInReview.data.error, 'submit_required');

  const bornDone = await request('/tasks', {
    method: 'POST',
    cookie: managerCookie,
    body: { title: 'No synthetic approval', department: 'marketing', stage: 'done' },
  });
  assert.equal(bornDone.status, 409);
  assert.equal(bornDone.data.error, 'review_required');

  const bornPendingApproval = await request('/tasks', {
    method: 'POST',
    cookie: managerCookie,
    body: { title: 'No synthetic sign-off', department: 'marketing', stage: 'approved' },
  });
  assert.equal(bornPendingApproval.status, 409);
  assert.equal(bornPendingApproval.data.error, 'review_required');
});

test('assign → deliver → review → approve, including the rework loop', async () => {
  finalApprover = await create(
    '/users',
    {
      name: 'Seddik',
      email: 'seddik@test.local',
      password: 'SeddikPass123!',
      role: 'member',
      department: 'marketing',
      subteam: 'marketing_core',
    },
    adminCookie
  );
  assert.ok(finalApprover.user.taskWorkflowRoles.includes('marketing_final_approver'));
  assert.ok(finalApprover.user.effectivePermissions.includes(PERMISSIONS.TASKS_PUBLISH));
  assert.ok(finalApprover.user.effectivePermissions.includes(PERMISSIONS.TASKS_RESET_PENDING));
  finalApproverCookie = await login('seddik@test.local', 'SeddikPass123!');

  const { task } = await create(
    '/tasks',
    {
      title: 'Ramadan key visual',
      description: 'Three sizes, brand colours',
      objective: 'Create the launch visual',
      definitionOfDone: 'Three approved platform sizes',
      effortPoints: 5,
      estimatedMinutes: 360,
      department: 'marketing',
      subteam: 'creative',
      stage: 'pending',
      assigneeId: creative.user.id,
      dueDate: '2099-01-01',
    },
    managerCookie
  );

  const beforeAcceptance = await request(`/tasks/${task.id}/start`, {
    method: 'POST',
    cookie: creativeCookie,
  });
  assert.equal(beforeAcceptance.status, 403);

  // Dragging is not a second route around the assignment response gate.
  const draggedBeforeAcceptance = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: creativeCookie,
    body: { stage: 'working' },
  });
  assert.equal(draggedBeforeAcceptance.status, 409);
  assert.equal(draggedBeforeAcceptance.data.error, 'assignment_required');

  // The assignee may do the work, but cannot silently unassign themselves or
  // approve their own due-date proposal through the generic edit endpoint.
  const changedPlan = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: creativeCookie,
    body: { dueDate: '2099-02-01' },
  });
  assert.equal(changedPlan.status, 403);
  assert.equal(changedPlan.data.error, 'task_plan_forbidden');

  // But the work itself is theirs, and saying so has to keep working: reporting
  // progress must not be read as re-planning just because the form round-trips
  // the brief alongside it.
  const reportedProgress = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: creativeCookie,
    body: {
      progress: 40,
      notes: 'شغال على المقاسات',
      // Unchanged plan values, exactly as the dialog echoes them back.
      title: 'Ramadan key visual',
      dueDate: '2099-01-01',
      assigneeId: creative.user.id,
      department: 'marketing',
      subteam: 'creative',
    },
  });
  assert.equal(reportedProgress.status, 200);
  assert.equal(reportedProgress.data.task.progress, 40);
  assert.equal(reportedProgress.data.task.dueDate, '2099-01-01');

  // Assignment creates both a directly fetchable task and an in-app alert for
  // the recipient; this is the contract used by fresh notification deep links.
  const direct = await request(`/tasks/${task.id}`, { cookie: creativeCookie });
  assert.equal(direct.status, 200);
  assert.deepEqual(direct.data.task.assigneeIds, [creative.user.id]);
  const alerts = await request('/notifications', { cookie: creativeCookie });
  assert.equal(alerts.status, 200);
  assert.ok(
    alerts.data.notifications.some(
      (notification) =>
        notification.type === 'task.assigned' && notification.link === `/tasks?task=${task.id}`
    )
  );

  const silentDecline = await request(`/tasks/${task.id}/assignment`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { action: 'decline' },
  });
  assert.equal(silentDecline.status, 400);
  assert.equal(silentDecline.data.error, 'assignment_reason_required');

  const clarification = await request(`/tasks/${task.id}/assignment`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { action: 'request_clarification', note: 'Which brand guideline version?' },
  });
  assert.equal(clarification.status, 200);
  // The answer lives on this partner's own row, not on the task.
  assert.equal(
    clarification.data.task.assignments.find((row) => row.userId === creative.user.id).status,
    'clarification_requested'
  );

  const acceptedAssignment = await request(`/tasks/${task.id}/assignment`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { action: 'accept' },
  });
  assert.equal(acceptedAssignment.status, 200);
  const acceptedRow = acceptedAssignment.data.task.assignments.find(
    (row) => row.userId === creative.user.id
  );
  assert.equal(acceptedRow.status, 'accepted');
  assert.ok(acceptedRow.acceptedAt);

  const assignmentHistory = await request(`/tasks/${task.id}/assignments`, {
    cookie: creativeCookie,
  });
  assert.equal(assignmentHistory.status, 200);
  assert.deepEqual(
    assignmentHistory.data.assignments.map((event) => event.action),
    ['assigned', 'request_clarification', 'accept']
  );
  assert.match(task.reference, /^TSK-/);
  assert.equal(task.objective, 'Create the launch visual');
  assert.equal(task.definitionOfDone, 'Three approved platform sizes');
  assert.equal(task.effortPoints, 5);
  assert.equal(task.estimatedMinutes, 360);

  const started = await request(`/tasks/${task.id}/start`, {
    method: 'POST',
    cookie: creativeCookie,
  });
  assert.equal(started.status, 200);
  assert.equal(started.data.task.stage, 'working');
  assert.ok(started.data.task.startedAt);
  // Somebody pressed the button, so the stamp is a measurement, not a stand-in.
  assert.equal(started.data.task.startedAtInferred, false);

  // A blank hand-in — no file, no note — is the case the gate still exists for.
  const empty = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: {},
  });
  assert.equal(empty.status, 400);
  assert.equal(empty.data.error, 'submission_empty');

  const uploaded = await upload(task.id, { name: 'كي فيجوال.pdf' }, creativeCookie);
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
  assert.equal(uploaded.data.attachmentCount, 1);
  assert.equal(uploaded.data.attachment.name, 'كي فيجوال.pdf');

  // An open manager tab gets a live signal; the durable notification endpoint
  // remains the source of the title, body and deep link.
  const streamController = new AbortController();
  const stream = await fetch(`${ORIGIN}/api/notifications/stream`, {
    headers: { Cookie: managerCookie },
    signal: streamController.signal,
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);
  const streamReader = stream.body.getReader();
  const decoder = new TextDecoder();
  const readyEvent = decoder.decode((await streamReader.read()).value);
  assert.match(readyEvent, /retry: 30000/);
  assert.match(readyEvent, /event: ready/);

  const submitted = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { note: 'الثلاث مقاسات جاهزة' },
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.task.stage, 'review');
  assert.ok(submitted.data.task.submittedAt);
  assert.equal(submitted.data.task.submittedBy, creative.user.id);
  assert.equal(submitted.data.task.firstSubmittedAt, submitted.data.task.submittedAt);

  const liveEvent = await Promise.race([
    streamReader.read(),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('notification stream did not publish')), 2_000)
    ),
  ]);
  assert.match(decoder.decode(liveEvent.value), /event: notification/);
  streamController.abort();

  const reviewerAlerts = await request('/notifications', { cookie: managerCookie });
  const completionAlert = reviewerAlerts.data.notifications.find(
    (notification) =>
      notification.type === 'task.submitted' && notification.link === `/tasks?task=${task.id}`
  );
  assert.ok(completionAlert);
  assert.deepEqual(completionAlert.title, {
    ar: 'تم تسليم مهمة للمراجعة',
    en: 'Task completed and submitted',
  });
  assert.match(completionAlert.body.ar, new RegExp(creative.user.name));
  assert.match(completionAlert.body.en, /completed/);

  const draggedOutOfReview = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'rework' },
  });
  assert.equal(draggedOutOfReview.status, 400);
  assert.equal(draggedOutOfReview.data.error, 'review_note_required');

  // The employee cannot review their own submission into approval.
  const selfApprove = await request(`/tasks/${task.id}/review`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { decision: 'approved', score: 100 },
  });
  assert.equal(selfApprove.status, 403);

  // Sending it back without saying why helps nobody, so it is refused.
  const silentReturn = await request(`/tasks/${task.id}/review`, {
    method: 'POST',
    cookie: managerCookie,
    body: { decision: 'changes_requested' },
  });
  assert.equal(silentReturn.status, 400);
  assert.equal(silentReturn.data.error, 'review_note_required');

  const returned = await request(`/tasks/${task.id}/review`, {
    method: 'POST',
    cookie: managerCookie,
    body: { decision: 'changes_requested', note: 'اللوجو صغير في مقاس الستوري' },
  });
  assert.equal(returned.status, 200);
  // Marketing names this column itself, so returned work lands there.
  assert.equal(returned.data.task.stage, 'rework');
  assert.equal(returned.data.task.reworkCount, 1);
  assert.equal(returned.data.task.submittedAt, null);
  assert.equal(returned.data.task.score, null);
  // The current hand-in is gone, but the fact that the work was delivered once,
  // on a date, is not the review's to erase — punctuality is measured from it.
  assert.equal(returned.data.task.firstSubmittedAt, submitted.data.task.submittedAt);

  const reworkCounts = await request('/tasks/counts', { cookie: creativeCookie });
  assert.equal(reworkCounts.data.rework, 1);
  assert.equal(reworkCounts.data.reworkTasks[0].id, task.id);
  assert.equal(reworkCounts.data.reworkTasks[0].scorePenaltyPercent, 10);
  const acknowledged = await request('/tasks/rework/acknowledge', {
    method: 'POST',
    cookie: creativeCookie,
  });
  assert.equal(acknowledged.status, 200);
  assert.equal(acknowledged.data.acknowledged, 1);
  const afterAcknowledge = await request('/tasks/counts', { cookie: creativeCookie });
  assert.equal(afterAcknowledge.data.rework, 0);

  const resubmitted = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { note: 'كبّرت اللوجو' },
  });
  assert.equal(resubmitted.status, 200);
  assert.equal(resubmitted.data.task.reviewDecision, null);
  assert.equal(
    resubmitted.data.task.firstSubmittedAt,
    submitted.data.task.submittedAt,
    'a second hand-in must not rewrite when the work was first delivered'
  );
  assert.ok(resubmitted.data.task.submittedAt >= resubmitted.data.task.firstSubmittedAt);

  const returnedAgain = await request(`/tasks/${task.id}/review`, {
    method: 'POST',
    cookie: managerCookie,
    body: { decision: 'changes_requested', note: 'راجع المقاس الأخير مرة ثانية' },
  });
  assert.equal(returnedAgain.status, 200);
  assert.equal(returnedAgain.data.task.reworkCount, 2);
  assert.equal(returnedAgain.data.task.scorePenaltyPercent, 20);

  const secondReworkCounts = await request('/tasks/counts', { cookie: creativeCookie });
  assert.equal(secondReworkCounts.data.rework, 1, 'a new return cycle must raise the guard again');
  await request('/tasks/rework/acknowledge', { method: 'POST', cookie: creativeCookie });
  const resubmittedAgain = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { note: 'راجعت المقاس الأخير' },
  });
  assert.equal(resubmittedAgain.status, 200);

  const approved = await request(`/tasks/${task.id}/review`, {
    method: 'POST',
    cookie: managerCookie,
    // Even a stale browser that still sends its old slider value cannot make
    // Mirna the scorer; Marketing review deliberately ignores it.
    body: { decision: 'approved', score: 88, note: 'تمام بعد التعديل' },
  });
  assert.equal(approved.status, 200);
  // Marketing separates "the manager said yes" from "it went out", so approving
  // parks the card in "قيد الموافقة" rather than closing it.
  assert.equal(approved.data.task.stage, 'approved');
  assert.equal(approved.data.task.scoreBeforeReworkPenalty, null);
  assert.equal(approved.data.task.scorePenaltyPercent, 20);
  assert.equal(approved.data.task.score, null);
  assert.equal(approved.data.task.reviewedBy, manager.user.id);
  assert.equal(approved.data.task.reviewDecision, 'approved');
  // Mirna passes the review without scoring or completing the task.
  assert.equal(approved.data.task.completedAt, null);
  assert.equal(approved.data.task.publishedAt, null);

  const directScoreEdit = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { score: 99 },
  });
  assert.equal(directScoreEdit.status, 409);
  assert.equal(directScoreEdit.data.error, 'review_required');

  const draggedOutOfSignoff = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'working' },
  });
  assert.equal(draggedOutOfSignoff.status, 409);
  assert.equal(draggedOutOfSignoff.data.error, 'reopen_required');

  // Mirna's review authority stops at "قيد الموافقة"; she cannot perform the
  // second desk's final move.
  const draggedToDone = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'done' },
  });
  assert.equal(draggedToDone.status, 403);
  assert.equal(draggedToDone.data.error, 'forbidden');

  // The final approver has the dedicated action, not generic task editing, so
  // the audit stamps cannot be skipped with a plain stage patch.
  const finalDrag = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: finalApproverCookie,
    body: { stage: 'done' },
  });
  assert.equal(finalDrag.status, 403);
  assert.equal(finalDrag.data.error, 'forbidden');

  const finalAlerts = await request('/notifications', { cookie: finalApproverCookie });
  assert.ok(
    finalAlerts.data.notifications.some(
      (notification) =>
        notification.type === 'task.awaiting_final_approval' &&
        notification.link === `/tasks?task=${task.id}`
    )
  );

  const badScore = await request(`/tasks/${task.id}/publish`, {
    method: 'POST',
    cookie: finalApproverCookie,
    body: { score: 140 },
  });
  assert.equal(badScore.status, 400);
  assert.equal(badScore.data.error, 'invalid_score');

  // The second named approval desk owns the final move to Done.
  const published = await request(`/tasks/${task.id}/publish`, {
    method: 'POST',
    cookie: finalApproverCookie,
    body: { score: 88 },
  });
  assert.equal(published.status, 200);
  assert.equal(published.data.task.stage, 'done');
  assert.ok(published.data.task.publishedAt);
  assert.equal(published.data.task.publishedBy, finalApprover.user.id);
  assert.equal(published.data.task.scoreBeforeReworkPenalty, 88);
  assert.equal(published.data.task.score, 70.4);
  assert.ok(published.data.task.completedAt);
  completedMarketingTaskId = task.id;

  const draggedOutOfDone = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'working' },
  });
  assert.equal(draggedOutOfDone.status, 409);
  assert.equal(draggedOutOfDone.data.error, 'reopen_required');

  // The assignee sees their own score and the feedback written for them.
  const mine = await request('/tasks', { cookie: creativeCookie });
  const own = mine.data.tasks.find((item) => item.id === task.id);
  assert.equal(own.score, 70.4);
  assert.equal(own.reviewNote, 'تمام بعد التعديل');

  // A teammate on the same board sees the task, but not the verdict on it.
  const colleague = await create(
    '/users',
    {
      name: 'Other Designer',
      email: 'other@test.local',
      password: 'Other123!',
      role: 'member',
      department: 'marketing',
      subteam: 'creative',
    },
    adminCookie
  );
  assert.ok(colleague.user.id);
  const colleagueCookie = await login('other@test.local', 'Other123!');
  const theirs = await request('/tasks', { cookie: colleagueCookie });
  const seen = theirs.data.tasks.find((item) => item.id === task.id);
  assert.equal(seen.score, null);
  assert.equal(seen.reviewNote, '');

  // The deliverable itself is downloadable, with its Arabic name intact.
  const files = await request(`/tasks/${task.id}/attachments`, { cookie: managerCookie });
  assert.equal(files.data.attachments.length, 1);
  const download = await fetch(
    `${ORIGIN}/api/tasks/${task.id}/attachments/${files.data.attachments[0].id}`,
    { headers: { Cookie: managerCookie } }
  );
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /filename\*=UTF-8''/);
  assert.equal(await download.text(), 'demo');
});

test('a link satisfies the deliverable gate, and only http(s) links do', async () => {
  const { task } = await create(
    '/tasks',
    {
      title: 'Q3 campaign sheet',
      department: 'marketing',
      subteam: 'creative',
      stage: 'pending',
      assigneeId: creative.user.id,
    },
    managerCookie
  );
  await request(`/tasks/${task.id}/assignment`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { action: 'accept' },
  });

  // A blank hand-in is still refused: no file and nothing said is the "done"
  // with nothing behind it that the lifecycle exists to prevent.
  const blank = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: {},
  });
  assert.equal(blank.status, 400);
  assert.equal(blank.data.error, 'submission_empty');

  // A URL comes back out as an href, so anything that could execute is refused.
  for (const url of ['javascript:alert(1)', 'data:text/html,<script>x</script>', 'not a url', '']) {
    const bad = await request(`/tasks/${task.id}/attachments/link`, {
      method: 'POST',
      cookie: creativeCookie,
      body: { url },
    });
    assert.equal(bad.status, 400, `accepted ${url}`);
    assert.equal(bad.data.error, 'invalid_link');
  }

  const linked = await request(`/tasks/${task.id}/attachments/link`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { url: 'https://docs.google.com/spreadsheets/d/abc/edit?gid=1004542274' },
  });
  assert.equal(linked.status, 201, JSON.stringify(linked.data));
  assert.equal(linked.data.attachmentCount, 1);
  assert.equal(linked.data.attachment.kind, 'link');
  // Unnamed, so it is called after its host — the part that says what it is.
  assert.equal(linked.data.attachment.name, 'docs.google.com');
  assert.match(linked.data.attachment.url, /^https:\/\/docs\.google\.com\//);

  // There are no bytes behind a link, and this endpoint must not turn into an
  // open redirect to wherever the employee pasted.
  const asFile = await request(
    `/tasks/${task.id}/attachments/${linked.data.attachment.id}`,
    { cookie: managerCookie }
  );
  assert.equal(asFile.status, 400);
  assert.equal(asFile.data.error, 'link_deliverable');

  // Same gate, now satisfied.
  const submitted = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { note: 'الشيت جاهز' },
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  assert.equal(submitted.data.task.stage, 'review');
});

test('clearing a task away is an archive, and the purge is two authorities deep', async () => {
  const { task } = await create(
    '/tasks',
    {
      title: 'Filed by mistake',
      department: 'marketing',
      subteam: 'creative',
      stage: 'pending',
      assigneeId: creative.user.id,
    },
    managerCookie
  );

  // The assignee cannot make the work they are measured on go away, by either
  // door — not the archive, and not the delete that used to be open to them.
  const employeeArchive = await request(`/tasks/${task.id}/archive`, {
    method: 'POST',
    cookie: creativeCookie,
  });
  assert.equal(employeeArchive.status, 403);
  assert.equal(employeeArchive.data.error, 'archive_forbidden');

  const employeeDelete = await request(`/tasks/${task.id}`, {
    method: 'DELETE',
    cookie: creativeCookie,
  });
  assert.equal(employeeDelete.status, 403);

  const archived = await request(`/tasks/${task.id}/archive`, {
    method: 'POST',
    cookie: managerCookie,
    body: { reason: 'مكررة' },
  });
  assert.equal(archived.status, 200);
  assert.equal(archived.data.task.archivedBy, manager.user.id);
  assert.equal(archived.data.task.archiveReason, 'مكررة');

  // Off the board for everyone, but not gone: the record is still fetchable by
  // id, which is the whole difference between archiving and deleting.
  const board = await request('/tasks', { cookie: managerCookie });
  assert.equal(board.data.tasks.some((item) => item.id === task.id), false);
  const employeeBoard = await request('/tasks', { cookie: creativeCookie });
  assert.equal(employeeBoard.data.tasks.some((item) => item.id === task.id), false);
  const stillThere = await request(`/tasks/${task.id}`, { cookie: managerCookie });
  assert.equal(stillThere.status, 200);
  assert.equal(stillThere.data.task.title, 'Filed by mistake');

  // Nothing carries on inside the archive — no edits, no lifecycle, no comments.
  for (const [pathname, options] of [
    [`/tasks/${task.id}`, { method: 'PATCH', body: { progress: 40 } }],
    [`/tasks/${task.id}/start`, { method: 'POST' }],
    [`/tasks/${task.id}/comments`, { method: 'POST', body: { body: 'hello' } }],
  ]) {
    const blocked = await request(pathname, { ...options, cookie: creativeCookie });
    assert.equal(blocked.status, 409, `${pathname} should be closed while archived`);
    assert.equal(blocked.data.error, 'task_archived');
  }

  // Destroying the record is an administrator's retention call, not the
  // department manager's — even for work they archived themselves.
  const managerPurge = await request(`/tasks/${task.id}`, {
    method: 'DELETE',
    cookie: managerCookie,
  });
  assert.equal(managerPurge.status, 403);

  const restored = await request(`/tasks/${task.id}/restore`, {
    method: 'POST',
    cookie: managerCookie,
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.task.archivedAt, null);
  const backOnBoard = await request('/tasks', { cookie: creativeCookie });
  assert.equal(backOnBoard.data.tasks.some((item) => item.id === task.id), true);

  // A live task cannot be purged even by an administrator: the archive is the
  // step in between where somebody still gets the chance to notice.
  const purgeLive = await request(`/tasks/${task.id}`, { method: 'DELETE', cookie: adminCookie });
  assert.equal(purgeLive.status, 409);
  assert.equal(purgeLive.data.error, 'archive_required');

  await request(`/tasks/${task.id}/archive`, { method: 'POST', cookie: adminCookie });
  const purged = await request(`/tasks/${task.id}`, { method: 'DELETE', cookie: adminCookie });
  assert.equal(purged.status, 200);
  const afterPurge = await request(`/tasks/${task.id}`, { cookie: adminCookie });
  assert.equal(afterPurge.status, 404);
});

test('the overview counts rework, queue depth and first-pass approvals', async () => {
  const overview = await request('/tasks/overview?department=marketing', { cookie: managerCookie });
  assert.equal(overview.status, 200);
  const row = overview.data.people.find((person) => person.user.id === creative.user.id);

  assert.equal(row.completed, 1);
  assert.equal(row.returned, 1);
  // The one approved task went back once, so nothing was approved first time.
  assert.equal(row.firstPassRate, 0);
  assert.equal(row.averageScore, 70.4);
  assert.equal(row.reworkCycles, 2);
  assert.equal(row.onTimeRate, 100);
  assert.equal(typeof overview.data.summary.awaitingReview, 'number');
});

test('the Marketing Pending reset follows the user permission', async () => {
  const employeeReset = await request(
    `/tasks/${completedMarketingTaskId}/reset-to-pending`,
    { method: 'POST', cookie: creativeCookie }
  );
  assert.equal(employeeReset.status, 403);

  // Seddik can pull a fully approved and scored task back without needing the
  // generic task-edit permission his account deliberately does not carry.
  const finalApproverReset = await request(
    `/tasks/${completedMarketingTaskId}/reset-to-pending`,
    { method: 'POST', body: { order: 125 }, cookie: finalApproverCookie }
  );
  assert.equal(finalApproverReset.status, 200);
  assert.equal(finalApproverReset.data.task.stage, 'pending');
  assert.equal(finalApproverReset.data.task.order, 125);
  assert.equal(finalApproverReset.data.task.progress, 0);
  assert.equal(finalApproverReset.data.task.startedAt, null);
  assert.equal(finalApproverReset.data.task.submittedAt, null);
  assert.equal(finalApproverReset.data.task.submittedBy, null);
  assert.equal(finalApproverReset.data.task.submissionNote, '');
  assert.equal(finalApproverReset.data.task.reviewedAt, null);
  assert.equal(finalApproverReset.data.task.reviewedBy, null);
  assert.equal(finalApproverReset.data.task.reviewDecision, null);
  assert.equal(finalApproverReset.data.task.completedAt, null);
  assert.equal(finalApproverReset.data.task.score, null);
  assert.equal(finalApproverReset.data.task.scoreBy, null);
  assert.equal(finalApproverReset.data.task.reworkCount, 2);
  assert.equal(finalApproverReset.data.task.scorePenaltyPercent, 20);
  assert.equal(finalApproverReset.data.task.attachmentCount, 1);

  const employeeAlerts = await request('/notifications', { cookie: creativeCookie });
  assert.ok(
    employeeAlerts.data.notifications.some(
      (notification) =>
        notification.type === 'task.reset_pending' &&
        notification.link === `/tasks?task=${completedMarketingTaskId}`
    )
  );

  // Mirna has the same reset from a non-terminal stage.
  const { task: workingTask } = await create(
    '/tasks',
    {
      title: 'Reset a working Marketing task',
      department: 'marketing',
      stage: 'pending',
    },
    managerCookie
  );
  const started = await request(`/tasks/${workingTask.id}/start`, {
    method: 'POST',
    cookie: managerCookie,
  });
  assert.equal(started.status, 200);
  assert.equal(started.data.task.stage, 'working');

  // The name/legacy workflow role is only the initial default. Once an admin
  // unticks the permission it must stop immediately, then work again when the
  // same permission is granted back.
  assert.ok(manager.user.effectivePermissions.includes(PERMISSIONS.TASKS_RESET_PENDING));
  const withoutReset = manager.user.effectivePermissions.filter(
    (permission) => permission !== PERMISSIONS.TASKS_RESET_PENDING
  );
  const revoked = await request(`/users/${manager.user.id}`, {
    method: 'PATCH',
    body: { permissions: withoutReset },
    cookie: adminCookie,
  });
  assert.equal(revoked.status, 200);
  assert.equal(
    revoked.data.user.effectivePermissions.includes(PERMISSIONS.TASKS_RESET_PENDING),
    false
  );
  const mirnaDenied = await request(`/tasks/${workingTask.id}/reset-to-pending`, {
    method: 'POST',
    cookie: managerCookie,
  });
  assert.equal(mirnaDenied.status, 403);

  const granted = await request(`/users/${manager.user.id}`, {
    method: 'PATCH',
    body: { permissions: [...withoutReset, PERMISSIONS.TASKS_RESET_PENDING] },
    cookie: adminCookie,
  });
  assert.equal(granted.status, 200);

  const mirnaReset = await request(`/tasks/${workingTask.id}/reset-to-pending`, {
    method: 'POST',
    cookie: managerCookie,
  });
  assert.equal(mirnaReset.status, 200);
  assert.equal(mirnaReset.data.task.stage, 'pending');

  const activity = await request('/notifications/activity', { cookie: adminCookie });
  assert.ok(
    activity.data.activity.some(
      (entry) => entry.action === 'task.reset_pending' && entry.subjectId === workingTask.id
    )
  );
});

test('a sub-team scope hides the rest of the department but never own work', () => {
  const designer = {
    id: 'designer',
    organizationId: 'engosoft',
    department: 'marketing',
    subteam: 'creative',
    role: 'member',
    status: 'active',
    visibilityScope: 'subteam',
  };
  const buyer = {
    id: 'buyer',
    organizationId: 'engosoft',
    department: 'marketing',
    subteam: 'performance',
    role: 'member',
    status: 'active',
  };
  // Filing work is a manager's act now, so no employee is the author of their
  // own card — which is what makes the sub-team rule the thing under test here
  // rather than the "always see your own work" fallback.
  const base = { organizationId: 'engosoft', department: 'marketing', createdBy: 'lead' };

  const creativeTask = { ...base, id: 't1', subteam: 'creative', assigneeId: null };
  const performanceTask = { ...base, id: 't2', subteam: 'performance', assigneeId: buyer.id };
  const assignedAcross = { ...base, id: 't3', subteam: 'performance', assigneeId: designer.id };
  const departmentWide = { ...base, id: 't4', subteam: null, assigneeId: null };

  assert.equal(canViewTask(designer, creativeTask), true);
  assert.equal(canViewTask(designer, performanceTask), false);
  // Work handed to them personally outranks the scope — hiding it would be a bug.
  assert.equal(canViewTask(designer, assignedAcross), true);
  assert.equal(canViewTask(designer, departmentWide), false);
  // The colleague who set nothing gets the same sub-team default from their
  // role, so the creative board is not their business either.
  assert.equal(canViewTask(buyer, creativeTask), false);
  assert.equal(canViewTask(buyer, performanceTask), true);

  assert.deepEqual(
    visiblePeople(designer, [designer, buyer]).map((person) => person.id),
    [designer.id]
  );
  assert.equal(canAssignUser(designer, buyer, 'marketing'), false);
});

test('the sub-team default falls through where no sub-team exists', () => {
  // Sales declares no sub-teams at all, so a sub-team default would have left
  // its staff seeing nothing but their own rows. The default degrades to the
  // department; an explicit choice made by an administrator never does.
  const seller = {
    id: 'seller',
    organizationId: 'engosoft',
    department: 'sales',
    role: 'member',
    status: 'active',
  };
  const colleagueTask = {
    id: 's1',
    organizationId: 'engosoft',
    department: 'sales',
    createdBy: 'someone',
    assigneeId: 'someone',
  };

  assert.equal(visibilityFor(seller), 'department');
  assert.equal(canViewTask(seller, colleagueTask), true);
  assert.equal(visibilityFor({ ...seller, visibilityScope: 'subteam' }), 'subteam');
  assert.equal(canViewTask({ ...seller, visibilityScope: 'subteam' }, colleagueTask), false);
});

test('Mai sees and can assign only Abu Alaa, Abdullah and Habiba Askar', () => {
  const mai = {
    id: 'mai',
    name: 'Mai',
    email: 'mai@engosoft.com',
    organizationId: 'engosoft',
    department: 'marketing',
    role: 'manager',
    status: 'active',
  };
  const people = [
    mai,
    { id: 'alaa', name: 'أبو العلا', organizationId: 'engosoft', department: 'marketing', status: 'active' },
    { id: 'abdullah', name: 'عبد الله', organizationId: 'engosoft', department: 'marketing', status: 'active' },
    { id: 'habiba', name: 'حبيبة عسكر', organizationId: 'engosoft', department: 'marketing', status: 'active' },
    { id: 'other', name: 'شخص آخر', organizationId: 'engosoft', department: 'marketing', status: 'active' },
  ];
  assert.deepEqual(visiblePeople(mai, people).map((person) => person.id), ['alaa', 'abdullah', 'habiba']);
  assert.equal(canAssignUser(mai, people[1], 'marketing'), true);
  assert.equal(canAssignUser(mai, people[4], 'marketing'), false);
});

test('each authority is its own key, and legacy overrides keep all four', () => {
  const base = {
    id: 'x',
    organizationId: 'engosoft',
    department: 'marketing',
    status: 'active',
  };
  const employee = { ...base, role: 'member' };
  const boss = { ...base, role: 'manager' };
  const task = {
    id: 'k',
    organizationId: 'engosoft',
    department: 'marketing',
    createdBy: employee.id,
    assigneeId: employee.id,
    stage: 'review',
  };

  // Nothing on the commissioning side of the contract reaches an employee, and
  // having filed the task grants none of it back.
  for (const permission of [
    PERMISSIONS.TASKS_CREATE,
    PERMISSIONS.TASKS_ASSIGN,
    PERMISSIONS.TASKS_REVIEW,
    PERMISSIONS.TASKS_APPROVE,
    PERMISSIONS.TASKS_SCORE,
    PERMISSIONS.TASKS_ARCHIVE,
  ]) {
    assert.equal(can(employee, permission), false, `member should not hold ${permission}`);
    assert.equal(can(boss, permission), true, `manager should hold ${permission}`);
  }
  assert.equal(canManageTaskPlan(employee, task), false);
  assert.equal(canReview(employee, task), false);
  assert.equal(canReopen(employee, { ...task, stage: 'done' }), false);

  // Clearing the board and destroying the record are different powers. A manager
  // archives; only an administrator purges, so a department manager can never be
  // the one who makes a task's history stop existing.
  const archived = { ...task, archivedAt: '2026-01-01T00:00:00.000Z' };
  assert.equal(canArchiveTask(employee, task), false);
  assert.equal(canArchiveTask(boss, task), true);
  assert.equal(can(boss, PERMISSIONS.TASKS_PUBLISH), false);
  assert.equal(can(boss, PERMISSIONS.TASKS_RESET_PENDING), false);
  assert.equal(can(boss, PERMISSIONS.TASKS_DELETE_ANY), false);
  assert.equal(canDeleteTask(employee, archived), false);
  assert.equal(canDeleteTask(boss, archived), false);
  assert.equal(canDeleteTask({ ...base, role: 'admin' }, archived), true);

  // The keys are genuinely independent: a reviewer who may send work back need
  // not be able to close it or put a number on anyone's record.
  const readOnlyReviewer = {
    ...base,
    role: 'member',
    permissions: [PERMISSIONS.TASKS_VIEW, PERMISSIONS.TASKS_VIEW_TEAM, PERMISSIONS.TASKS_REVIEW],
  };
  assert.equal(canReview(readOnlyReviewer, task), true);
  assert.equal(canApproveWork(readOnlyReviewer), false);
  assert.equal(canScoreWork(readOnlyReviewer), false);

  // Marketing's two operational exceptions are permissions too: a name or
  // legacy workflow role grants nothing after its initial provisioning, while
  // an explicitly appointed member can use either action.
  const signoffTask = { ...task, stage: 'approved' };
  const namedWithoutPermissions = {
    ...base,
    role: 'member',
    permissions: [PERMISSIONS.TASKS_VIEW],
    taskWorkflowRoles: ['marketing_final_approver'],
  };
  assert.equal(canPublish(namedWithoutPermissions, signoffTask), false);
  assert.equal(canResetToPending(namedWithoutPermissions, signoffTask), false);
  const appointed = {
    ...namedWithoutPermissions,
    permissions: [
      PERMISSIONS.TASKS_VIEW,
      PERMISSIONS.TASKS_PUBLISH,
      PERMISSIONS.TASKS_RESET_PENDING,
    ],
    taskWorkflowRoles: [],
  };
  assert.equal(canPublish(appointed, signoffTask), true);
  assert.equal(canResetToPending(appointed, signoffTask), true);

  // An override saved before the split carries the old key alone, and must not
  // silently lose the three authorities that used to be bundled into it.
  const legacy = {
    ...base,
    role: 'member',
    permissions: [
      PERMISSIONS.TASKS_VIEW,
      PERMISSIONS.TASKS_VIEW_TEAM,
      PERMISSIONS.TASKS_EDIT_ANY,
    ],
  };
  for (const permission of [
    PERMISSIONS.TASKS_ASSIGN,
    PERMISSIONS.TASKS_REVIEW,
    PERMISSIONS.TASKS_APPROVE,
    PERMISSIONS.TASKS_SCORE,
  ]) {
    assert.equal(can(legacy, permission), true, `legacy override lost ${permission}`);
  }
  // A deliberately narrowed override is left exactly as the administrator saved
  // it — the back-fill only applies where none of the new keys were chosen.
  const narrowed = { ...legacy, permissions: [...legacy.permissions, PERMISSIONS.TASKS_REVIEW] };
  assert.equal(can(narrowed, PERMISSIONS.TASKS_REVIEW), true);
  assert.equal(can(narrowed, PERMISSIONS.TASKS_APPROVE), false);
});

test('a scope can narrow what a role grants but never widen it', () => {
  const member = {
    id: 'm',
    organizationId: 'engosoft',
    department: 'marketing',
    role: 'member',
    status: 'active',
    // A member has no tasks.view_all, so asking for the company is refused.
    visibilityScope: 'all',
  };
  const otherDepartment = {
    id: 't',
    organizationId: 'engosoft',
    department: 'sales',
    createdBy: 'someone',
    assigneeId: 'someone',
  };
  assert.equal(canViewTask(member, otherDepartment), false);
});

test('an invite link creates a pending account that cannot sign in until approved', async () => {
  const invite = await create(
    '/invites',
    {
      label: 'Marketing intake',
      role: 'member',
      departments: ['marketing'],
      emailDomain: 'test.local',
      maxUses: 2,
      expiresInDays: 7,
      visibilityScope: 'subteam',
    },
    adminCookie
  );
  assert.equal(invite.invite.state, 'active');
  const { token } = invite.invite;

  // The public view must not leak what the link will grant.
  const publicView = await request(`/invites/token/${token}`);
  assert.equal(publicView.status, 200);
  assert.equal(publicView.data.invite.requiresApproval, true);
  assert.equal(publicView.data.invite.departments.length, 1);
  assert.equal(publicView.data.invite.role, undefined);
  assert.equal(publicView.data.invite.permissions, undefined);
  assert.equal(publicView.data.invite.token, undefined);

  // The public invite supports Google identity, but never pretends it worked
  // when this deployment has not configured a Google web client.
  const googleWithoutConfig = await request(`/invites/token/${token}/accept-google`, {
    method: 'POST',
    body: { credential: 'not-a-token', department: 'marketing', subteam: 'creative' },
  });
  assert.equal(googleWithoutConfig.status, 503);
  assert.equal(googleWithoutConfig.data.error, 'google_not_configured');

  const joinBody = {
    name: 'Video Editor',
    email: 'editor@test.local',
    password: 'EditorPass123!',
    department: 'marketing',
    subteam: 'creative',
    jobRole: 'video_editor',
  };
  const joined = await request(`/invites/token/${token}/accept`, {
    method: 'POST',
    body: joinBody,
  });
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  assert.equal(joined.data.status, 'pending_approval');
  // Nothing that could act as a session comes back from a public endpoint.
  assert.equal(joined.cookie, null);

  // Right password, but the account is not approved yet.
  const earlyLogin = await request('/auth/login', {
    method: 'POST',
    body: { email: 'editor@test.local', password: 'EditorPass123!' },
  });
  assert.equal(earlyLogin.status, 403);
  assert.equal(earlyLogin.data.error, 'account_pending');
  assert.equal(earlyLogin.cookie, null);

  // The same email cannot be taken twice, by the link or by an administrator.
  const duplicate = await request(`/invites/token/${token}/accept`, {
    method: 'POST',
    body: { ...joinBody, name: 'Impostor' },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error, 'email_taken');

  const duplicateByAdmin = await request('/users', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      name: 'Impostor',
      email: 'editor@test.local',
      password: 'Another123!',
      role: 'member',
      department: 'marketing',
    },
  });
  assert.equal(duplicateByAdmin.status, 409);

  // The domain rule is enforced server-side, not just in the form.
  const wrongDomain = await request(`/invites/token/${token}/accept`, {
    method: 'POST',
    body: { ...joinBody, email: 'someone@gmail.com' },
  });
  assert.equal(wrongDomain.status, 400);
  assert.equal(wrongDomain.data.error, 'email_domain_mismatch');

  // A department the link does not offer is refused even though it is real.
  const wrongDepartment = await request(`/invites/token/${token}/accept`, {
    method: 'POST',
    body: { ...joinBody, email: 'newbie@test.local', department: 'sales', subteam: null },
  });
  assert.equal(wrongDepartment.status, 400);
  assert.equal(wrongDepartment.data.error, 'invalid_department');

  const pendingUser = (await request('/users', { cookie: adminCookie })).data.users.find(
    (person) => person.email === 'editor@test.local'
  );
  assert.equal(pendingUser.status, 'pending');
  assert.equal(pendingUser.role, 'member');
  // Settings came from the invite, not from the join form.
  assert.equal(pendingUser.visibilityScope, 'subteam');
  assert.equal(pendingUser.subteam, 'creative');

  const approved = await request(`/users/${pendingUser.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { status: 'active' },
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.user.status, 'active');

  const cookie = await login('editor@test.local', 'EditorPass123!');
  const counts = await request('/tasks/counts', { cookie });
  assert.equal(counts.status, 200);
  assert.equal(typeof counts.data.mine, 'number');
  // Sub-team scope: the campaign task belongs to creative, and so do they.
  const theirs = await request('/tasks', { cookie });
  assert.ok(theirs.data.tasks.every((task) => task.subteam === 'creative'));
});

test('an invite link cannot grant manager access, and a revoked link is dead', async () => {
  const escalation = await request('/invites', {
    method: 'POST',
    cookie: adminCookie,
    body: { label: 'Nope', role: 'admin' },
  });
  assert.equal(escalation.status, 400);
  assert.equal(escalation.data.error, 'role_not_invitable');

  const invite = await create('/invites', { label: 'Short lived', role: 'viewer' }, adminCookie);
  await request(`/invites/${invite.invite.id}/revoke`, { method: 'POST', cookie: adminCookie });

  const afterRevoke = await request(`/invites/token/${invite.invite.token}`);
  assert.equal(afterRevoke.status, 404);
  assert.equal(afterRevoke.data.error, 'invite_revoked');

  const blocked = await request(`/invites/token/${invite.invite.token}/accept`, {
    method: 'POST',
    body: {
      name: 'Too late',
      email: 'toolate@test.local',
      password: 'TooLate123!',
      department: 'sales',
    },
  });
  assert.equal(blocked.status, 404);

  // Creating and listing links is administrator-only.
  const asEmployee = await request('/invites', { cookie: creativeCookie });
  assert.equal(asEmployee.status, 403);
});

test('a task with owners is not free for a manager to pick up', () => {
  // The "nobody owns this, so an assigner may start it" branch used to read the
  // legacy single field. Every task written since the split leaves that field
  // absent, so a shared task read as unowned and any assigner could start or
  // hand in work that belonged to two other people.
  const manager = { id: 'm', role: 'manager', status: 'active' };
  const owner = { id: 'w', role: 'member', status: 'active' };
  const base = { department: 'marketing', stage: 'pending', createdBy: 'm' };
  const shared = {
    ...base,
    assigneeIds: ['w', 'x'],
    assignments: [
      { userId: 'w', status: 'accepted' },
      { userId: 'x', status: 'pending' },
    ],
  };

  assert.equal(canStart(manager, shared), false, 'a manager may not start owned work');
  assert.equal(canSubmit(manager, shared), false, 'nor hand it in for them');
  assert.equal(isDoer(manager, shared), false);
  assert.equal(canStart(owner, shared), true, 'the partner who accepted still can');

  // Genuinely unowned work stays pickup-able, which is the point of the branch.
  const unowned = { ...base, assigneeIds: [], assignments: [] };
  assert.equal(canStart(manager, unowned), true);
});

test('two people can own one task, both carry its score, and Marketing splits its KPI', async () => {
  // A second designer, so the shared task has a real second party rather than
  // the manager standing in for one.
  const second = await create(
    '/users',
    {
      name: 'عبدالله',
      email: 'abdullah@test.local',
      password: 'DesignPass123!',
      role: 'member',
      department: 'marketing',
      subteam: 'creative',
    },
    adminCookie
  );
  const secondCookie = await login('abdullah@test.local', 'DesignPass123!');

  const { task } = await create(
    '/tasks',
    {
      title: 'حملة مشتركة',
      department: 'marketing',
      subteam: 'creative',
      assigneeIds: [creative.user.id, second.user.id],
      dueDate: '2099-01-01',
      effortPoints: 2,
    },
    managerCookie
  );
  assert.deepEqual(task.assigneeIds, [creative.user.id, second.user.id]);
  // Marketing divides one task's KPI between the people sharing it: 50/50
  // unless the manager says otherwise.
  assert.deepEqual(task.creditShares, { [creative.user.id]: 50, [second.user.id]: 50 });

  // A split that does not add up, or names somebody not on the task, is refused.
  const badTotal = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { creditShares: { [creative.user.id]: 70, [second.user.id]: 20 } },
  });
  assert.equal(badTotal.status, 400);
  assert.equal(badTotal.data.error, 'credit_shares_total');
  const stranger = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { creditShares: { [creative.user.id]: 50, [manager.user.id]: 50 } },
  });
  assert.equal(stranger.data.error, 'credit_shares_owner_mismatch');
  // Moving credit is planning, which an owner does not get to do for themself.
  const selfServe = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: creativeCookie,
    body: { creditShares: { [creative.user.id]: 90, [second.user.id]: 10 } },
  });
  assert.equal(selfServe.status, 403);

  const reweighted = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { creditShares: { [creative.user.id]: 70, [second.user.id]: 30 } },
  });
  assert.equal(reweighted.status, 200, JSON.stringify(reweighted.data));
  assert.deepEqual(reweighted.data.task.creditShares, { [creative.user.id]: 70, [second.user.id]: 30 });
  // An ordinary save that echoes the same people keeps the split.
  const echoed = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { assigneeIds: [second.user.id, creative.user.id], notes: 'نفس الناس' },
  });
  assert.deepEqual(echoed.data.task.creditShares, { [creative.user.id]: 70, [second.user.id]: 30 });

  // Each partner answers for themselves — the manager assigned both, so both
  // start pending and neither answer speaks for the other.
  assert.deepEqual(
    task.assignments.map((row) => row.status),
    ['pending', 'pending']
  );

  await request(`/tasks/${task.id}/assignment`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { action: 'accept' },
  });
  const afterOne = await request(`/tasks/${task.id}`, { cookie: managerCookie });
  const rows = afterOne.data.task.assignments;
  assert.equal(rows.find((row) => row.userId === creative.user.id).status, 'accepted');
  assert.equal(
    rows.find((row) => row.userId === second.user.id).status,
    'pending',
    'one partner accepting must not answer for the other'
  );

  // A partner who has not answered their own assignment yet cannot hand the
  // work in — the accept gate is per person, so being on a shared task is not
  // a way around it.
  await upload(task.id, { name: 'shared.pdf' }, creativeCookie);
  const tooEarly = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: secondCookie,
    body: { note: 'لسه مقبلتش' },
  });
  assert.equal(tooEarly.status, 403);

  // The partner who did accept may hand it in for both; one submission covers
  // the task, because the deliverable is the task's, not each person's.
  const submitted = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { note: 'خلصنا الاتنين' },
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));

  const approved = await request(`/tasks/${task.id}/review`, {
    method: 'POST',
    cookie: managerCookie,
    body: { decision: 'approved', note: 'تمام' },
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.task.score, null);

  const finallyApproved = await request(`/tasks/${task.id}/publish`, {
    method: 'POST',
    cookie: finalApproverCookie,
    body: { score: 90 },
  });
  assert.equal(finallyApproved.status, 200);
  assert.equal(finallyApproved.data.task.score, 90);

  // One final approval closed it for both, and the same number lands on both records —
  // which is what "equal partners" was asked to mean.
  const overview = await request('/tasks/overview?department=marketing', {
    cookie: managerCookie,
  });
  const secondRow = overview.data.people.find((entry) => entry.user.id === second.user.id);
  assert.equal(secondRow.averageScore, 90);
  assert.ok(Number.isFinite(overview.data.people.find((entry) => entry.user.id === creative.user.id).averageScore));
  // The grade is shared whole; the credit is not. 2 effort points x 90% =
  // 1.8 points for the task, of which the 30% partner earns 0.5 (rounded) and
  // is credited 0.3 of a completed task.
  assert.equal(secondRow.completed, 1);
  assert.equal(secondRow.creditedTasks, 0.3);
  assert.equal(secondRow.effortPoints, 0.6);
  assert.equal(secondRow.earnedPoints, 0.5);
  assert.equal(secondRow.sharedTasks, 1);

  // Once the verdict is in, the split is part of the record.
  const locked = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { creditShares: { [creative.user.id]: 50, [second.user.id]: 50 } },
  });
  assert.equal(locked.status, 409);
  assert.equal(locked.data.error, 'credit_split_locked');

  // And a stranger to the task still cannot hand it in.
  const outsider = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: adminCookie,
    body: { note: 'nope' },
  });
  assert.notEqual(outsider.status, 200);
});

test('work with no file to show is handed in on its note alone', async () => {
  // The case the deliverable gate used to have no answer for: a phone call.
  // There is nothing to upload, and the only honest record of it is a sentence.
  const { task } = await create(
    '/tasks',
    {
      title: 'مكالمة مع العميل',
      department: 'marketing',
      subteam: 'creative',
      stage: 'pending',
      assigneeIds: [creative.user.id],
    },
    managerCookie
  );
  await request(`/tasks/${task.id}/assignment`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { action: 'accept' },
  });

  const handedIn = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { note: 'اتصلت بالعميل واتفقنا على ميعاد التسليم الأسبوع الجاي' },
  });
  assert.equal(handedIn.status, 200, JSON.stringify(handedIn.data));
  assert.equal(handedIn.data.task.stage, 'review');
  assert.match(handedIn.data.task.submissionNote, /اتفقنا على ميعاد/);

  // And it reaches the reviewer as an ordinary submission — nothing about the
  // rest of the lifecycle changes just because there was no file.
  const reviewed = await request(`/tasks/${task.id}/review`, {
    method: 'POST',
    cookie: managerCookie,
    body: { decision: 'approved', note: 'تمام' },
  });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
  assert.equal(reviewed.data.task.score, null);

  const scored = await request(`/tasks/${task.id}/publish`, {
    method: 'POST',
    cookie: finalApproverCookie,
    body: { score: 85 },
  });
  assert.equal(scored.status, 200, JSON.stringify(scored.data));
  assert.equal(scored.data.task.score, 85);
});

test('nothing the employee saved goes blank when the task moves to the manager', async () => {
  const { task } = await create(
    '/tasks',
    {
      title: 'حملة الخريف',
      description: 'ثلاث تصميمات للحملة',
      objective: 'رفع التسجيل',
      definitionOfDone: 'ثلاث ملفات معتمدة',
      department: 'marketing',
      subteam: 'creative',
      stage: 'pending',
      assigneeIds: [creative.user.id],
    },
    managerCookie
  );
  await request(`/tasks/${task.id}/assignment`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { action: 'accept' },
  });

  // 1–2. The employee writes their notes and saves them.
  const noted = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: creativeCookie,
    body: { notes: 'المقاسات من قسم المبيعات', progress: 60 },
  });
  assert.equal(noted.status, 200, JSON.stringify(noted.data));

  // 3–4. "What you did", handed in.
  const summary = 'صممت الثلاث بوسترات وراجعت الألوان مع الهوية';
  const handedIn = await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { note: summary },
  });
  assert.equal(handedIn.status, 200, JSON.stringify(handedIn.data));
  assert.equal(handedIn.data.task.submissionNote, summary, 'the submit answer carries the note');

  // 5–6. A comment, and a deliverable.
  const comment = await create(`/tasks/${task.id}/comments`, { body: 'رفعت الملفات' }, creativeCookie);
  const file = await upload(task.id, { name: 'autumn.pdf' }, creativeCookie);
  assert.equal(file.status, 201, JSON.stringify(file.data));

  // 7. The manager opens it — directly, and from the board list.
  const opened = await request(`/tasks/${task.id}`, { cookie: managerCookie });
  assert.equal(opened.status, 200);
  const listed = (await request('/tasks', { cookie: managerCookie })).data.tasks.find(
    (item) => item.id === task.id
  );
  for (const seen of [opened.data.task, listed]) {
    assert.equal(seen.title, 'حملة الخريف');
    assert.equal(seen.description, 'ثلاث تصميمات للحملة');
    assert.equal(seen.objective, 'رفع التسجيل');
    assert.equal(seen.definitionOfDone, 'ثلاث ملفات معتمدة');
    assert.equal(seen.notes, 'المقاسات من قسم المبيعات');
    assert.equal(seen.submissionNote, summary);
    assert.equal(seen.stage, 'review');
    assert.ok(seen.submittedAt);
    assert.equal(seen.submittedBy, creative.user.id);
    assert.equal(seen.attachmentCount, 1);
  }

  const comments = (await request(`/tasks/${task.id}/comments`, { cookie: managerCookie })).data.comments;
  assert.deepEqual(
    comments.map((item) => [item.id, item.userId, item.body, item.createdAt]),
    [[comment.comment.id, creative.user.id, 'رفعت الملفات', comment.comment.createdAt]]
  );
  const files = (await request(`/tasks/${task.id}/attachments`, { cookie: managerCookie })).data;
  assert.deepEqual(files.attachments.map((item) => item.name), ['autumn.pdf']);
});

test('tasks.move_any walks through the gates, and the record follows the card', async () => {
  const { task } = await create(
    '/tasks',
    {
      title: 'اتعملت برّه النظام',
      department: 'marketing',
      subteam: 'creative',
      stage: 'pending',
      assigneeIds: [creative.user.id],
      dueDate: '2099-01-01',
    },
    managerCookie
  );
  await request(`/tasks/${task.id}/assignment`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { action: 'accept' },
  });
  const started = await request(`/tasks/${task.id}/start`, {
    method: 'POST',
    cookie: creativeCookie,
  });
  assert.equal(started.status, 200);

  // Without the permission the gates stand exactly where they were: a manager
  // dragging live work into Done is still told to review it.
  const managerDrag = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'done' },
  });
  assert.equal(managerDrag.status, 409);
  assert.equal(managerDrag.data.error, 'review_required');

  // The administrator carries `tasks.move_any` by holding everything — but a
  // move into a done column closes the task, and nothing closes a task without
  // a number on it.
  const unscored = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { stage: 'done' },
  });
  assert.equal(unscored.status, 400);
  assert.equal(unscored.data.error, 'invalid_score');

  const outOfRange = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { stage: 'done', score: 140 },
  });
  assert.equal(outOfRange.status, 400);
  assert.equal(outOfRange.data.error, 'invalid_score');

  // A score still cannot ride along on any other move — the exception is the
  // close, not the PATCH.
  const smuggled = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { stage: 'review', score: 90 },
  });
  assert.equal(smuggled.status, 400);
  assert.equal(smuggled.data.error, 'score_before_review');

  const forced = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { stage: 'done', score: 88 },
  });
  assert.equal(forced.status, 200, JSON.stringify(forced.data));
  assert.equal(forced.data.task.stage, 'done');
  assert.ok(forced.data.task.completedAt);
  // The column says the work was delivered, so the record has to say it too —
  // and say who decided that.
  assert.ok(forced.data.task.submittedAt);
  assert.ok(forced.data.task.firstSubmittedAt);
  assert.equal(forced.data.task.reviewDecision, 'approved');
  const admin = (await request('/auth/me', { cookie: adminCookie })).data.user;
  assert.equal(forced.data.task.reviewedBy, admin.id, 'an approval nobody made is the mover’s');
  assert.ok(forced.data.task.publishedAt, 'a Marketing board models publication');
  // The number the mover typed, recorded exactly as a gate would record it.
  assert.equal(forced.data.task.score, 88);
  assert.equal(forced.data.task.scoreBeforeReworkPenalty, 88);
  assert.equal(forced.data.task.scoreBy, admin.id);
  assert.ok(forced.data.task.scoredAt);
  // The doer pressed start, so that stamp is still a real measurement.
  assert.equal(forced.data.task.startedAtInferred, false);

  const alerts = await request('/notifications', { cookie: creativeCookie });
  assert.ok(
    alerts.data.notifications.some(
      (notification) =>
        notification.type === 'task.stage_override' &&
        notification.link === `/tasks?task=${task.id}`
    ),
    'the people who owe the work are told their card moved'
  );
  const activity = await request('/notifications/activity', { cookie: adminCookie });
  assert.ok(
    activity.data.activity.some(
      (entry) => entry.action === 'task.stage_override' && entry.subjectId === task.id
    )
  );

  // And back the other way, out of the terminal column without the reopen
  // action: everything the later stages stamped is cleared, and the facts about
  // what happened — the real start, the first delivery — stay.
  const pulledBack = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { stage: 'working' },
  });
  assert.equal(pulledBack.status, 200, JSON.stringify(pulledBack.data));
  assert.equal(pulledBack.data.task.stage, 'working');
  assert.equal(pulledBack.data.task.submittedAt, null);
  assert.equal(pulledBack.data.task.completedAt, null);
  assert.equal(pulledBack.data.task.publishedAt, null);
  assert.equal(pulledBack.data.task.reviewDecision, null);
  assert.equal(pulledBack.data.task.score, null);
  assert.ok(pulledBack.data.task.startedAt, 'the day work really began is not a stamp to discard');
  assert.ok(pulledBack.data.task.firstSubmittedAt, 'the delivery that happened still happened');

  // The override does not swallow the Marketing reset. Returning a card all the
  // way to Pending clears the delivery, review, completion and score stamps as
  // one transaction and tells the assignees why — so that action keeps owning
  // the move, even for somebody who could otherwise drag anywhere.
  const toPending = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { stage: 'pending' },
  });
  assert.equal(toPending.status, 409);
  assert.equal(toPending.data.error, 'reset_pending_required');

  // Nobody else gets it by accident: it is one box on one person, and revoking
  // it puts the gate straight back.
  const managerPermissions = (await request('/users', { cookie: adminCookie })).data.users.find(
    (person) => person.id === manager.user.id
  ).effectivePermissions;
  assert.equal(managerPermissions.includes(PERMISSIONS.TASKS_MOVE_ANY), false);

  // Put a real return on the record first, so the close below has a deduction
  // to answer for: forcing the card into Done must not be worth more than
  // earning it through the review gate.
  await request(`/tasks/${task.id}/submit`, {
    method: 'POST',
    cookie: creativeCookie,
    body: { note: 'تسليم تاني' },
  });
  const sentBack = await request(`/tasks/${task.id}/review`, {
    method: 'POST',
    cookie: managerCookie,
    body: { decision: 'changes_requested', note: 'محتاجة تعديل' },
  });
  assert.equal(sentBack.status, 200, JSON.stringify(sentBack.data));
  assert.equal(sentBack.data.task.reworkCount, 1);

  const granted = await request(`/users/${manager.user.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { permissions: [...managerPermissions, PERMISSIONS.TASKS_MOVE_ANY] },
  });
  assert.equal(granted.status, 200);
  const nowAllowed = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'done', score: 70 },
  });
  assert.equal(nowAllowed.status, 200, JSON.stringify(nowAllowed.data));
  assert.equal(nowAllowed.data.task.stage, 'done');
  assert.equal(nowAllowed.data.task.scoreBeforeReworkPenalty, 70);
  assert.equal(nowAllowed.data.task.scorePenaltyPercent, 10);
  assert.equal(nowAllowed.data.task.score, 63, 'the rework deduction survives a forced close');
  assert.equal(nowAllowed.data.task.scoreBy, manager.user.id);

  const revoked = await request(`/users/${manager.user.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { permissions: managerPermissions },
  });
  assert.equal(revoked.status, 200);
  const refusedAgain = await request(`/tasks/${task.id}`, {
    method: 'PATCH',
    cookie: managerCookie,
    body: { stage: 'working' },
  });
  assert.equal(refusedAgain.status, 409);
  assert.equal(refusedAgain.data.error, 'reopen_required');
});

test('HR recurrence settings require HR scope, a real owner and a calendar rule', async () => {
  const recruiter = await create(
    '/users',
    {
      name: 'HR Recurrence Owner',
      email: 'hr-recurrence@test.local',
      password: 'HRRecurrence123!',
      role: 'member',
      department: 'hr',
      subteam: 'recruitment',
      jobRole: 'recruiter',
    },
    adminCookie
  );

  const outside = await request('/hr-operations/plans', { cookie: creativeCookie });
  assert.equal(outside.status, 403);

  const initial = await request('/hr-operations/plans', { cookie: adminCookie });
  assert.equal(initial.status, 200);
  assert.equal(initial.data.plans.length, 51);
  assert.deepEqual(initial.data.summary, {
    scheduled: 44,
    event: 7,
    enabled: 0,
    configured: 0,
  });

  const noOwner = await request('/hr-operations/plans', {
    method: 'PUT',
    cookie: adminCookie,
    body: { plans: [{ templateId: 'hr-001', enabled: true, assigneeIds: [] }] },
  });
  assert.equal(noOwner.status, 400);
  assert.equal(noOwner.data.error, 'hr_owner_required');

  const eventDriven = await request('/hr-operations/plans', {
    method: 'PUT',
    cookie: adminCookie,
    body: {
      plans: [{ templateId: 'hr-013', enabled: true, assigneeIds: [recruiter.user.id] }],
    },
  });
  assert.equal(eventDriven.status, 409);
  assert.equal(eventDriven.data.error, 'hr_event_triggered');

  const saved = await request('/hr-operations/plans', {
    method: 'PUT',
    cookie: adminCookie,
    body: {
      plans: [{ templateId: 'hr-001', enabled: true, assigneeIds: [recruiter.user.id] }],
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const plan = saved.data.plans.find((item) => item.templateId === 'hr-001');
  assert.equal(plan.enabled, true);
  assert.deepEqual(plan.assigneeIds, [recruiter.user.id]);
});

test('every move into Rework collects feedback, counts the return and deducts the final score', async () => {
  const admin = (await request('/auth/me', { cookie: adminCookie })).data.user;
  for (const source of ['pending', 'working', 'review', 'approved', 'done']) {
    const { task } = await create('/tasks', {
      title: `Rework regression from ${source}`,
      department: 'marketing', subteam: 'creative', stage: 'pending',
      assigneeIds: [creative.user.id],
    }, managerCookie);
    await request(`/tasks/${task.id}/assignment`, {
      method: 'POST', cookie: creativeCookie, body: { action: 'accept' },
    });
    let current = task;
    if (source !== 'pending') {
      const moved = await request(`/tasks/${task.id}`, {
        method: 'PATCH', cookie: adminCookie,
        body: { stage: source, ...(source === 'done' ? { score: 100 } : {}) },
      });
      assert.equal(moved.status, 200, JSON.stringify(moved.data));
      current = moved.data.task;
    }
    assert.equal(stageWriteVerdict(admin, current, 'marketing', 'rework'), 'rework');
    const refused = await request(`/tasks/${task.id}`, {
      method: 'PATCH', cookie: adminCookie, body: { stage: 'rework', note: '  ' },
    });
    assert.equal(refused.status, 400, source);
    assert.equal(refused.data.error, 'review_note_required');
    const unchanged = await request(`/tasks/${task.id}`, { cookie: adminCookie });
    assert.equal(unchanged.data.task.stage, source);
    assert.equal(unchanged.data.task.reworkCount, 0);

    const denied = await request(`/tasks/${task.id}`, {
      method: 'PATCH', cookie: creativeCookie, body: { stage: 'rework', note: 'self return' },
    });
    assert.equal(denied.status, 403);
    const note = `راجع المقاس واللوجو — ${source}`;
    // Both ordinary review authority and move_any must take the same return path.
    const returned = await request(`/tasks/${task.id}`, {
      method: 'PATCH', cookie: source === 'working' ? managerCookie : adminCookie,
      body: { stage: 'rework', note },
    });
    assert.equal(returned.status, 200, JSON.stringify(returned.data));
    assert.equal(returned.data.task.reviewDecision, 'changes_requested');
    assert.equal(returned.data.task.reviewNote, note);
    assert.ok(returned.data.task.reviewedAt);
    assert.equal(returned.data.task.reworkCount, 1);
    assert.equal(returned.data.task.scorePenaltyPercent, 10);
    assert.equal(returned.data.task.score, null);
    assert.equal(returned.data.task.scoreBeforeReworkPenalty, null);
    assert.equal(returned.data.task.completedAt, null);
    assert.equal(returned.data.task.publishedAt, null);
    assert.equal(returned.data.task.submittedAt, null);
    const own = await request(`/tasks/${task.id}`, { cookie: creativeCookie });
    assert.equal(own.data.task.reviewNote, note);
    const counts = await request('/tasks/counts', { cookie: creativeCookie });
    assert.equal(counts.data.reworkTasks.find((item) => item.id === task.id)?.scorePenaltyPercent, 10);
    const notices = await request('/notifications', { cookie: creativeCookie });
    assert.ok(notices.data.notifications.some((item) => item.type === 'task.returned' && item.link === `/tasks?task=${task.id}`));
    await request('/tasks/rework/acknowledge', { method: 'POST', cookie: creativeCookie });

    const reordered = await request(`/tasks/${task.id}`, {
      method: 'PATCH', cookie: adminCookie, body: { stage: 'rework', order: 42 },
    });
    assert.equal(reordered.status, 200);
    assert.equal(reordered.data.task.reworkCount, 1);
    assert.equal(reordered.data.task.reviewNote, note);

    const submitted = await request(`/tasks/${task.id}/submit`, {
      method: 'POST', cookie: creativeCookie, body: { note: 'التعديل اتعمل' },
    });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    const again = await request(`/tasks/${task.id}`, {
      method: 'PATCH', cookie: adminCookie, body: { stage: 'rework', note: 'محتاجين تعديل تاني' },
    });
    assert.equal(again.status, 200);
    assert.equal(again.data.task.reworkCount, 2);
    const countsAgain = await request('/tasks/counts', { cookie: creativeCookie });
    assert.equal(countsAgain.data.reworkTasks.find((item) => item.id === task.id)?.scorePenaltyPercent, 20);

    // Verify the penalty at each real completion gate, as well as forced close.
    if (source === 'done') {
      await request(`/tasks/${task.id}/submit`, {
        method: 'POST', cookie: creativeCookie, body: { note: 'التسليم النهائي' },
      });
      await request(`/tasks/${task.id}/review`, {
        method: 'POST', cookie: managerCookie, body: { decision: 'approved', note: 'تمام' },
      });
    }
    const closed = await request(`/tasks/${task.id}${source === 'done' ? '/publish' : ''}`, {
      method: source === 'done' ? 'POST' : 'PATCH', cookie: adminCookie,
      body: { stage: 'done', score: 100 },
    });
    assert.equal(closed.status, 200, JSON.stringify(closed.data));
    assert.equal(closed.data.task.scoreBeforeReworkPenalty, 100);
    assert.equal(closed.data.task.score, 80);
  }
});

test('reopening approved or signed-off work requires a new visible reason and applies rework', async () => {
  for (const stage of ['approved', 'done']) {
    const { task } = await create('/tasks', {
      title: `Reopen regression ${stage}`,
      department: 'marketing', subteam: 'creative', stage: 'pending',
      assigneeIds: [creative.user.id],
    }, managerCookie);
    await request(`/tasks/${task.id}`, {
      method: 'PATCH', cookie: adminCookie,
      body: { stage, ...(stage === 'done' ? { score: 90 } : {}) },
    });
    const missing = await request(`/tasks/${task.id}/reopen`, { method: 'POST', cookie: adminCookie });
    assert.equal(missing.status, 400);
    assert.equal(missing.data.error, 'review_note_required');
    const reopened = await request(`/tasks/${task.id}/reopen`, {
      method: 'POST', cookie: adminCookie, body: { note: 'المطلوب تعديل العنوان قبل النشر' },
    });
    assert.equal(reopened.status, 200, JSON.stringify(reopened.data));
    assert.equal(reopened.data.task.reviewDecision, 'changes_requested');
    assert.equal(reopened.data.task.reviewNote, 'المطلوب تعديل العنوان قبل النشر');
    assert.equal(reopened.data.task.reworkCount, 1);
    assert.equal(reopened.data.task.scorePenaltyPercent, 10);
    assert.equal(reopened.data.task.score, null);
    const own = await request(`/tasks/${task.id}`, { cookie: creativeCookie });
    assert.equal(own.data.task.reviewNote, reopened.data.task.reviewNote);
    const closed = await request(`/tasks/${task.id}`, {
      method: 'PATCH', cookie: adminCookie, body: { stage: 'done', score: 90 },
    });
    assert.equal(closed.status, 200);
    assert.equal(closed.data.task.score, 81);
  }
});

test('Mai Mustafa can find and assign Marketing staff within her configured scope', async () => {
  const admin = await login('admin@test.local', 'AdminPass123!');
  const password = 'MarketingTest123!';
  const { user: mai } = await create('/users', {
    name: 'Mai Mustafa', email: 'mai.mostafa@engosoft.com', password,
    role: 'manager', department: 'marketing', subteam: 'marketing_core',
    visibilityScope: 'department',
    permissions: ['tasks.view', 'tasks.view_team', 'tasks.create', 'tasks.assign'],
  }, admin);
  const { user: teammate } = await create('/users', {
    name: 'Design teammate', email: 'design-teammate@test.local', password,
    role: 'member', department: 'marketing', subteam: 'creative',
  }, admin);
  const { user: outsider } = await create('/users', {
    name: 'Sales teammate', email: 'sales-teammate@test.local', password,
    role: 'member', department: 'sales',
  }, admin);
  const cookie = await login(mai.email, password);

  const directory = await request('/auth/directory', { cookie });
  assert.equal(directory.status, 200);
  assert.ok(directory.data.users.some(({ id }) => id === teammate.id));
  assert.ok(directory.data.users.every(({ department }) => department === 'marketing'));

  const taskInput = { title: 'Marketing assignment', department: 'marketing' };
  const { task } = await create('/tasks', { ...taskInput, assigneeIds: [teammate.id] }, cookie);
  assert.deepEqual(task.assigneeIds, [teammate.id]);

  const rejected = await request('/tasks', {
    method: 'POST', cookie, body: { ...taskInput, assigneeIds: [outsider.id] },
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.data.error, 'assignee_team_mismatch');
});

test('a viewer does the work they are named on, and nothing else', async () => {
  const admin = await login('admin@test.local', 'AdminPass123!');
  const { user: viewer } = await create('/users', {
    name: 'Read only trainee', email: 'readonly-trainee@test.local', password: 'ViewerPass123!',
    role: 'viewer', department: 'it', permissions: ['apps.view', 'tasks.view'],
    appIds: ['tasks', 'chat', 'mail'], visibilityScope: 'own',
  }, admin);
  // A second viewer in the same department who can read the whole board.
  const { user: onlooker } = await create('/users', {
    name: 'Department onlooker', email: 'onlooker@test.local', password: 'ViewerPass123!',
    role: 'viewer', department: 'it', permissions: ['apps.view', 'tasks.view', 'tasks.view_team'],
    visibilityScope: 'department',
  }, admin);
  const cookie = await login(viewer.email, 'ViewerPass123!');
  const onlookerCookie = await login(onlooker.email, 'ViewerPass123!');
  const { task } = await create('/tasks', {
    title: 'Review the Solar lectures', department: 'it', assigneeIds: [viewer.id],
  }, admin);

  assert.equal(isDoer(viewer, task), true);
  assert.equal(canRespondToAssignment(viewer, task), true);
  assert.equal(mayWriteTask(viewer, task), true);
  assert.equal(canEditTask(viewer, task), true);
  assert.equal(isDoer(onlooker, task), false);
  assert.equal(canRespondToAssignment(onlooker, task), false);
  assert.equal(mayWriteTask(onlooker, task), false);
  assert.equal(canEditTask(onlooker, task), false);
  // Being named on work never makes a viewer the doer of an unowned task.
  assert.equal(isDoer(viewer, { ...task, assigneeIds: [], assignments: [], createdBy: viewer.id }), false);

  // Someone else's task — even one they can read — stays read-only to a viewer.
  const seen = await request(`/tasks/${task.id}`, { cookie: onlookerCookie });
  assert.equal(seen.status, 200);
  for (const [method, pathname, body] of [
    ['POST', '/tasks', { title: 'Forbidden new task', department: 'it' }],
    ['PATCH', `/tasks/${task.id}`, { notes: 'Forbidden note', progress: 100 }],
    ['POST', `/tasks/${task.id}/assignment`, { action: 'accept' }],
    ['POST', `/tasks/${task.id}/start`, {}],
    ['POST', `/tasks/${task.id}/submit`, { note: 'Forbidden hand-in' }],
    ['POST', `/tasks/${task.id}/comments`, { body: 'Forbidden comment' }],
    ['POST', `/tasks/${task.id}/attachments/link`, { url: 'https://example.com/forbidden' }],
    ['POST', `/tasks/${task.id}/archive`, {}],
    ['DELETE', `/tasks/${task.id}`, undefined],
  ]) {
    const result = await request(pathname, { method, cookie: onlookerCookie, body });
    assert.equal(result.status, 403, `onlooker ${method} ${pathname}: ${JSON.stringify(result.data)}`);
  }

  // The assignee: answer, write notes, comment, attach, hand in.
  const read = await request(`/tasks/${task.id}`, { cookie });
  assert.equal(read.status, 200);
  const accepted = await request(`/tasks/${task.id}/assignment`, {
    method: 'POST', cookie, body: { action: 'accept' },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const noted = await request(`/tasks/${task.id}`, {
    method: 'PATCH', cookie, body: { notes: 'Lectures 1–3 reviewed', progress: 60 },
  });
  assert.equal(noted.status, 200, JSON.stringify(noted.data));
  assert.equal(noted.data.task.notes, 'Lectures 1–3 reviewed');
  const commented = await request(`/tasks/${task.id}/comments`, {
    method: 'POST', cookie, body: { body: 'Review notes sent to Abdelrahman' },
  });
  assert.equal(commented.status, 201, JSON.stringify(commented.data));
  const linked = await request(`/tasks/${task.id}/attachments/link`, {
    method: 'POST', cookie, body: { url: 'https://example.com/review-notes' },
  });
  assert.equal(linked.status, 201, JSON.stringify(linked.data));

  // Still not the commissioning side: the brief, the plan and the board are not theirs.
  for (const [method, pathname, body] of [
    ['POST', '/tasks', { title: 'Forbidden new task', department: 'it' }],
    ['PATCH', `/tasks/${task.id}`, { title: 'Forbidden edit' }],
    ['PATCH', `/tasks/${task.id}`, { dueDate: '2030-01-01' }],
    ['POST', `/tasks/${task.id}/review`, { decision: 'approved' }],
    ['POST', `/tasks/${task.id}/archive`, {}],
    ['DELETE', `/tasks/${task.id}`, undefined],
  ]) {
    const result = await request(pathname, { method, cookie, body });
    assert.equal(result.status, 403, `assignee ${method} ${pathname}: ${JSON.stringify(result.data)}`);
  }

  const handedIn = await request(`/tasks/${task.id}/submit`, {
    method: 'POST', cookie, body: { note: 'Reviewed and returned to Abdelrahman' },
  });
  assert.equal(handedIn.status, 200, JSON.stringify(handedIn.data));
  assert.equal(taskState(handedIn.data.task), 'submitted');
  assert.equal(handedIn.data.task.submittedBy, viewer.id);

  // And the manager takes it from there.
  const reviewed = await request(`/tasks/${task.id}/review`, {
    method: 'POST', cookie: admin, body: { decision: 'approved', note: 'Good', score: 90 },
  });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
  assert.equal(taskState(reviewed.data.task), 'approved');

  const unchanged = await request(`/tasks/${task.id}`, { cookie: admin });
  assert.equal(unchanged.data.task.title, task.title);
  const apps = await request('/apps', { cookie });
  assert.deepEqual(apps.data.apps.map((app) => app.id).sort(), ['chat', 'mail', 'tasks']);
});

test('personal E-learning tasks go only to the owner and the Odoo direct manager', async () => {
  const admin = await login('admin@test.local', 'AdminPass123!');
  const password = 'TrainingPass123!';
  async function trainingAccount(name, email, role, department = 'training') {
    const { user } = await create('/users', { name, email, role, department, password }, admin);
    return { ...user, cookie: await login(email, password) };
  }
  const owner = await trainingAccount('Training Owner', 'training-owner@test.local', 'member');
  const reviewer = await trainingAccount('Training Reviewer', 'training-reviewer@test.local', 'viewer', 'operations');
  const peer = await trainingAccount('Other Training Manager', 'training-peer@test.local', 'manager');
  const viewer = await trainingAccount('Training Viewer', 'training-viewer@test.local', 'viewer');
  const { task: viewerTask } = await create('/tasks', { title: 'Personal E-learning task for viewer' }, viewer.cookie);
  assert.deepEqual(viewerTask.assigneeIds, [viewer.id]);
  const anotherAssignee = await request('/tasks', {
    method: 'POST', cookie: viewer.cookie, body: { title: 'Assign to a colleague', assigneeIds: [peer.id] },
  });
  assert.equal(anotherAssignee.status, 400);
  assert.equal(anotherAssignee.data.error, 'personal_task_owner');

  const title = 'Private storyboard draft';
  const { task } = await create('/tasks', {
    title, department: 'training', reviewManagerId: peer.id,
  }, owner.cookie);
  assert.deepEqual(task.assigneeIds, [owner.id]);
  assert.equal(task.reviewManagerId, null);
  assert.equal((await request(`/tasks/${task.id}`, { cookie: reviewer.cookie })).status, 404);
  assert.equal((await request(`/tasks/${task.id}`, {
    method: 'PATCH', cookie: owner.cookie, body: { assigneeIds: [peer.id] },
  })).status, 403);
  const file = await upload(task.id, { name: 'storyboard.pdf' }, owner.cookie);
  assert.equal(file.status, 201);
  const submitted = await request(`/tasks/${task.id}/submit`, {
    method: 'POST', cookie: owner.cookie, body: { note: 'Storyboard ready' },
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  assert.equal(submitted.data.task.reviewManagerId, reviewer.id);
  for (const cookie of [peer.cookie, viewer.cookie, admin]) {
    for (const path of ['', '/attachments', '/comments']) {
      assert.equal((await request(`/tasks/${task.id}${path}`, { cookie })).status, 404);
    }
    for (const path of ['/tasks', '/tasks?includeReviews=1', '/search?q=private+storyboard', '/notifications']) {
      const result = await request(path, { cookie });
      assert.equal(result.status, 200);
      assert.ok(!result.text.includes(title), path);
    }
  }
  for (const cookie of [peer.cookie, admin]) {
    for (const path of ['/notifications/activity?action=task', '/tasks/export.csv']) {
      const result = await request(path, { cookie });
      assert.equal(result.status, 200);
      assert.ok(!result.text.includes(title), path);
    }
  }
  const personalBoard = await request('/tasks', { cookie: reviewer.cookie });
  assert.equal(personalBoard.status, 200);
  assert.ok(!personalBoard.data.tasks.some((candidate) => candidate.id === task.id));
  const ownBoard = await request('/tasks', { cookie: viewer.cookie });
  assert.deepEqual(ownBoard.data.tasks.map((candidate) => candidate.id), [viewerTask.id]);
  const reviewBoard = await request('/tasks?includeReviews=1', { cookie: reviewer.cookie });
  assert.ok(reviewBoard.data.tasks.some((candidate) => candidate.id === task.id));
  const managerNotices = await request('/notifications', { cookie: reviewer.cookie });
  assert.ok(managerNotices.data.notifications.some((notice) => notice.link === `/tasks?task=${task.id}`));
  const managerCounts = await request('/tasks/counts', { cookie: reviewer.cookie });
  assert.equal(managerCounts.data.awaitingMyReview, 1);
  assert.equal((await request(`/tasks/${task.id}/review`, {
    method: 'POST', cookie: owner.cookie, body: { decision: 'approved' },
  })).status, 403);
  const returned = await request(`/tasks/${task.id}/review`, {
    method: 'POST', cookie: reviewer.cookie, body: { decision: 'changes_requested', note: 'Update slide one.' },
  });
  assert.equal(returned.status, 200, JSON.stringify(returned.data));
  assert.equal(returned.data.task.reviewNote, 'Update slide one.');
  assert.equal((await request(`/tasks/${task.id}/submit`, {
    method: 'POST', cookie: owner.cookie, body: { note: 'Updated slide one.' },
  })).status, 200);
  const approved = await request(`/tasks/${task.id}/review`, {
    method: 'POST', cookie: reviewer.cookie, body: { decision: 'approved' },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(taskState(approved.data.task), 'approved');
  assert.equal(approved.data.task.score, null);

  const { task: unrouted } = await create('/tasks', { title: 'Waiting for manager mapping' }, peer.cookie);
  const failed = await request(`/tasks/${unrouted.id}/submit`, {
    method: 'POST', cookie: peer.cookie, body: { note: 'Done' },
  });
  assert.equal(failed.status, 409);
  assert.equal(failed.data.error, 'personal_task_manager_missing');
  const draft = await request(`/tasks/${unrouted.id}`, { cookie: peer.cookie });
  assert.equal(taskState(draft.data.task), 'assigned');
});
