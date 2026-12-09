/**
 * The daily check-in, played through whole days in milliseconds.
 *
 * The attendance service, the message writer and the chat delivery are fakes;
 * the schedule, the store records, the check-in tools and the chat agent's
 * confirmation flow are the real code (with a scripted model). What must hold:
 * one morning message a few minutes after the first punch and never twice, an
 * evening message after the working day (or when they leave), plans and updates
 * recorded on the person's own day, unfinished work carried to the next
 * morning, preferences respected, and team views only for managers.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-checkins-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

const store = await import('./store.js');
const checkins = await import('./agent/checkins.js');
const { checkinTools, titleKey } = await import('./agent/checkinTools.js');
const { createChatAgentHandler, isApproval, isRefusal } = await import('./agent/chatAgent.js');
const { buildAgentGraph } = await import('./agent/graph.js');
const { bindTools } = await import('./agent/tools.js');
const { BaseChatModel } = await import('@langchain/core/language_models/chat_models');
const { AIMessage } = await import('@langchain/core/messages');
const { MemorySaver } = await import('@langchain/langgraph');

const { checkinConfig, createCheckinEngine, eveningDue, getDay, inScope, morningDue, wallClock, __test } = checkins;

/** 2026-12-07 is a Monday; Egypt is UTC+2 in December. */
const at = (day, time) => new Date(`${day}T${time}:00+02:00`);
let now = at('2026-12-07', '09:00');
__test.setNow(() => now);

const people = {
  sara: { id: 'u-sara', name: 'سارة أحمد', email: 'sara@engosoft.test', role: 'member', department: 'it', title: 'Flutter developer', status: 'active' },
  omar: { id: 'u-omar', name: 'عمر خالد', email: 'omar@engosoft.test', role: 'member', department: 'sales', status: 'active' },
  mona: { id: 'u-mona', name: 'منى سمير', email: 'mona@engosoft.test', role: 'manager', department: 'it', status: 'active' },
  admin: { id: 'u-admin', name: 'إياد صوفيان', email: 'eyad@engosoft.test', role: 'admin', department: 'general', status: 'active' },
};

