/**
 * The Qodo Chat app's own tabs and the cheap paths beside the agent:
 *
 * - leave requests are validated against the person's own Odoo picture and
 *   turned into exactly the hr.leave values this Odoo accepts;
 * - the app bridge answers only a request signed for it, for the person it names;
 * - task reminders are a template, sent once per chosen time, only with open work;
 * - "مهامي" / "رصيد اجازاتي" / "بصمتي" are answered with no model at all, and
 *   anything richer still reaches the agent;
 * - the lite path takes simple personal requests and never figures;
 * - old tool results are shortened in the history the model is sent again.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-apptabs-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

const store = await import('./store.js');
const { leaveValues, balancesOf, MAX_REQUEST_DAYS } = await import('./hr/selfService.js');
const { cleanTimes, dueTimes, reminderMessage, createReminderEngine, setReminderPrefs, getReminderPrefs } = await import('./agent/taskReminders.js');
const { quickIntent } = await import('./agent/quickReplies.js');
const { wantsLite } = await import('./agent/chatAgent.js');
const { trimHistory } = await import('./agent/graph.js');
const { createAppBridgeRouter } = await import('./routes/appBridge.js');
const { APP_BRIDGE_AUDIENCE, AGENT_BRIDGE_AUDIENCE, signBridgeRequest } = await import('./chat/bridge.js');
const { createAppLink } = await import('./chat/appLink.js');
const { usageOf, usageSummary, recordModelCall } = await import('./agent/usage.js');
const { AIMessage, HumanMessage, ToolMessage } = await import('@langchain/core/messages');

after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

/* ── leave requests ──────────────────────────────────────────────── */

const picture = {
  types: [
    { id: 1, name: 'Paid Time Off', unit: 'half_day' },
    { id: 6, name: 'Sick Time Off', unit: 'day' },
    { id: 2, name: 'إذن', unit: 'hour' },
  ],
  requests: [{ id: 9, type: 'Paid Time Off', from: '2026-12-20', to: '2026-12-22', state: 'approved', hours: false, half: false }],
};
const allFields = {
  employee_id: {}, holiday_status_id: {}, request_date_from: {}, request_date_to: {}, name: {},
  request_unit_half: {}, request_date_from_period: {}, request_unit_hours: {},
  request_hour_from: { type: 'selection', selection: [['9', '9:00'], ['9.5', '9:30'], ['11', '11:00']] },
  request_hour_to: { type: 'selection', selection: [['9', '9:00'], ['11', '11:00']] },
};
const today = '2026-12-08';

test('a full-day request becomes the hr.leave values for the person’s own employee', () => {
  const { values } = leaveValues({ typeId: 1, from: '2026-12-14', to: '2026-12-15', note: '  سفر  ' }, { picture, odooId: 77, fields: allFields, today });
  assert.deepEqual(values, { employee_id: 77, holiday_status_id: 1, request_date_from: '2026-12-14', request_date_to: '2026-12-15', name: 'سفر' });
});

test('half days and hours use the fields this Odoo has, in the shape it wants', () => {
  const half = leaveValues({ typeId: 1, from: '2026-12-14', to: '2026-12-30', part: 'pm' }, { picture, odooId: 77, fields: allFields, today }).values;
  assert.equal(half.request_date_to, '2026-12-14', 'half a day is one day');
  assert.deepEqual([half.request_unit_half, half.request_date_from_period], [true, 'pm']);
  const hours = leaveValues({ typeId: 2, from: '2026-12-14', part: 'hours', hourFrom: 9, hourTo: 11 }, { picture, odooId: 77, fields: allFields, today }).values;
  assert.deepEqual([hours.request_unit_hours, hours.request_hour_from, hours.request_hour_to], [true, '9', '11'], 'selection keys, not numbers');
  const floats = { ...allFields, request_hour_from: { type: 'float' }, request_hour_to: { type: 'float' } };
  assert.equal(leaveValues({ typeId: 2, from: '2026-12-14', part: 'hours', hourFrom: 9.5, hourTo: 11 }, { picture, odooId: 77, fields: floats, today }).values.request_hour_from, 9.5);
  const old = { ...allFields };
  delete old.request_unit_half;
  assert.throws(() => leaveValues({ typeId: 1, from: '2026-12-14', part: 'am' }, { picture, odooId: 77, fields: old, today }), /leave_half_day_unsupported/);
  // Odoo 17 counts some types in whole days only: no half day, no hours there.
  assert.throws(() => leaveValues({ typeId: 6, from: '2026-12-14', part: 'pm' }, { picture, odooId: 77, fields: allFields, today }), /leave_half_day_unsupported/);
  assert.throws(() => leaveValues({ typeId: 1, from: '2026-12-14', part: 'hours', hourFrom: 9, hourTo: 11 }, { picture, odooId: 77, fields: allFields, today }), /leave_hours_unsupported/);
});

