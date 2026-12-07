/**
 * The Qodo agent answers with the asking person's permissions — no more, no less.
 *
 * The real server runs with a scripted OpenAI-compatible model that calls
 * exactly the tool the test names ("CALL tool {args}") and then repeats the
 * tool's result. So each assertion is about the real tools, the real route
 * guards and the real internal per-person requests, never about a model's
 * judgement. The rule tested throughout: what the agent returns to someone is
 * what that same person's own screens return to them.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 47_000 + Math.floor(Math.random() * 900);
const AI_PORT = PORT + 1_000;
const ORIGIN = `http://127.0.0.1:${PORT}`;

let dataDirectory;
let server;
let fakeModel;
const offered = []; // tool names the model was offered, per model call

/* ── the scripted model ─────────────────────────────────────────── */

function stream(res, delta, finish) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const base = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'scripted' };
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}

before(async () => {
  fakeModel = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      offered.push((payload.tools ?? []).map((tool) => tool.function.name));
      const last = payload.messages.at(-1);
      if (last.role === 'tool') return stream(res, { content: `RESULT ${last.content}` }, 'stop');
      const match = String(last.content).match(/^CALL (\S+) (\{.*\})$/s);
      if (!match) return stream(res, { content: 'hello' }, 'stop');
      return stream(res, { content: null, tool_calls: [{ index: 0, id: `call_${offered.length}`, type: 'function', function: { name: match[1], arguments: match[2] } }] }, 'tool_calls');
    });
  });
  await new Promise((resolve) => fakeModel.listen(AI_PORT, '127.0.0.1', resolve));

  dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'qodo-agent-permissions-'));
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDirectory,
      DATABASE_URL: '',
      CHAT_DATABASE_URL: '',
      AGENT_DATABASE_URL: '',
      PORT: String(PORT),
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminPass123!',
      SESSION_SECRET: 'agent-permissions-session-secret-123456',
      SSO_SECRET: 'agent-permissions-sso-secret-1234567890',
      AGENT_PROVIDER: 'openai',
      AGENT_API_KEY: 'test-key',
      AGENT_MODEL: 'scripted-model',
      AGENT_BASE_URL: `http://127.0.0.1:${AI_PORT}/v1`,
      AGENT_CHECKINS: 'off',
      OPENAI_API_KEY: '',
      GOOGLE_CLIENT_ID: '',
      NOD_MCP_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  server.stderr.on('data', (chunk) => (errors += chunk));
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
  if (dataDirectory?.startsWith(os.tmpdir())) await fs.rm(dataDirectory, { recursive: true, force: true });
});

/* ── helpers ────────────────────────────────────────────────────── */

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

async function signIn(email, password) {
  const login = await api('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(login.status, 200, `${email}: ${login.text}`);
  return login.cookie;
}

/** Ask the agent to run one tool as this person; returns the tool's own output. */
async function agentCalls(cookie, tool, args = {}) {
  const response = await api('/agent/chat', { method: 'POST', cookie, body: { message: `CALL ${tool} ${JSON.stringify(args)}`, lang: 'en' } });
  assert.equal(response.status, 200, response.text);
  const events = response.text
    .split('\n\n')
    .map((frame) => frame.split('\n').find((line) => line.startsWith('data: ')))
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(6)));
  const text = events.filter((event) => event.type === 'text').map((event) => event.delta).join('');
  assert.ok(text.startsWith('RESULT '), `no tool result: ${text || JSON.stringify(events)}`);
  const raw = text.slice('RESULT '.length);
  try {
    return { raw, value: JSON.parse(raw), threadId: events.find((event) => event.type === 'thread')?.threadId };
  } catch {
    return { raw, value: null, threadId: events.find((event) => event.type === 'thread')?.threadId };
  }
}

const people = {};
const PASSWORD = 'Person-Pass-2026!';

async function setUp() {
  people.admin = { cookie: await signIn('admin@test.local', 'AdminPass123!') };
  const make = async (key, fields) => {
    const created = await api('/users', { method: 'POST', cookie: people.admin.cookie, body: { password: PASSWORD, ...fields } });
    assert.ok([200, 201].includes(created.status), `${key}: ${created.text}`);
    people[key] = { id: created.data.user.id, email: fields.email, cookie: await signIn(fields.email, PASSWORD) };
  };
  await make('salesMember', { name: 'Sales Member', email: 'sales.member@test.local', role: 'member', department: 'sales' });
  await make('marketingMember', { name: 'Marketing Member', email: 'marketing.member@test.local', role: 'member', department: 'marketing' });
  await make('salesManager', { name: 'Sales Manager', email: 'sales.manager@test.local', role: 'manager', department: 'sales' });
  await make('hrOnly', { name: 'HR Only', email: 'hr.only@test.local', role: 'member', department: 'hr', appIds: ['hr'] });

  // One task in each department, each assigned to its own member.
  for (const [title, department, assignee] of [
    ['TASK-SALES-ONLY', 'sales', people.salesMember.id],
    ['TASK-MARKETING-ONLY', 'marketing', people.marketingMember.id],
  ]) {
    const created = await api('/tasks', { method: 'POST', cookie: people.admin.cookie, body: { title, department, assigneeIds: [assignee] } });
    assert.ok([200, 201].includes(created.status), created.text);
  }
}