before(async () => {
  for (const person of Object.values(people)) await store.create('users', person);
});
after(() => {
  __test.setNow(null);
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

function engineWith({ punches, config = {}, compose, extra = {} } = {}) {
  const sent = [];
  const composed = [];
  const engine = createCheckinEngine({
    config: { ...checkinConfig({ AGENT_CHECKINS: 'on' }), ...config },
    log: { log() {}, warn() {} },
    deps: {
      punches: async () => punches(),
      people: async () => new Map([['216', people.sara], ['301', people.omar]]),
      compose:
        compose ??
        (async (kind, context) => {
          composed.push({ kind, context });
          return `${kind} message for ${context.person.firstName}`;
        }),
      deliver: async (user, body, meta) => {
        sent.push({ userId: user.id, body, meta });
        return { conversationId: `conv-${user.id}`, messageId: `m${sent.length}` };
      },
      ...extra,
    },
  });
  return { engine, sent, composed };
}

const tool = (name) => checkinTools().find((definition) => definition.name === name);

/* ── the schedule, as plain functions ──────────────────────────── */

test('morning: a few minutes after the first punch, and not hours later', () => {
  const config = checkinConfig({ AGENT_CHECKINS: 'on' });
  const m = (clock) => checkins.toMinutes(clock);
  assert.equal(morningDue({ first: '09:14:05', now: m('09:16'), config }), false);
  assert.equal(morningDue({ first: '09:14:05', now: m('09:19'), config }), true);
  assert.equal(morningDue({ first: '09:14:05', now: m('11:30'), config }), false, 'two hours late is too late for good morning');
  assert.equal(morningDue({ first: '21:20:00', now: m('21:40'), config }), false, 'never late at night');
});

test('evening: after a working day, when they leave after a real day, or at their own time', () => {
  const config = checkinConfig({ AGENT_CHECKINS: 'on' });
  const m = (clock) => checkins.toMinutes(clock);
  const doc = { firstPunch: '09:14:05', morning: { time: '09:19' } };
  assert.equal(eveningDue({ doc, now: m('16:40'), config }), false);
  assert.equal(eveningDue({ doc, now: m('16:45'), config }), true, '7.5 hours after the first punch');
  const left = { inOffice: false, last: '15:30:00' };
  assert.equal(eveningDue({ doc, person: left, now: m('15:36'), config }), true, 'left after six hours');
  const lunch = { inOffice: false, last: '13:00:00' };
  assert.equal(eveningDue({ doc, person: lunch, now: m('13:10'), config }), false, 'stepping out for lunch is not leaving');
  assert.equal(eveningDue({ doc, prefs: { eveningAt: '15:00' }, now: m('15:00'), config }), true, 'their own time wins');
  assert.equal(eveningDue({ doc: { firstPunch: '14:00:00', morning: { time: '14:05' } }, prefs: { eveningAt: '15:00' }, now: m('15:00'), config }), false, 'never right after the morning message');
  assert.equal(eveningDue({ doc, now: m('22:00'), config }), false, 'never late at night');
});

test('scope: off by default, everyone, or a pilot of e-mails and departments', () => {
  assert.equal(checkinConfig({}).mode, 'off');
  assert.equal(inScope(people.sara, checkinConfig({ AGENT_CHECKINS: 'on' })), true);
  const pilot = checkinConfig({ AGENT_CHECKINS: 'Omar@Engosoft.test, it' });
  assert.equal(pilot.mode, 'pilot');
  assert.equal(inScope(people.sara, pilot), true, 'by department');
  assert.equal(inScope(people.omar, pilot), true, 'by e-mail, any case');
  assert.equal(inScope(people.admin, pilot), false);
});

test('wall clock is Cairo time', () => {
  assert.deepEqual(
    { day: wallClock(at('2026-12-07', '23:30')).day, time: wallClock(at('2026-12-07', '23:30')).time },
    { day: '2026-12-07', time: '23:30' }
  );
});

/* ── a whole day ───────────────────────────────────────────────── */

test('a day: one morning message, the plan recorded, one evening message, updates, closed', async () => {
  const punches = () => ({ day: '2026-12-07', people: [{ code: '0216', first: '09:14:05', last: null, inOffice: true }] });
  const { engine, sent, composed } = engineWith({ punches });

  now = at('2026-12-07', '09:16');
  assert.equal((await engine.tick()).morning, 0, 'too soon');
  now = at('2026-12-07', '09:19');
  assert.equal((await engine.tick()).morning, 1);
  assert.equal((await engine.tick()).morning, 0, 'never twice');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].meta, { checkin: 'morning', day: '2026-12-07' });
  assert.equal(composed[0].context.person.firstName, 'سارة');
  assert.equal(composed[0].context.firstTime, true);
  assert.match(composed[0].context.askFor, /milestone/, 'a developer is asked for today’s milestone');
  assert.equal((await getDay('u-sara', '2026-12-07')).state, 'awaiting_plan');

  // She answers; the agent records the plan.
  now = at('2026-12-07', '09:30');
  const planned = await tool('checkin_record_plan').run(
    {
      items: [
        { title: 'شاشة تسجيل الدخول في تطبيق الحجوزات', kind: 'ongoing', expected: 'progress', todayGoal: 'ربط الـ API' },
        { title: 'إصلاح bug الدفع', kind: 'task', expected: 'finish' },
      ],
    },
    { user: people.sara }
  );
  assert.equal(planned.today.state, 'planned');
  assert.equal(planned.today.plan.length, 2);
  // Saying the same item again does not duplicate it.
  await tool('checkin_record_plan').run({ items: [{ title: 'إصلاح Bug الدفع!' }, { title: 'شاشة تسجيل الدخول في تطبيق الحجوزات' }] }, { user: people.sara });
  const replanned = (await getDay('u-sara', '2026-12-07')).plan;
  assert.equal(replanned.length, 2);
  assert.equal(replanned[0].kind, 'ongoing', 'saying it again does not reset what kind of work it is');

  now = at('2026-12-07', '16:40');
  assert.equal((await engine.tick()).evening, 0);
  now = at('2026-12-07', '16:45');
  assert.equal((await engine.tick()).evening, 1);
  assert.equal((await engine.tick()).evening, 0, 'never twice');
  const evening = composed.find((entry) => entry.kind === 'evening');
  assert.deepEqual(evening.context.plan.map((item) => item.title), ['شاشة تسجيل الدخول في تطبيق الحجوزات', 'إصلاح bug الدفع']);
  assert.equal((await getDay('u-sara', '2026-12-07')).state, 'awaiting_update');

  const [screen, bug] = (await getDay('u-sara', '2026-12-07')).plan;
  const updated = await tool('checkin_record_update').run(
    {
      updates: [
        { itemId: screen.id, status: 'progress', progress: 60, nextStep: 'التحقق من الأخطاء' },
        { itemId: bug.id, status: 'done' },
        { title: 'اجتماع مع العميل', status: 'done' },
      ],
      close: true,
      summary: 'الدفع اتصلح والشاشة وصلت 60%',
    },
    { user: people.sara }
  );
  assert.equal(updated.today.state, 'closed');
  assert.equal(updated.today.plan.length, 3, 'unplanned work is recorded too');
  assert.equal(updated.today.plan[2].unplanned, true);
  assert.equal(updated.today.plan[0].progress, 60);
});

