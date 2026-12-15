/**
 * Mosaed with its brain on Wakeelk (MOSAED_BACKEND=wakeelk), end to end.
 *
 * The real server runs against a scripted Wakeelk Bridge. Like the real one,
 * the fake receives the turn with the person's context and per-turn
 * credential, and calls Qodo's tools back over MCP with that credential in
 * the X-Qodo-User-Token header — so every assertion is about the real tools,
 * route guards and credential checks in Qodo:
 *   - each person gets exactly the tools (and data) the in-house agent gives them;
 *   - an employee cannot read anyone's salary; the owner can;
 *   - the credential works only for its own turn, only for Mosaed's tools;
 *   - the no-model answers never reach Wakeelk; «موافق» resumes a waiting action;
 *   - a Wakeelk failure is answered by the in-house agent.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';
import { AGENT_BRIDGE_AUDIENCE, signBridgeRequest } from './chat/bridge.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 51_000 + Math.floor(Math.random() * 900);
const AI_PORT = PORT + 1_000;
const WK_PORT = PORT + 2_000;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SSO_SECRET = 'mosaed-wakeelk-sso-secret-1234567890';

let dataDirectory;
let server;
let fakeModel;
let fakeWakeelk;
const wakeelkCalls = []; // every request the fake Bridge received
const credentials = []; // every credential it was handed

/* ── a scripted model, for the in-house fallback ─────────────────── */
function stream(res, content) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const base = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'scripted' };
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}