const titlesIn = (text) => ['TASK-SALES-ONLY', 'TASK-MARKETING-ONLY'].filter((title) => text.includes(title));

/* ── the tests ──────────────────────────────────────────────────── */

test('reading any screen through the agent answers exactly as that screen answers the person', async () => {
  const endpoints = ['/api/hr/people', '/api/users', '/api/tasks', '/api/management/items', '/api/kpi/overview', '/api/projects'];
  for (const who of ['salesMember', 'salesManager', 'admin']) {
    for (const endpoint of endpoints) {
      const direct = await api(endpoint.replace(/^\/api/, ''), { cookie: people[who].cookie });
      const viaAgent = await agentCalls(people[who].cookie, 'qodo_get', { endpoint });
      // Large answers reach the model cut at 24k characters, so read the status from the text.
      const status = Number(viaAgent.raw.match(/"httpStatus":(\d+)/)?.[1]);
      assert.equal(status, direct.status, `${who} ${endpoint}: agent ${status}, screen ${direct.status}`);
      if (direct.status === 200) assert.deepEqual(titlesIn(viaAgent.raw), titlesIn(direct.text), `${who} ${endpoint}: different tasks`);
    }
  }
});

test('a member sees only the tasks their own board shows them', async () => {
  for (const who of ['salesMember', 'marketingMember', 'salesManager', 'admin']) {
    const board = await api('/tasks', { cookie: people[who].cookie });
    const viaAgent = await agentCalls(people[who].cookie, 'search_tasks', { query: 'TASK' });
    assert.deepEqual(titlesIn(viaAgent.raw), titlesIn(board.text), `${who}: agent and board differ`);
  }
  // And the board itself keeps the other department's task away from a member.
  const salesBoard = await api('/tasks', { cookie: people.salesMember.cookie });
  assert.ok(!salesBoard.text.includes('TASK-MARKETING-ONLY'), 'a sales member must not see a marketing task');
});

test('HR data: a member gets only their own record, the admin the organisation', async () => {
  const member = await agentCalls(people.salesMember.cookie, 'qodo_get', { endpoint: '/api/hr/people' });
  assert.equal(member.value.data.scope, 'self');
  assert.equal(member.value.data.selfOnly, true);
  assert.deepEqual(member.value.data.employees, []);
  const admin = await agentCalls(people.admin.cookie, 'qodo_get', { endpoint: '/api/hr/people', path: 'scope' });
  assert.notEqual(admin.raw.match(/"scope"[^,}]*/)?.[0], undefined);
  assert.ok(!/"selfOnly":true/.test(admin.raw), 'the admin is not limited to themselves');
});

test('the team day: members refused, a manager gets their department, the admin everyone', async () => {
  for (const who of ['salesMember', 'salesManager', 'marketingMember']) {
    await agentCalls(people[who].cookie, 'checkin_record_plan', { items: [{ title: `plan of ${who}` }] });
  }
  const member = await agentCalls(people.salesMember.cookie, 'team_checkins', {});
  assert.match(member.raw, /managers only/);
  const manager = await agentCalls(people.salesManager.cookie, 'team_checkins', {});
  assert.deepEqual(manager.value.people.map((row) => row.name).sort(), ['Sales Manager', 'Sales Member']);
  const admin = await agentCalls(people.admin.cookie, 'team_checkins', {});
  assert.deepEqual(admin.value.people.map((row) => row.name).sort(), ['Marketing Member', 'Sales Manager', 'Sales Member']);
});

test('a check-in is the person’s own: nobody reads or writes someone else’s through their tools', async () => {
  const own = await agentCalls(people.marketingMember.cookie, 'checkin_get', {});
  const titles = own.value.days.flatMap((day) => day.plan.map((item) => item.title));
  assert.deepEqual(titles, ['plan of marketingMember']);
  // The tools take no person at all: an argument naming someone else is ignored.
  await agentCalls(people.marketingMember.cookie, 'checkin_record_update', { updates: [{ title: 'plan of salesMember', status: 'done' }], userId: people.salesMember.id });
  const sales = await agentCalls(people.salesMember.cookie, 'checkin_get', {});
  assert.equal(sales.value.days[0].plan.find((item) => item.title === 'plan of salesMember').status, 'planned');
});