test('the next morning carries unfinished work, and continuing it keeps when it started', async () => {
  const punches = () => ({ day: '2026-12-08', people: [{ code: '216', first: '09:02:00', last: null, inOffice: true }] });
  const { engine, composed } = engineWith({ punches });
  now = at('2026-12-08', '09:08');
  assert.equal((await engine.tick()).morning, 1);
  const morning = composed[0].context;
  assert.equal(morning.firstTime, false, 'introduced only once');
  assert.deepEqual(morning.carriedOver.map((item) => [item.title, item.progress]), [['شاشة تسجيل الدخول في تطبيق الحجوزات', 60]]);

  const carriedId = morning.carriedOver[0].id;
  const out = await tool('checkin_record_plan').run({ items: [{ title: 'شاشة تسجيل الدخول', continues: carriedId }] }, { user: people.sara });
  assert.equal(out.today.plan[0].startedOn, '2026-12-07');
  assert.equal(out.today.plan[0].progress, 60);
  assert.equal(out.today.plan[0].kind, 'ongoing');
});

test('someone who turned check-ins off gets no morning message', async () => {
  now = at('2026-12-08', '10:00');
  await tool('checkin_set_preferences').run({ enabled: false }, { user: people.omar });
  const punches = () => ({ day: '2026-12-08', people: [{ code: '301', first: '09:50:00', last: null, inOffice: true }] });
  const { engine, sent } = engineWith({ punches });
  await engine.tick();
  assert.equal(sent.length, 0);
  await tool('checkin_set_preferences').run({ enabled: true, eveningAt: '17:15' }, { user: people.omar });
  await assert.rejects(() => tool('checkin_set_preferences').run({ eveningAt: '5pm' }, { user: people.omar }), /HH:MM/);
});

test('a failed delivery is retried, and the writer falling over still sends the plain message', async () => {
  const punches = () => ({ day: '2026-12-09', people: [{ code: '301', first: '09:00:00', last: null, inOffice: true }] });
  let fail = true;
  const delivered = [];
  const engine = createCheckinEngine({
    config: checkinConfig({ AGENT_CHECKINS: 'on' }),
    log: { log() {}, warn() {} },
    deps: {
      punches: async () => punches(),
      people: async () => new Map([['301', people.omar]]),
      compose: async () => {
        throw new Error('model down');
      },
      deliver: async (user, body) => {
        if (fail) throw new Error('chat down');
        delivered.push(body);
        return { conversationId: 'c', messageId: 'm' };
      },
    },
  });
  now = at('2026-12-09', '09:06');
  await engine.tick();
  assert.equal((await getDay('u-omar', '2026-12-09')).state, 'morning_failed');
  fail = false;
  now = at('2026-12-09', '09:07');
  assert.equal((await engine.tick()).morning, 1);
  assert.match(delivered[0], /أهلاً بيك يا عمر ☀️ أخبارك إيه؟\nبصمتك اتسجّلت 09:00\./);
});