test('requests outside the person’s types, overlapping, reversed, too long or too far are refused before Odoo', () => {
  const check = (input) => () => leaveValues(input, { picture, odooId: 77, fields: allFields, today });
  assert.throws(check({ typeId: 5, from: '2026-12-14' }), /leave_type_not_allowed/);
  assert.throws(check({ typeId: 1, from: '2026-12-21', to: '2026-12-23' }), /leave_overlaps/);
  assert.throws(check({ typeId: 1, from: '2026-12-15', to: '2026-12-14' }), /invalid_range/);
  assert.throws(check({ typeId: 1, from: '2026-12-14', to: '2027-03-30' }), /leave_too_long/);
  assert.equal(MAX_REQUEST_DAYS, 60);
  assert.throws(check({ typeId: 1, from: '2028-01-01' }), /leave_out_of_window/);
  assert.throws(check({ typeId: 2, from: '2026-12-14', part: 'hours', hourFrom: 11, hourTo: 9 }), /invalid_hours/);
});

test('balances add the person’s approved allocations by type, with pending requests beside them', () => {
  const type = { id: 1, name: 'Paid Time Off' };
  const timeOff = {
    allocations: [
      { odooEmployeeId: 77, state: 'validate', type, days: 21, taken: 5 },
      { odooEmployeeId: 77, state: 'confirm', type, days: 10, taken: 0 },
      { odooEmployeeId: 12, state: 'validate', type, days: 30, taken: 0 },
    ],
    leaves: [{ odooEmployeeId: 77, state: 'confirm', type, days: 2 }],
  };
  assert.deepEqual(balancesOf(timeOff, 77), [{ typeId: 1, type: 'Paid Time Off', allocated: 21, taken: 5, remaining: 16, pending: 2 }]);
});

/* ── the app bridge ──────────────────────────────────────────────── */

const SECRET = 'shared-sso-secret-0123456789abcdef';

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('the workspace answers the app only for a request signed for the app bridge, as the person it names', async () => {
  await store.create('users', { id: 'u-sara', name: 'Sara Adel', email: 'sara@engosoft.test', role: 'member', department: 'it', status: 'active' });
  const app = express();
  app.use('/api/app-bridge', createAppBridgeRouter({ secret: () => SECRET, log: { warn() {} } }));
  const server = await listen(app);
  const url = `http://127.0.0.1:${server.address().port}/api/app-bridge`;
  const post = async (audience, email, payload) => {
    const { body, headers } = await signBridgeRequest(SECRET, { audience, email, payload });
    const response = await fetch(url, { method: 'POST', headers, body });
    return { status: response.status, body: await response.json() };
  };
  try {
    const saved = await post(APP_BRIDGE_AUDIENCE, 'sara@engosoft.test', { op: 'reminders.set', times: ['15:00', '9:30', '23:00', '15:00'], weekend: false });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { times: ['09:30', '15:00'], weekend: false }, 'cleaned: padded, sorted, unique, working hours only');
    assert.deepEqual((await post(APP_BRIDGE_AUDIENCE, 'sara@engosoft.test', { op: 'reminders' })).body.times, ['09:30', '15:00']);
    assert.equal((await post(AGENT_BRIDGE_AUDIENCE, 'sara@engosoft.test', { op: 'reminders' })).status, 401, 'an agent-bridge token is not an app token');
    assert.equal((await post(APP_BRIDGE_AUDIENCE, 'nobody@engosoft.test', { op: 'reminders' })).status, 404);
    assert.equal((await post(APP_BRIDGE_AUDIENCE, 'sara@engosoft.test', { op: 'users.delete' })).status, 400);
    const unsigned = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"op":"reminders"}' });
    assert.equal(unsigned.status, 401);
    const tasks = await post(APP_BRIDGE_AUDIENCE, 'sara@engosoft.test', { op: 'tasks' });
    assert.equal(tasks.status, 200);
    assert.deepEqual(tasks.body.open, []);
  } finally {
    server.close();
  }
});