test('find_people finds names across scripts, and only among people this person may see', async () => {
  const admin = await agentCalls(people.admin.cookie, 'find_people', { name: 'sales member' });
  assert.deepEqual(admin.value.matches.map((m) => m.name), ['Sales Member']);
  assert.ok(admin.value.matches[0].email, 'the admin sees e-mails');
  const ambiguous = await agentCalls(people.admin.cookie, 'find_people', { name: 'sales' });
  assert.equal(ambiguous.value.ambiguous, true, 'two people called Sales …: ask');
  const member = await agentCalls(people.salesMember.cookie, 'find_people', { name: 'marketing member' });
  const visible = (await api('/users/directory', { cookie: people.salesMember.cookie }));
  if (visible.status === 200 && !visible.text.includes('Marketing Member')) assert.deepEqual(member.value.matches, []);
  assert.ok(member.value.matches.every((m) => !m.email), 'a member never sees e-mails');
  const self = await agentCalls(people.salesMember.cookie, 'find_people', { name: 'Sales Member' });
  assert.equal(self.value.matches[0]?.isYou, true, 'people can always find themselves');
});

test('MCP keys: only an admin links one to an account, the suggestion is never applied, and a person sees only their own key', async () => {
  const sales = people.salesMember;
  // A key named like the person, not linked: suggested, never applied.
  const created = await api('/mcp-keys', { method: 'POST', cookie: people.admin.cookie, body: { name: 'Sales Member', scopes: { insights: ['crm'] } } });
  assert.equal(created.status, 201, created.text);
  const listed = await api('/mcp-keys', { cookie: people.admin.cookie });
  const row = listed.data.keys.find((key) => key.id === created.data.key.id);
  assert.equal(row.userId, null);
  assert.equal(row.suggestedUserId, sales.id, 'suggested by name');
  assert.ok(listed.data.users.some((user) => user.id === sales.id));
  // Non-admins cannot read, create or link keys.
  for (const who of ['salesMember', 'salesManager']) {
    assert.equal((await api('/mcp-keys', { cookie: people[who].cookie })).status, 403);
    assert.equal((await api(`/mcp-keys/${row.id}`, { method: 'PATCH', cookie: people[who].cookie, body: { userId: people[who].id } })).status, 403);
  }
  // Linking to someone who does not exist is refused; to a real account it works and is unlinked the same way.
  assert.equal((await api(`/mcp-keys/${row.id}`, { method: 'PATCH', cookie: people.admin.cookie, body: { userId: 'nobody' } })).status, 400);
  const linked = await api(`/mcp-keys/${row.id}`, { method: 'PATCH', cookie: people.admin.cookie, body: { userId: sales.id } });
  assert.equal(linked.data.key.userId, sales.id);
  assert.equal((await api(`/mcp-keys/${row.id}`, { method: 'PATCH', cookie: people.admin.cookie, body: { userId: null } })).data.key.userId, null);
});

test('the manager screen: members refused, a manager sees their department, the admin everyone', async () => {
  const member = await api('/checkins/team', { cookie: people.salesMember.cookie });
  assert.equal(member.status, 403);
  const hrOnly = await api('/checkins/team', { cookie: people.hrOnly.cookie });
  assert.equal(hrOnly.status, 403);
  assert.equal((await api('/checkins/team')).status, 401);

  const manager = await api('/checkins/team', { cookie: people.salesManager.cookie });
  assert.equal(manager.status, 200, manager.text);
  assert.equal(manager.data.reach, 'department');
  assert.equal(manager.data.department, 'sales');
  assert.deepEqual(manager.data.people.map((row) => row.name).sort(), ['Sales Manager', 'Sales Member']);
  assert.deepEqual(manager.data.departments, [], 'a manager cannot pick another department');
  const sneaky = await api('/checkins/team?department=marketing', { cookie: people.salesManager.cookie });
  assert.equal(sneaky.data.department, 'sales', 'asking for another department changes nothing');
  assert.ok(!sneaky.text.includes('Marketing Member'));

  const admin = await api('/checkins/team', { cookie: people.admin.cookie });
  assert.equal(admin.data.reach, 'everyone');
  assert.deepEqual(admin.data.people.map((row) => row.name).sort(), ['Marketing Member', 'Sales Manager', 'Sales Member']);
  const plan = admin.data.people.find((row) => row.name === 'Sales Member').items;
  assert.equal(plan[0].title, 'plan of salesMember');
  // The admin has no check-in and no HR file: listed, with the reason.
  assert.deepEqual(admin.data.missing.map((row) => [row.reason]), admin.data.missing.map(() => ['not_linked']));
  assert.ok(admin.data.missing.some((row) => row.name !== 'HR Only'), 'HR-only accounts are not part of the team view');
  assert.ok(!admin.data.missing.some((row) => row.name === 'HR Only'));
  const marketing = await api('/checkins/team?department=marketing', { cookie: people.admin.cookie });
  assert.deepEqual(marketing.data.people.map((row) => row.name), ['Marketing Member']);
});