/* ── the scripted Wakeelk Bridge ─────────────────────────────────── */
async function callQodoTool(token, name, args, set = '') {
  const response = await fetch(`${ORIGIN}/api/agent-tools/mcp${set}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-qodo-user-token': token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const data = await response.json();
  return data.result?.content?.[0]?.text ?? JSON.stringify(data.error ?? data);
}

async function listQodoTools(token, set = '') {
  const response = await fetch(`${ORIGIN}/api/agent-tools/mcp${set}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-qodo-user-token': token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  if (!response.ok) return { status: response.status };
  return { status: 200, names: (await response.json()).result.tools.map((tool) => tool.name) };
}

const turnResult = (text, extra = {}) => ({ turnId: 'turn_x', conversationId: 'conv_x', status: 'completed', messages: [{ id: 'msg_x', seq: 1, direction: 'out', payload: { type: 'text', text } }], events: [], ...extra });
const pendingCalls = new Map(); // conversation → { name, args }

async function wakeelkAnswer(req, body) {
  const conversation = decodeURIComponent(req.url.split('/conversations/')[1].split('/')[0]);
  const token = body.user?.credential?.value;
  const key = req.headers.authorization;
  credentials.push(token);
  wakeelkCalls.push({ url: req.url, key, conversation, body });
  if (req.url.includes('/events')) {
    const pending = pendingCalls.get(conversation);
    pendingCalls.delete(conversation);
    const decision = body.payload?.decisions?.[0]?.decision;
    if (decision !== 'approve' || !pending) return turnResult('declined');
    return turnResult(`RESULT ${await callQodoTool(token, pending.name, pending.args)}`);
  }
  const text = body.message?.text ?? '';
  if (text === 'FAIL') return { httpStatus: 500, body: { code: 'internal' } };
  if (text === 'LIST' || text.endsWith(' LIST')) return turnResult(`TOOLS ${JSON.stringify(await listQodoTools(token))}`);
  if (text === 'LIST DASHBOARDS') return turnResult(`TOOLS ${JSON.stringify(await listQodoTools(token, '/dashboards'))}`);
  if (text === 'CONTEXT') return turnResult(`CONTEXT ${body.user?.attributes?.qodo_context ?? ''}`);
  const approve = text.match(/^APPROVE (\S+) (\{.*\})$/s);
  if (approve) {
    pendingCalls.set(conversation, { name: approve[1], args: JSON.parse(approve[2]) });
    return turnResult('', { status: 'waiting', messages: [], events: [{ type: 'agent.approval_required', data: { actions: [{ callId: 'call_1', tool: approve[1], input: JSON.parse(approve[2]) }] } }] });
  }
  const match = text.match(/^CALL (\S+) (\{.*\})(?: (\/dashboards))?$/s);
  if (match) return turnResult(`RESULT ${await callQodoTool(token, match[1], JSON.parse(match[2]), match[3] ?? '')}`);
  return turnResult(`ECHO ${text}`);
}

before(async () => {
  // "CALL tool {args}" → that tool call, then the tool's result back as "RESULT …"; anything else "LOCAL ANSWER".
  fakeModel = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const payload = JSON.parse(raw || '{}');
      const last = payload.messages?.at(-1) ?? {};
      if (last.role === 'tool') return stream(res, `RESULT ${last.content}`);
      const match = String(last.content ?? '').match(/^CALL (\S+) (\{.*\})$/s);
      if (!match) return stream(res, 'LOCAL ANSWER');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const base = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'scripted' };
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: match[1], arguments: match[2] } }] }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve) => fakeModel.listen(AI_PORT, '127.0.0.1', resolve));
  fakeWakeelk = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      try {
        const answer = await wakeelkAnswer(req, JSON.parse(raw || '{}'));
        if (answer.httpStatus) {
          res.writeHead(answer.httpStatus, { 'content-type': 'application/json' });
          return res.end(JSON.stringify(answer.body));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(answer));
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json' });
        if (process.env.TEST_SERVER_LOG) console.error('fake wakeelk', error);
        res.end(JSON.stringify({ code: 'fake_failed', detail: error.message }));
      }
    });
  });
  await new Promise((resolve) => fakeWakeelk.listen(WK_PORT, '127.0.0.1', resolve));

  dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'qodo-mosaed-wakeelk-'));
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDirectory,
      DATABASE_URL: '',
      CHAT_DATABASE_URL: '',
      AGENT_DATABASE_URL: '',
      PORT: String(PORT),
      NODE_ENV: 'test',
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminPass123!',
      SESSION_SECRET: 'mosaed-wakeelk-session-secret-123456',
      SSO_SECRET,
      AGENT_PROVIDER: 'openai',
      AGENT_API_KEY: 'test-key',
      AGENT_MODEL: 'scripted-model',
      AGENT_LITE_MODEL: '',
      AGENT_BASE_URL: `http://127.0.0.1:${AI_PORT}/v1`,
      AGENT_CHECKINS: 'off',
      OPENAI_API_KEY: '',
      GOOGLE_CLIENT_ID: '',
      NOD_MCP_TOKEN: '',
      INSIGHTS_MCP_URL: '',
      PULSE_MCP_URL: '',
      BIBO_MCP_URL: '',
      AGENT_TURNS_PER_10_MIN: '1000',
      MOSAED_BACKEND: 'wakeelk',
      MOSAED_TOOLS_SECRET: '',
      WAKEELK_BRIDGE_URL: `http://127.0.0.1:${WK_PORT}/v1/bridge`,
      WAKEELK_MOSAED_KEY: 'wk_full_key',
      WAKEELK_MOSAED_LITE_KEY: 'wk_lite_key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  server.stderr.on("data", (chunk) => (errors += chunk));
  if (process.env.TEST_SERVER_LOG) server.stderr.on("data", (chunk) => process.stderr.write(chunk));
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(`${ORIGIN}/api/health`)).ok) break;
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!(await fetch(`${ORIGIN}/api/health`)).ok) throw new Error(`server did not start\n${errors}`);
  await setUp();
});

after(async () => {
  server?.kill();
  await new Promise((resolve) => fakeModel?.close(resolve));
  await new Promise((resolve) => fakeWakeelk?.close(resolve));
  if (dataDirectory?.startsWith(os.tmpdir())) await fs.rm(dataDirectory, { recursive: true, force: true });
});