test('the chat app signs each tab call for the signed-in person and relays the answer', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return new Response(JSON.stringify({ times: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const chat = { adapter: { authenticate: async (req) => (req.headers.cookie === 'ok' ? { id: 'a1', email: 'sara@engosoft.test' } : null) } };
  const { router } = createAppLink({ chat, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, fetchImpl, log: { warn() {} } });
  const app = express();
  app.use('/api/chat/app', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/chat/app`;
  try {
    assert.equal((await fetch(`${base}/reminders`, { method: 'POST' })).status, 401);
    const ok = await fetch(`${base}/reminders`, { method: 'POST', headers: { cookie: 'ok', 'Content-Type': 'application/json' }, body: '{"op":"tasks"}' });
    assert.equal(ok.status, 200);
    assert.equal(seen[0].url, 'https://qodo.example/api/app-bridge');
    assert.equal(seen[0].body.op, 'reminders', 'the path decides the operation, not the body');
    assert.equal((await fetch(`${base}/payroll`, { method: 'POST', headers: { cookie: 'ok' } })).status, 404);
    assert.deepEqual(await (await fetch(base, { headers: { cookie: 'ok' } })).json(), { enabled: true, operations: ['leave', 'leave.request', 'attendance', 'tasks', 'task.action', 'reminders', 'reminders.set', 'notifications', 'notifications.set'] });
  } finally {
    server.close();
  }
});

test('a task raised in the app lands in Task Management, as the person, for the assignee found by e-mail', async () => {
  await store.create('users', { id: 'u-omar', name: 'Omar Said', email: 'omar@engosoft.test', role: 'member', department: 'sales', status: 'active' });
  // Task Management stands in on the port selfOrigin() calls.
  const raised = [];
  let answer = { status: 201, body: { task: { id: 'task-1', reference: 'SAL-1' } } };
  const tasksApi = express();
  tasksApi.use(express.json());
  tasksApi.post('/api/tasks', (req, res) => {
    raised.push({ as: req.get('x-engosoft-internal-user'), body: req.body });
    res.status(answer.status).json(answer.body);
  });
  const tasksServer = await listen(tasksApi);
  const previousPort = process.env.PORT;
  process.env.PORT = String(tasksServer.address().port);
  const app = express();
  app.use('/api/app-bridge', createAppBridgeRouter({ secret: () => SECRET, log: { warn() {} } }));
  const server = await listen(app);
  const url = `http://127.0.0.1:${server.address().port}/api/app-bridge`;
  const post = async (payload) => {
    const { body, headers } = await signBridgeRequest(SECRET, { audience: APP_BRIDGE_AUDIENCE, email: 'sara@engosoft.test', payload });
    const response = await fetch(url, { method: 'POST', headers, body });
    return { status: response.status, body: await response.json() };
  };
  try {
    const made = await post({ op: 'task.create', title: 'تقرير المبيعات', details: 'قبل الخميس', dueDate: '2026-12-17', priority: 'high', assigneeEmail: 'OMAR@engosoft.test' });
    assert.equal(made.status, 200);
    assert.deepEqual(made.body, { externalId: 'task-1', externalRef: 'SAL-1', externalUrl: '/tasks?task=task-1', notifiesAssignee: true });
    assert.equal(raised[0].as, 'u-sara', 'raised as Sara — the board applies her rules');
    assert.deepEqual(raised[0].body, { title: 'تقرير المبيعات', description: 'قبل الخميس', dueDate: '2026-12-17', priority: 'high', assigneeIds: ['u-omar'], department: 'sales' });

    assert.deepEqual(await post({ op: 'task.create', title: 'x', assigneeEmail: 'nobody@engosoft.test' }), { status: 404, body: { error: 'assignee_not_linked' } });

    answer = { status: 403, body: { error: 'forbidden_team' } };
    const refused = await post({ op: 'task.create', title: 'x', assigneeEmail: 'omar@engosoft.test' });
    assert.deepEqual([refused.status, refused.body.error], [403, 'task_other_department'], 'Task Management’s own refusal, in the chat’s words');
  } finally {
    server.close();
    tasksServer.close();
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
  }
});

/* ── task reminders ──────────────────────────────────────────────── */

test('reminder times: up to four, between 07:00 and 22:00, and a late tick still catches its time once', () => {
  assert.deepEqual(cleanTimes(['7:00', '06:30', '22:00', '22:30', '10:00', '12:00', '14:00', '16:00']), ['07:00', '10:00', '12:00', '14:00']);
  assert.deepEqual(dueTimes(['10:00', '15:00'], 10 * 60 + 4), ['10:00']);
  assert.deepEqual(dueTimes(['10:00'], 10 * 60 + 25), [], 'too late: skipped, not sent at a random hour');
});

test('a reminder is a template — no model — sent once per time, and only when something is open', async () => {
  const user = { id: 'u-omar', name: 'Omar Hassan', email: 'omar@engosoft.test', role: 'member', status: 'active' };
  await store.create('users', user);
  await setReminderPrefs(user, { times: ['10:00'] });
  assert.deepEqual(await getReminderPrefs(user.id), { times: ['10:00'], weekend: false });
  const sent = [];
  let open = [{ title: 'تقرير الأسبوع', due: '2026-12-07', overdue: true }, { title: 'مراجعة العقد', due: '2026-12-08', overdue: false }];
  const clock = { day: '2026-12-08', minutes: 10 * 60 + 1, time: '10:01', weekday: 'Tuesday' };
  const engine = createReminderEngine({ deps: { clock: () => clock, tasksFor: async () => open, deliver: async (person, body) => sent.push({ to: person.id, body }) }, log: { warn() {} } });
  await engine.tick();
  await engine.tick();
  assert.equal(sent.length, 1, 'once per time, however many ticks');
  assert.match(sent[0].body, /تذكير بمهامك يا Omar — عندك 1 متأخرة/);
  assert.match(sent[0].body, /• تقرير الأسبوع — متأخرة \(كانت 2026-12-07\)/);
  assert.match(sent[0].body, /• مراجعة العقد — النهارده/);
  await setReminderPrefs(user, { times: ['10:00', '15:00'] });
  open = [];
  Object.assign(clock, { minutes: 15 * 60, time: '15:00' });
  await engine.tick();
  assert.equal(sent.length, 1, 'nothing open, nothing sent');
  Object.assign(clock, { day: '2026-12-11', minutes: 10 * 60, weekday: 'Friday' });
  open = [{ title: 'x', due: null, overdue: false }];
  await engine.tick();
  assert.equal(sent.length, 1, 'Friday is off unless they asked for the weekend');
  assert.match(reminderMessage(user, [{ title: 'a', due: null, overdue: false }], '2026-12-08'), /• a — من غير ميعاد/);
});

/* ── the cheap paths ─────────────────────────────────────────────── */

test('only plain "my tasks / my leave / my attendance" questions skip the model', () => {
  for (const [text, intent] of [
    ['مهامي', 'tasks'], ['ايه مهامي النهارده؟', 'tasks'], ['التاسكات بتاعتي', 'tasks'], ['my tasks', 'tasks'],
    ['رصيد اجازاتي كام', 'leave'], ['فاضلي كام يوم اجازة', 'leave'], ['إجازاتي', 'leave'],
    ['بصمتي النهارده', 'attendance'], ['حضوري الشهر ده', 'attendance'], ['غيابي', 'attendance'],
  ]) assert.equal(quickIntent(text), intent, text);
  for (const text of [
    'التاسكات', // an owner's "the tasks" means the company's
    'مهامي المتأخرة في مشروع التدريب',
    'اعمل مهمة لمي تراجع العقد',
    'حضور فريق المبيعات النهارده',
    'رصيد اجازات مي',
    'ايه اخبار المبيعات',
  ]) assert.equal(quickIntent(text), null, text);
});

test('the lite path takes simple personal requests and never figures', () => {
  for (const text of ['اعمل مهمة لمي تراجع العقد بكرة', 'فكرني الساعة 3 بالاجتماع', 'ابعت لعمر إن الاجتماع اتأجل', 'خلصت تصميم الشاشة', 'create a task for Omar', 'خلّي سارة تجهّز عرض التطبيق يوم الخميس', 'فكرني أبعت تقرير الأخطاء لهاني بكرة'])
    assert.equal(wantsLite(text), true, text);
  for (const text of ['المبيعات الشهر ده عاملة إيه', 'اعمل مهمة لفريق السيلز عن الليدز', 'قارن الحملات', 'ابعتلي تقرير التارجت', 'إيه الأخبار'])
    assert.equal(wantsLite(text), false, text);
  // The answer to today's check-in («النهارده هشتغل على…») is lite work too — unless it asks for figures.
  assert.equal(wantsLite('النهارده هشتغل على شاشة الدفع وبعدها أراجع الـAPI'), false);
  assert.equal(wantsLite('النهارده هشتغل على شاشة الدفع وبعدها أراجع الـAPI', { checkinWaiting: true }), true);
  assert.equal(wantsLite('قبل ما أقولك خطتي: المبيعات عاملة إيه؟', { checkinWaiting: true }), false);
});

test('a message handed over with «خلّي مساعد يتصرف» goes to the light model, whatever it talks about', async () => {
  const { handoverRequest } = await import('./chat/watcher.js');
  const handed = handoverRequest({ where: 'فريق المبيعات', sender: 'سارة عادل', words: 'يا عمر محتاجين تقرير المبيعات والليدز قبل الخميس' }).join('\n');
  assert.equal(wantsLite(handed), true, 'its job is only task / reminder / summary');
  assert.equal(wantsLite('حللي مبيعات الشهر\nاتصرّف في الرسالة دي من غير ما تسألني:'), false, 'the words alone, typed by someone, do not get there');
});

test('earlier tool results are shortened in the history; the current turn’s stay whole', () => {
  const big = 'x'.repeat(5000);
  const messages = [
    new HumanMessage('أول سؤال'),
    new AIMessage({ content: '', tool_calls: [{ id: 'a', name: 'lookup', args: {}, type: 'tool_call' }] }),
    new ToolMessage({ tool_call_id: 'a', name: 'lookup', content: big }),
    new AIMessage('الإجابة'),
    new HumanMessage('تاني سؤال'),
    new AIMessage({ content: '', tool_calls: [{ id: 'b', name: 'lookup', args: {}, type: 'tool_call' }] }),
    new ToolMessage({ tool_call_id: 'b', name: 'lookup', content: big }),
  ];
  const out = trimHistory(messages, 40, { oldToolChars: 1500 });
  assert.equal(out.length, messages.length);
  assert.ok(out[2].content.length < 1700 && out[2].content.includes('shortened'));
  assert.equal(out[2].tool_call_id, 'a', 'still answers its call');
  assert.equal(out[6].content.length, 5000);
  assert.equal(trimHistory(messages, 40, { oldToolChars: 0 })[2].content.length, 5000);
});

test('token usage is read from either provider and summed per person and month', async () => {
  assert.deepEqual(usageOf({ usage_metadata: { input_tokens: 9000, output_tokens: 300, input_token_details: { cache_read: 8000 } } }), { input: 9000, output: 300, cached: 8000 });
  const user = { id: 'u-usage', role: 'member', department: 'sales' };
  await recordModelCall(user, 'm', { usage_metadata: { input_tokens: 10_000, output_tokens: 500, input_token_details: { cache_read: 6000 } } }, { log: {} });
  await recordModelCall(user, 'm', { usage_metadata: { input_tokens: 12_000, output_tokens: 700, input_token_details: { cache_read: 9000 } } }, { log: {} });
  const month = new Date().toISOString().slice(0, 7);
  const summary = await usageSummary(month, { env: { AGENT_PRICE_INPUT: '1', AGENT_PRICE_CACHED: '0.1', AGENT_PRICE_OUTPUT: '8' } });
  const person = summary.people.find((row) => row.userId === 'u-usage');
  assert.deepEqual([person.calls, person.input, person.cached, person.output], [2, 22_000, 15_000, 1200]);
  // (22 000 − 15 000) × $1 + 15 000 × $0.1 + 1 200 × $8, per million
  assert.equal(person.cost, Math.round(((7000 * 1 + 15_000 * 0.1 + 1200 * 8) / 1e6) * 10000) / 10000);
  assert.equal((await usageSummary(month, { env: {} })).total.cost, null, 'no prices, no made-up dollars');
});

test('«مهامي» in Qodo Assistant is answered from the board with no model call, and stays in the thread for the follow-up', async () => {
  const { createChatAgentHandler } = await import('./agent/chatAgent.js');
  const { buildAgentGraph } = await import('./agent/graph.js');
  const { MemorySaver } = await import('@langchain/langgraph');
  const { BaseChatModel } = await import('@langchain/core/language_models/chat_models');
  class Scripted extends BaseChatModel {
    constructor() {
      super({});
      this.calls = [];
    }
    _llmType() {
      return 'scripted';
    }
    bindTools() {
      return this;
    }
    async _generate(messages) {
      this.calls.push(messages);
      return { generations: [{ message: new AIMessage('أول مهمة هي تصميم الشاشة.'), text: '' }] };
    }
  }
  const mai = { id: 'u-mai', name: 'Mai Ahmed', email: 'mai@engosoft.test', role: 'member', department: 'it', status: 'active' };
  await store.create('users', mai);
  await store.create('tasks', { id: 'task-1', title: 'تصميم شاشة الدخول', assigneeIds: [mai.id], department: 'it', dueDate: '2020-01-01', createdBy: 'u-sara' });
  const model = new Scripted();
  const checkpointer = new MemorySaver();
  const handler = createChatAgentHandler({
    chat: { service: { people: async () => new Map(), sendMessage: async () => ({ id: 'x' }) }, realtime: { publish() {} } },
    log: { warn() {}, log() {} },
    graphFactory: async () => buildAgentGraph({ model, tools: [], writeNames: [], systemPrompt: 'test', checkpointer }),
  });
  const conversationId = '00000000-0000-4000-8000-000000000001';
  const first = await handler.turn(mai, 'مهامي', { conversationId });
  assert.equal(model.calls.length, 0, 'no model call');
  assert.match(first.text, /عندك \*\*1\*\* مهمة مفتوحة — منهم \*\*1\*\* متأخرة/);
  assert.match(first.text, /• تصميم شاشة الدخول — متأخرة/);
  assert.equal(first.blocks[0].type, 'stats');
  await handler.turn(mai, 'طب أبدأ بإيه؟', { conversationId });
  assert.equal(model.calls.length, 1, 'a real question reaches the model');
  const seen = model.calls[0].map((message) => message.content).join('\n');
  assert.match(seen, /مهامي/, 'the quick question is in its history');
  assert.match(seen, /تصميم شاشة الدخول/, 'and so is the quick answer');
});

test('Telegram turns run in فصحى; the app keeps its Egyptian Arabic', async () => {
  const { createChatAgentHandler, FUSHA } = await import('./agent/chatAgent.js');
  const { buildAgentGraph } = await import('./agent/graph.js');
  const { MemorySaver } = await import('@langchain/langgraph');
  const { BaseChatModel } = await import('@langchain/core/language_models/chat_models');
  class Echo extends BaseChatModel {
    _llmType() {
      return 'echo';
    }
    bindTools() {
      return this;
    }
    async _generate() {
      return { generations: [{ message: new AIMessage('حسنًا.'), text: '' }] };
    }
  }
  const asked = [];
  const checkpointer = new MemorySaver();
  const handler = createChatAgentHandler({
    chat: { service: { people: async () => new Map(), sendMessage: async () => ({ id: 'x' }) }, realtime: { publish() {} } },
    log: { warn() {}, log() {} },
    graphFactory: async (_user, _now, options) => {
      asked.push(options.dialect ?? null);
      return buildAgentGraph({ model: new Echo({}), tools: [], writeNames: [], systemPrompt: options.dialect === 'fusha' ? FUSHA : 'test', checkpointer });
    },
  });
  const nour = { id: 'u-nour', name: 'Nour', email: 'nour@engosoft.test', role: 'member', department: 'it', status: 'active' };
  await store.create('users', nour);
  await handler.turn(nour, 'اشرحلي خطة الأسبوع بالتفصيل', { conversationId: '00000000-0000-4000-8000-0000000000f1', dialect: 'fusha' });
  await handler.turn(nour, 'اشرحلي خطة الأسبوع بالتفصيل', { conversationId: '00000000-0000-4000-8000-0000000000f2' });
  assert.deepEqual([...new Set(asked)], ['fusha', null]);
  assert.match(FUSHA, /Modern Standard Arabic/);
  assert.match(FUSHA, /overrides any instruction above to write in Egyptian Arabic/);
});