test('admins only: the shared-token gateway tools and every chat', async () => {
  await agentCalls(people.salesMember.cookie, 'checkin_get', {});
  const memberTools = offered.at(-2);
  assert.ok(!memberTools.some((name) => /^(insights|pulse|bibo)_/.test(name) && !['insights_metrics', 'insights_campaigns', 'insights_creatives'].includes(name)), 'no gateway tools for a member');
  const chats = await agentCalls(people.salesMember.cookie, 'chat_list_conversations', { scope: 'all' });
  assert.match(chats.raw, /admins only|not available|chat/i);
  assert.ok(!/"scope":"all"/.test(chats.raw), 'a member never gets the all-chats listing');
});

test('a person cannot continue someone else’s conversation with the agent', async () => {
  const mine = await agentCalls(people.salesMember.cookie, 'checkin_get', {});
  const theirs = await api('/agent/chat', { method: 'POST', cookie: people.marketingMember.cookie, body: { message: 'hi', threadId: mine.threadId } });
  assert.equal(theirs.status, 404);
  const resume = await api('/agent/resume', { method: 'POST', cookie: people.marketingMember.cookie, body: { threadId: mine.threadId, approved: true } });
  assert.equal(resume.status, 404);
});

test('the standalone chat bridge: signed per person, bound to the text, and answered with that person’s permissions', async () => {
  const { signBridgeRequest, AGENT_BRIDGE_AUDIENCE } = await import('./chat/bridge.js');
  const secret = 'agent-permissions-sso-secret-1234567890';
  const turn = async (request) => {
    const response = await fetch(`${ORIGIN}/api/agent-bridge/turn`, { method: 'POST', headers: request.headers, body: request.body });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const signed = (email, text, options = {}) => signBridgeRequest(options.secret ?? secret, { audience: options.audience ?? AGENT_BRIDGE_AUDIENCE, email, payload: { text } });

  // As the sales member: the agent reads the task board as them.
  const asSales = await turn(await signed('sales.member@test.local', 'CALL search_tasks {"query":"TASK"}'));
  assert.equal(asSales.status, 200, JSON.stringify(asSales.data));
  assert.deepEqual(titlesIn(asSales.data.text), titlesIn((await api('/tasks', { cookie: people.salesMember.cookie })).text));
  assert.ok(!asSales.data.text.includes('TASK-MARKETING-ONLY'));

  // Refused: no token, another secret, a sign-in token's audience, other text than signed, unknown and HR-only people.
  assert.equal((await fetch(`${ORIGIN}/api/agent-bridge/turn`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"hi"}' })).status, 401);
  assert.equal((await turn(await signed('sales.member@test.local', 'hi', { secret: 'some-other-secret-0123456789' }))).status, 401);
  assert.equal((await turn(await signed('sales.member@test.local', 'hi', { audience: 'chat' }))).status, 401);
  const tampered = await signed('sales.member@test.local', 'hi');
  assert.equal((await turn({ ...tampered, body: JSON.stringify({ text: 'CALL search_tasks {}' }) })).status, 401);
  assert.equal((await turn(await signed('nobody@test.local', 'hi'))).status, 404);
  assert.equal((await turn(await signed('hr.only@test.local', 'hi'))).status, 403);
});

test('an HR-only account and a disabled account get no agent at all', async () => {
  const hrOnly = await api('/agent/chat', { method: 'POST', cookie: people.hrOnly.cookie, body: { message: 'CALL search_tasks {}' } });
  assert.equal(hrOnly.status, 403);
  const status = await api('/agent/status', { cookie: people.hrOnly.cookie });
  assert.ok(status.status !== 200 || status.data.available === false, `HR-only status: ${status.text}`);

  const disabled = await api(`/users/${people.marketingMember.id}`, { method: 'PATCH', cookie: people.admin.cookie, body: { status: 'disabled' } });
  assert.ok([200, 204].includes(disabled.status), disabled.text);
  const afterDisable = await api('/agent/chat', { method: 'POST', cookie: people.marketingMember.cookie, body: { message: 'CALL search_tasks {}' } });
  assert.equal(afterDisable.status, 401, 'the session of a disabled account is over, agent included');
});

test('signed out: nothing', async () => {
  assert.equal((await api('/agent/status')).status, 401);
  assert.equal((await api('/agent/chat', { method: 'POST', body: { message: 'CALL search_tasks {}' } })).status, 401);
});