/* ── managers ──────────────────────────────────────────────────── */

test('morning: the punch time and the open tasks; evening: the day’s summary from BiBo and the tasks, with the BiBo card', async () => {
  const day = '2026-12-14';
  await store.create('tasks', { id: 't-late', title: 'عرض سعر شركة النور', assigneeIds: ['u-omar'], assigneeId: 'u-omar', department: 'sales', stage: 'quotation', dueDate: '2026-12-10' });
  await store.create('tasks', { id: 't-done', title: 'متابعة عميل المعادي', assigneeIds: ['u-omar'], assigneeId: 'u-omar', department: 'sales', stage: 'won', completedAt: at(day, '13:00').toISOString() });
  const punches = () => ({ day, people: [{ code: '301', first: '09:05:10', last: null, inOffice: true }] });
  const bibo = { facts: { activeHours: 6.2, top: [{ title: 'مكالمات العملاء', minutes: 140 }] }, blocks: [{ type: 'work', items: [{ title: 'مكالمات العملاء', minutes: 140, kind: 'core' }] }] };
  const { engine, sent, composed } = engineWith({ punches, extra: { biboDay: async () => bibo } });
  now = at(day, '09:11');
  assert.equal((await engine.tick()).morning, 1);
  const morning = composed.find((entry) => entry.kind === 'morning' && entry.context.person.firstName === 'عمر');
  assert.equal(morning.context.punchTime, '09:05');
  assert.equal(morning.context.openTasks[0].title, 'عرض سعر شركة النور');
  assert.equal(morning.context.openTasks[0].overdue, true);
  now = at(day, '17:20'); // Omar chose 17:15 for his evening (above)
  assert.equal((await engine.tick()).evening, 1);
  const evening = composed.find((entry) => entry.kind === 'evening' && entry.context.person.firstName === 'عمر');
  assert.deepEqual(evening.context.doneToday.map((task) => task.title), ['متابعة عميل المعادي']);
  assert.deepEqual(evening.context.openTasks.map((task) => task.title), ['عرض سعر شركة النور']);
  assert.deepEqual(evening.context.bibo, bibo.facts);
  assert.deepEqual(sent.at(-1).meta, { checkin: 'evening', day, blocks: bibo.blocks });
  // Without a model the plain message still carries the summary.
  const plain = checkins.fallbackMessage('evening', evening.context);
  assert.match(plain, /خلّصت النهارده:\n• متابعة عميل المعادي/);
  assert.match(plain, /لسه مفتوح عليك:\n• عرض سعر شركة النور \(متأخرة\)/);
});

test('turning the morning message off keeps the day for the evening; turning the evening off sends nothing', async () => {
  const day = '2026-12-15';
  const punches = () => ({ day, people: [{ code: '301', first: '09:00:00', last: null, inOffice: true }] });
  const switches = { morning: false, evening: true };
  const { engine, sent } = engineWith({ punches, extra: { allows: async (_id, which) => switches[which], biboDay: async () => null } });
  now = at(day, '09:06');
  assert.equal((await engine.tick()).morning, 0);
  assert.equal(sent.length, 0);
  assert.equal((await getDay('u-omar', day)).state, 'awaiting_plan', 'the day is kept quietly');
  switches.evening = false;
  now = at(day, '17:20');
  assert.equal((await engine.tick()).evening, 0);
  switches.evening = true;
  assert.equal((await engine.tick()).evening, 1);
});