/* ── helpers ─────────────────────────────────────────────────────── */
async function api(pathname, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(`${ORIGIN}/api${pathname}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data, text, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? null };
}

/** A message to Mosaed from the «مساعد» app, as `email` — the real bridge, signed as the app signs it. */
async function say(email, text, conversationId = '11111111-2222-3333-4444-555555555555') {
  const { body, headers } = await signBridgeRequest(SSO_SECRET, { audience: AGENT_BRIDGE_AUDIENCE, email, payload: { text, conversationId } });
  const response = await fetch(`${ORIGIN}/api/agent-bridge/turn`, { method: 'POST', headers, body });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data;
}

const resultOf = (reply) => {
  assert.match(reply.text, /^RESULT /, reply.text);
  return reply.text.slice('RESULT '.length);
};
const toolsOf = (reply) => JSON.parse(reply.text.replace(/^TOOLS /, ''));

const people = {};
const PASSWORD = 'Person-Pass-2026!';
async function setUp() {
  const login = await api('/auth/login', { method: 'POST', body: { email: 'admin@test.local', password: 'AdminPass123!' } });
  people.admin = { email: 'admin@test.local', cookie: login.cookie };
  const make = async (key, fields) => {
    const created = await api('/users', { method: 'POST', cookie: people.admin.cookie, body: { password: PASSWORD, ...fields } });
    assert.ok([200, 201].includes(created.status), `${key}: ${created.text}`);
    const signedIn = await api('/auth/login', { method: 'POST', body: { email: fields.email, password: PASSWORD } });
    people[key] = { id: created.data.user.id, email: fields.email, cookie: signedIn.cookie };
  };
  await make('salesMember', { name: 'Sales Member', email: 'sales.member@test.local', role: 'member', department: 'sales' });
  await make('marketingMember', { name: 'Marketing Member', email: 'marketing.member@test.local', role: 'member', department: 'marketing' });
  await make('salesManager', { name: 'Sales Manager', email: 'sales.manager@test.local', role: 'manager', department: 'sales' });
  for (const [title, department, assignee] of [
    ['TASK-SALES-ONLY', 'sales', people.salesMember.id],
    ['TASK-MARKETING-ONLY', 'marketing', people.marketingMember.id],
  ]) {
    const created = await api('/tasks', { method: 'POST', cookie: people.admin.cookie, body: { title, department, assigneeIds: [assignee] } });
    assert.ok([200, 201].includes(created.status), created.text);
  }
}
const titlesIn = (text) => ['TASK-SALES-ONLY', 'TASK-MARKETING-ONLY'].filter((title) => text.includes(title));

/* ── the tests ───────────────────────────────────────────────────── */

test('a turn reaches Wakeelk with the person, their context and a credential — never the credential in the model context', async () => {
  const before = wakeelkCalls.length;
  const reply = await say(people.salesMember.email, 'CONTEXT');
  const call = wakeelkCalls.at(-1);
  assert.equal(wakeelkCalls.length, before + 1);
  assert.equal(call.key, 'Bearer wk_full_key', 'a heavy/unknown request goes to the main agent');
  assert.equal(call.body.userId, `qodo:${people.salesMember.id}`);
  assert.equal(call.body.user.email, 'sales.member@test.local');
  assert.match(reply.text, /Who you are talking to/);
  assert.match(reply.text, /Sales Member/);
  assert.match(reply.text, /Daily check-in/);
  const token = call.body.user.credential.value;
  assert.ok(token && token.length > 40);
  assert.ok(!JSON.stringify(call.body.user.attributes).includes(token), 'the credential is not in the attributes the model reads');
  assert.ok(!call.body.message.text.includes(token));
});

test('simple personal requests go to the lite agent, with only the lite tools', async () => {
  const reply = await say(people.salesMember.email, 'اعمل مهمة LIST');
  assert.equal(wakeelkCalls.at(-1).key, 'Bearer wk_lite_key');
  assert.match(wakeelkCalls.at(-1).conversation, /:lite$/);
  const lite = toolsOf(reply);
  assert.equal(lite.status, 200);
  const { LITE_TOOLS } = await import('./agent/chatAgent.js');
  assert.ok(lite.names.length > 5);
  for (const name of lite.names) assert.ok(LITE_TOOLS.has(name), `${name} is not a lite tool`);
  assert.ok(!lite.names.includes('qodo_get'));
  assert.equal((await listQodoTools(credentials.at(-1))).status, 401, 'the credential died with its turn');
});

test('each person is offered the same tools as the in-house agent gives them', async () => {
  const member = toolsOf(await say(people.salesMember.email, 'LIST'));
  const admin = toolsOf(await say(people.admin.email, 'LIST'));
  assert.equal(member.status, 200);
  for (const name of ['search_tasks', 'create_task', 'find_people', 'qodo_get', 'hr_employee_profile', 'checkin_record_plan', 'create_reminder', 'create_schedule', 'make_report_file', 'telegram_link']) {
    assert.ok(member.names.includes(name), `member lacks ${name}`);
  }
  assert.ok(admin.names.length >= member.names.length);
  const dashboards = toolsOf(await say(people.salesMember.email, 'LIST DASHBOARDS'));
  assert.deepEqual(dashboards.names, [], 'no upstream configured here → no dashboard tools');
});

test('tasks: Wakeelk sees exactly what the board shows the person', async () => {
  for (const who of ['salesMember', 'marketingMember', 'salesManager', 'admin']) {
    const board = await api('/tasks', { cookie: people[who].cookie });
    const viaWakeelk = resultOf(await say(people[who].email, 'CALL search_tasks {"query":"TASK"}'));
    assert.deepEqual(titlesIn(viaWakeelk), titlesIn(board.text), `${who}: Wakeelk and board differ`);
  }
});

test('an employee cannot read anyone\'s salary through Wakeelk; the owner can', async () => {
  for (const endpoint of ['/api/hr/payroll', '/api/hr/payroll/closings']) {
    const member = resultOf(await say(people.salesMember.email, `CALL qodo_get {"endpoint":"${endpoint}"}`));
    const status = Number(member.match(/"httpStatus":(\d+)/)?.[1]);
    const direct = await api(endpoint.replace(/^\/api/, ''), { cookie: people.salesMember.cookie });
    assert.equal(status, direct.status, `${endpoint}: Wakeelk ${status}, screen ${direct.status}`);
    assert.ok(status === 403 || status === 404, `${endpoint}: a member must be refused, got ${status}`);
  }
  const owner = resultOf(await say(people.admin.email, 'CALL qodo_get {"endpoint":"/api/hr/payroll"}'));
  assert.ok(!/"httpStatus":40[13]/.test(owner), `the owner is refused: ${owner.slice(0, 200)}`);
});

test('the team day: members refused, a manager gets their department', async () => {
  const member = resultOf(await say(people.salesMember.email, 'CALL team_checkins {}'));
  assert.match(member, /managers only/);
  const manager = resultOf(await say(people.salesManager.email, 'CALL team_checkins {}'));
  assert.doesNotMatch(manager, /managers only/);
});

test('the credential is good only for its own turn, only here, and cannot be forged', async () => {
  await say(people.admin.email, 'CALL list_departments {}');
  const used = credentials.at(-1);
  const replay = await fetch(`${ORIGIN}/api/agent-tools/call/search_tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-qodo-user-token': used }, body: '{}' });
  assert.equal(replay.status, 401, 'replayed after the turn ended');

  const forged = await new SignJWT({ uid: 'x', scope: 'full' }).setProtectedHeader({ alg: 'HS256' }).setIssuer('qodo-mosaed').setAudience('qodo-agent-tools').setSubject('admin@test.local').setJti('j').setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode('not-the-secret-but-long-enough'));
  const withForged = await fetch(`${ORIGIN}/api/agent-tools/tools`, { headers: { 'x-qodo-user-token': forged } });
  assert.equal(withForged.status, 401);

  // Signed with the real secret but not minted for a live turn (or another purpose's audience): refused.
  const notMinted = await new SignJWT({ uid: 'x', scope: 'full' }).setProtectedHeader({ alg: 'HS256' }).setIssuer('qodo-mosaed').setAudience('qodo-agent-tools').setSubject('admin@test.local').setJti('never-minted').setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode(SSO_SECRET));
  assert.equal((await fetch(`${ORIGIN}/api/agent-tools/tools`, { headers: { 'x-qodo-user-token': notMinted } })).status, 401);
  const { headers } = await signBridgeRequest(SSO_SECRET, { audience: AGENT_BRIDGE_AUDIENCE, email: 'admin@test.local', payload: {} });
  assert.equal((await fetch(`${ORIGIN}/api/agent-tools/tools`, { headers: { authorization: headers.Authorization } })).status, 401, 'a bridge token is not a tools credential');
  assert.equal((await fetch(`${ORIGIN}/api/agent-tools/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })).status, 401);
});

test('the no-model answers stay in Qodo and never reach Wakeelk', async () => {
  const before = wakeelkCalls.length;
  const reply = await say(people.salesMember.email, 'مهامي');
  assert.equal(wakeelkCalls.length, before, '«مهامي» went to Wakeelk');
  assert.ok(reply.text.length > 0);
  // …and the next turn carries it as context, so a follow-up still has it.
  const next = await say(people.salesMember.email, 'CONTEXT');
  assert.match(next.text, /Just before this message/);
  assert.match(next.text, /مهامي/);
});

test('an action that waits: the reply asks for «موافق», and «موافق» runs it', async () => {
  const conversation = '99999999-2222-3333-4444-555555555555';
  const asked = await say(people.salesMember.email, 'APPROVE list_departments {}', conversation);
  assert.equal(asked.pendingAction, true);
  assert.match(asked.text, /اضغط «موافق»/);
  const done = await say(people.salesMember.email, 'موافق', conversation);
  assert.equal(done.pendingAction, false);
  assert.match(done.text, /^RESULT /);
  assert.equal(wakeelkCalls.at(-1).body.name, 'agent.approval');
  assert.equal(wakeelkCalls.at(-1).body.payload.decisions[0].decision, 'approve');

  await say(people.salesMember.email, 'APPROVE list_departments {}', conversation);
  const declined = await say(people.salesMember.email, 'لا', conversation);
  assert.equal(wakeelkCalls.at(-1).body.payload.decisions[0].decision, 'reject');
  assert.equal(declined.text, 'declined');
});

test('if Wakeelk fails, the in-house agent answers the same turn', async () => {
  const reply = await say(people.salesMember.email, 'FAIL');
  assert.equal(reply.text, 'LOCAL ANSWER');
});

/** The same tool through the in-house agent (the dashboard panel's graph, which MOSAED_BACKEND does not touch). */
async function viaLocal(cookie, tool, args) {
  const response = await api('/agent/chat', { method: 'POST', cookie, body: { message: `CALL ${tool} ${JSON.stringify(args)}`, lang: 'ar' } });
  assert.equal(response.status, 200, response.text);
  const text = response.text
    .split('\n\n')
    .map((frame) => frame.split('\n').find((line) => line.startsWith('data: ')))
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(6)))
    .filter((event) => event.type === 'text')
    .map((event) => event.delta)
    .join('');
  assert.match(text, /^RESULT /, `${tool}: ${text.slice(0, 200)}`);
  return text.slice('RESULT '.length);
}

/** Figures that move between two calls a second apart (timings, clocks) are not what is compared. */
const steady = (text) => text.replace(/"(ms|at|now|generatedAt|updatedAt|createdAt|fetchedAt|asOf|time|clock)":"?[^",}]*"?/g, '"$1":_').replace(/\d{2}:\d{2}(:\d{2})?/g, 'HH:MM');

/** Every read tool a workspace person has, with arguments that exercise it. */
const READ_CALLS = [
  ['list_projects', {}], ['project_health', {}], ['project_overdue_work', {}], ['project_workload', {}],
  ['list_apps', {}], ['list_departments', {}], ['search_tasks', { query: 'TASK' }], ['search_tasks', { mine: true }],
  ['task_summary', {}], ['decision_brief', { focus: 'delivery' }], ['list_team', {}], ['recent_activity', { limit: 5 }],
  ['insights_metrics', { period: 'this_month' }], ['insights_campaigns', { period: 'this_month' }], ['insights_creatives', { period: 'this_month' }],
  ['support_metrics', {}], ['hr_employee_profile', { employee: 'Sales Member' }], ['hr_attendance_today', {}], ['sales_kpi', {}],
  ['qodo_list_endpoints', { module: 'HR' }], ['qodo_get', { endpoint: '/api/tasks' }], ['qodo_get', { endpoint: '/api/hr/people' }],
  ['checkin_get', {}], ['team_checkins', {}], ['list_reminders', {}], ['list_schedules', {}], ['find_people', { name: 'Sales' }],
  ['name_spellings', {}],
];

test('every read tool answers the same through Wakeelk as through the in-house agent, for each role', async () => {
  // On Wakeelk the model calls `ws_search_tasks`, so tool names inside results read that way too; nothing else differs.
  const { renamer, ENTRY } = await import('./agent/wakeelk/names.js');
  const { WORKSPACE_TOOLS } = await import('./agent/wakeelk/spec.js');
  const asOnWakeelk = renamer(new Map(WORKSPACE_TOOLS.map((name) => [name, ENTRY.workspace])));
  for (const who of ['salesMember', 'salesManager', 'admin']) {
    for (const [tool, args] of READ_CALLS) {
      const local = asOnWakeelk(await viaLocal(people[who].cookie, tool, args));
      const remote = resultOf(await say(people[who].email, `CALL ${tool} ${JSON.stringify(args)}`));
      assert.equal(steady(remote), steady(local), `${who} ${tool}: Wakeelk and in-house differ`);
    }
  }
});

test('the write tools run as the person through Wakeelk, with the in-house rules', async () => {
  const conversation = '77777777-2222-3333-4444-555555555555';
  // create_task: a member has no tasks.create (refused, as in-house); a manager makes one for themselves.
  const refused = resultOf(await say(people.salesMember.email, 'CALL create_task {"title":"WK-MEMBER-TASK","assigneeName":"Sales Member"}', conversation));
  assert.match(refused, /صلاحية|not allowed/i, refused);
  const own = resultOf(await say(people.salesManager.email, 'CALL create_task {"title":"WK-OWN-TASK","assigneeName":"Sales Manager"}', conversation));
  assert.doesNotMatch(own, /"error"/, own);
  assert.match((await api('/tasks', { cookie: people.salesManager.cookie })).text, /WK-OWN-TASK/);
  const status = resultOf(await say(people.salesManager.email, 'CALL update_task_status {"title":"WK-OWN-TASK","status":"started"}', conversation));
  assert.doesNotMatch(status, /"error"/, status);
  const other = resultOf(await say(people.salesMember.email, 'CALL update_task_status {"title":"TASK-MARKETING-ONLY","status":"done"}', conversation));
  assert.match(other, /error/i, 'a member cannot report progress on someone else\'s task');
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const reminder = resultOf(await say(people.salesMember.email, `CALL create_reminder {"text":"WK reminder","when":"${soon} 10:00"}`, conversation));
  assert.doesNotMatch(reminder, /"error"/, reminder);
  assert.match(resultOf(await say(people.salesMember.email, 'CALL list_reminders {}', conversation)), /WK reminder/);
  const plan = resultOf(await say(people.salesMember.email, 'CALL checkin_record_plan {"items":[{"title":"WK plan item"}]}', conversation));
  assert.doesNotMatch(plan, /"error"/, plan);
  assert.match(resultOf(await say(people.salesMember.email, 'CALL checkin_get {}', conversation)), /WK plan item/);
  // Only the owner and HR may correct a name's spelling.
  const spelling = resultOf(await say(people.salesMember.email, 'CALL set_name_spelling {"name":"Sales Member","nameAr":"سيلز"}', conversation));
  assert.match(spelling, /error/i);
});

test('a scheduled report runs read-only: no write tool is offered to it', async () => {
  const { toolsForCredential } = await import('./routes/agentTools.js');
  const user = { id: 'u', role: 'admin', department: 'general', email: 'x@test.local' };
  const read = await toolsForCredential(user, { scope: 'read', jti: 'j' });
  assert.ok(read.length > 10);
  assert.ok(read.every((tool) => !tool.write), read.filter((tool) => tool.write).map((tool) => tool.name).join());
  const full = await toolsForCredential(user, { scope: 'full', jti: 'k' });
  assert.ok(full.some((tool) => tool.name === 'create_task'));
});