test('team check-ins: managers see their department, admins everyone, members nobody', async () => {
  now = at('2026-12-07', '18:00');
  const team = tool('team_checkins');
  await assert.rejects(() => team.run({ day: '2026-12-07' }, { user: people.omar }), /managers only/);
  const manager = await team.run({ day: '2026-12-07' }, { user: people.mona });
  assert.equal(manager.scope, 'department:it');
  assert.deepEqual(manager.people.map((row) => row.name), ['سارة أحمد']);
  assert.equal(manager.people[0].done, 2);
  const admin = await team.run({ day: '2026-12-09' }, { user: people.admin });
  assert.deepEqual(admin.people.map((row) => row.name), ['عمر خالد']);
});

test('titles match loosely across hamza, taa marbuta and case', () => {
  assert.equal(titleKey('إصلاح  Bug الدفع!'), titleKey('اصلاح bug الدفع'));
  assert.equal(titleKey('مراجعة الحملة'), titleKey('مراجعه الحمله'));
});

/* ── the chat's yes / no ───────────────────────────────────────── */

test('chat confirmation: only a plain yes runs an action', () => {
  for (const yes of ['موافق', 'تمام نفّذ', 'أيوه', 'yes', 'ok!', 'اه نفذها']) assert.equal(isApproval(yes), true, yes);
  for (const not of ['تمام بس غيّر التاريخ لبكرة', 'مش موافق', 'لا', 'اعمل task تانية', '']) assert.equal(isApproval(not), false, not);
  for (const no of ['لا', 'لأ بلاش', 'مش موافق', 'cancel']) assert.equal(isRefusal(no), true, no);
  assert.equal(isRefusal('موافق'), false);
});

class ScriptedModel extends BaseChatModel {
  constructor(script) {
    super({});
    this.script = script;
  }
  _llmType() {
    return 'scripted';
  }
  bindTools() {
    return this;
  }
  async _generate() {
    const next = this.script.shift() ?? new AIMessage('…');
    return { generations: [{ message: next, text: '' }] };
  }
}

test('in chat, a write tool still gated by writeNames is listed and runs only after «موافق» (create_task and chat_send_message themselves are no longer gated in chat — see chatAgent.js CHAT_RUNS_IMMEDIATELY; this exercises the generic graph mechanism other write tools still use)', async () => {
  const runs = [];
  const definitions = [
    { name: 'some_other_write_tool', write: true, description: 'create', inputSchema: { type: 'object', properties: { title: { type: 'string' }, assigneeEmail: { type: 'string' } } }, run: async (args) => (runs.push(args), { created: args.title }) },
  ];
  const model = new ScriptedModel([
    new AIMessage({ content: 'تمام، هعمل المهمة.', tool_calls: [{ id: 't1', name: 'some_other_write_tool', args: { title: 'تقرير الأسبوع', assigneeEmail: 'omar@engosoft.test' }, type: 'tool_call' }] }),
    new AIMessage('اتعملت المهمة لعمر.'),
  ]);
  const checkpointer = new MemorySaver();
  const replies = [];
  const chat = {
    service: {
      people: async () => new Map(),
      sendMessage: async (identity, conversationId, { body }, options) => (replies.push({ body, meta: options.meta }), { id: `r${replies.length}` }),
    },
    realtime: { publish() {} },
  };
  const handler = createChatAgentHandler({
    chat,
    log: { warn() {} },
    graphFactory: async (user) =>
      buildAgentGraph({ model, tools: bindTools(definitions, { user }), writeNames: ['some_other_write_tool'], systemPrompt: 'test', checkpointer }),
  });
  const say = async (body) => {
    await handler({ user: { id: people.admin.id }, conversation: { id: 'conv-a', kind: 'assistant' }, message: { senderId: people.admin.id, body } });
    // The handler queues the answer; wait for it.
    for (let i = 0; i < 50 && replies.length === said; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    said = replies.length;
  };
  let said = 0;

  await say('اعمل task لعمر يجهز تقرير الأسبوع');
  assert.equal(runs.length, 0, 'nothing runs before the yes');
  assert.match(replies[0].body, /هعمل الآتي/);
  assert.match(replies[0].body, /تقرير الأسبوع/);
  assert.match(replies[0].body, /موافق/);
  assert.equal(replies[0].meta.pendingAction, true);

  await say('موافق');
  assert.equal(runs.length, 1);
  assert.equal(replies[1].body, 'اتعملت المهمة لعمر.');
});

test('in chat, buildChatGraph lets create_task, chat_send_message and update_task_status run straight away — no «موافق» wait', async () => {
  const definitions = [
    { name: 'create_task', write: true, description: 'create', inputSchema: { type: 'object', properties: {} } },
    { name: 'chat_send_message', write: true, description: 'send', inputSchema: { type: 'object', properties: {} } },
    { name: 'update_task_status', write: true, description: 'status', inputSchema: { type: 'object', properties: {} } },
    { name: 'some_other_write_tool', write: true, description: 'other', inputSchema: { type: 'object', properties: {} } },
  ];
  const { CHAT_RUNS_IMMEDIATELY } = await import('./agent/chatAgent.js');
  const writeNames = definitions.filter((d) => d.write && !CHAT_RUNS_IMMEDIATELY.has(d.name)).map((d) => d.name);
  assert.deepEqual(writeNames, ['some_other_write_tool']);
});

test('in chat, each Qodo Assistant conversation keeps its own memory', async () => {
  const model = new ScriptedModel([new AIMessage('أول محادثة.'), new AIMessage('تاني محادثة.'), new AIMessage('رجعنا للأولى.')]);
  const checkpointer = new MemorySaver();
  const replies = [];
  const chat = {
    service: { people: async () => new Map(), sendMessage: async (identity, conversationId, { body }) => (replies.push({ conversationId, body }), { id: `r${replies.length}` }) },
    realtime: { publish() {} },
  };
  const handler = createChatAgentHandler({
    chat,
    log: { warn() {} },
    graphFactory: async (user) => buildAgentGraph({ model, tools: [], writeNames: [], systemPrompt: 'test', checkpointer }),
  });
  const first = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const say = async (conversationId, body) => {
    const before = replies.length;
    await handler({ user: { id: people.admin.id }, conversation: { id: conversationId, kind: 'assistant' }, message: { senderId: people.admin.id, body } });
    for (let i = 0; i < 50 && replies.length === before; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  await say(first, 'مبيعات الأسبوع');
  await say(second, 'مين متأخر');
  await say(first, 'وبالنسبة للشهر؟');
  const threads = Object.keys(checkpointer.storage);
  assert.deepEqual(threads.sort(), [`${people.admin.id}:chat:c:${first}`, `${people.admin.id}:chat:c:${second}`].sort());
  // Going back to the first conversation continues its memory: both of its questions are in the same thread.
  const state = await checkpointer.getTuple({ configurable: { thread_id: `${people.admin.id}:chat:c:${first}` } });
  const asked = state.checkpoint.channel_values.messages.filter((message) => message._getType?.() === 'human').map((message) => message.content);
  assert.deepEqual(asked, ['مبيعات الأسبوع', 'وبالنسبة للشهر؟']);
  assert.deepEqual(replies.map((reply) => reply.conversationId), [first, second, first]);
});

test('a task the admin gives someone through the agent reaches their tasks and their Qodo Assistant chat', async () => {
  const { toolDefinitionsFor } = await import('./agent/tools.js');
  const posted = [];
  const chat = {
    service: {
      people: async () => new Map(),
      ensureAssistantConversation: async (identity) => `assistant-of-${identity.id}`,
      sendMessage: async (identity, conversationId, { body }, options) => (posted.push({ to: identity.id, conversationId, body, options }), { id: 'm1' }),
    },
    realtime: { publish() {} },
  };
  const definitions = await toolDefinitionsFor(people.admin, { chat });
  const createTask = definitions.find((definition) => definition.name === 'create_task');
  const result = await createTask.run({ title: 'تقرير المبيعات الأسبوعي', assigneeName: 'عمر خالد', dueDate: '2026-12-10', priority: 'high' }, { user: people.admin });
  assert.equal(result.created, true);
  assert.equal(result.assigneeToldInChat, true);

  // On Omar's board…
  const task = await store.findOne('tasks', (candidate) => candidate.id === result.task.id);
  assert.deepEqual(task.assigneeIds, [people.omar.id]);
  // …and in his Qodo Assistant chat, from Qodo on Eyad's behalf, without a second push.
  assert.equal(posted.length, 1);
  assert.equal(posted[0].to, people.omar.id);
  assert.equal(posted[0].conversationId, `assistant-of-${people.omar.id}`);
  assert.match(posted[0].body, /مهمة جديدة من إياد صوفيان/);
  assert.match(posted[0].body, /تقرير المبيعات الأسبوعي/);
  assert.equal(posted[0].options.asAssistant, true);
  assert.equal(posted[0].options.meta.onBehalfOf, people.admin.id);
  assert.equal(posted[0].options.meta.silentPush, true);

  // A task you give yourself is not announced to you.
  posted.length = 0;
  const own = await createTask.run({ title: 'مراجعة', assigneeName: 'إياد صوفيان' }, { user: people.admin });
  assert.equal(own.created, true);
  assert.equal(posted.length, 0);
});

test('in chat, figures arrive as blocks beside the words', async () => {
  const fence = '```qodo\n[{"type":"stats","items":[{"label":"التحصيل","value":"$12,649","change":-37.4}]}]\n```';
  const model = new ScriptedModel([new AIMessage(`اتحصّل **$12,649** من 1 لحد 8 ديسمبر.\n${fence}\nقراءتي: أقل من الشهر اللي فات.`)]);
  const replies = [];
  const chat = {
    service: { people: async () => new Map(), sendMessage: async (identity, conversationId, { body }, options) => (replies.push({ body, meta: options.meta }), { id: 'r1' }) },
    realtime: { publish() {} },
  };
  const handler = createChatAgentHandler({
    chat,
    log: { warn() {} },
    graphFactory: async () => buildAgentGraph({ model, tools: [], writeNames: [], systemPrompt: 'test', checkpointer: new MemorySaver() }),
  });
  await handler({ user: { id: people.admin.id }, conversation: { id: '33333333-3333-4333-8333-333333333333', kind: 'assistant' }, message: { senderId: people.admin.id, body: 'بعنا بكام؟' } });
  for (let i = 0; i < 50 && !replies.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(replies.length, 1);
  assert.ok(!replies[0].body.includes('```'), 'the fence is not shown as text');
  assert.match(replies[0].body, /قراءتي/);
  assert.deepEqual(replies[0].meta.blocks, [{ type: 'stats', items: [{ label: 'التحصيل', value: '$12,649', change: -37.4 }] }]);
});

test('the BiBo half of the evening: their top activities and the card — never the verdict or the concerns', async () => {
  const day = { metrics: { active_hours: 5.26, verdict: 'needs_attention' }, analysis: { summary: 'يوم مكالمات', highlights: ['قفل صفقة'], concerns: ['يوتيوب كتير'] }, work: { tasks: [{ title: 'مكالمات', minutes: 130.4, relation: 'core', first: '09:10:00', last: '15:00:00' }, { title: 'ايميلات', minutes: 40, relation: 'supporting' }] } };
  const deps = { config: () => ({ enabled: true }), personFor: async () => ({ user_id: 'b1' }), day: async () => day };
  const out = await checkins.biboDayFor(people.omar, '2026-12-07', { deps });
  assert.deepEqual(out.facts, { activeHours: 5.3, top: [{ title: 'مكالمات', minutes: 130 }, { title: 'ايميلات', minutes: 40 }] });
  assert.equal(out.blocks[0].type, 'work');
  assert.deepEqual(out.blocks[0].items[0], { title: 'مكالمات', minutes: 130, kind: 'core', from: '09:10', to: '15:00' });
  assert.doesNotMatch(JSON.stringify(out), /يوتيوب|needs_attention/);
  assert.equal(await checkins.biboDayFor(people.omar, '2026-12-07', { deps: { ...deps, config: () => ({ enabled: false }) } }), null);
  assert.equal(await checkins.biboDayFor(people.omar, '2026-12-07', { deps: { ...deps, personFor: async () => ({ ambiguous: [{}, {}] }) } }), null, 'never someone else’s day');
});
