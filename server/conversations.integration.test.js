/**
 * «محادثات مساعد»: administrators see every conversation with Mosaed — Qodo,
 * the app (over the real signed bridge), Telegram — and nothing else; every
 * read is logged first; a source that is down is said to be down.
 * Real PostgreSQL: two databases' worth of data in one, split by organisation.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { startTestDatabase } from './projects/testDatabase.js';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-conversations-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

const store = await import('./store.js');
const { createChatModule } = await import('./chat/module.js');
const { createAgentLink } = await import('./chat/agentLink.js');
const { chatUser } = await import('./chat/adapters/qodo.js');
const { cairoDay } = await import('./chat/oversight.js');
const { CHAT_BRIDGE_AUDIENCE, OVERSIGHT_BRIDGE_AUDIENCE, signBridgeRequest } = await import('./chat/bridge.js');
const { createConversations, mergeMessages, summarise } = await import('./agent/conversations.js');
const { createConversationsRouter } = await import('./routes/conversations.js');
const { createTelegram, REVIEW_NOTICE, LINKS } = await import('./telegram.js');
const { DEFAULT_ORGANIZATION_ID } = await import('../shared/organization.js');

const SECRET = 'shared-sso-secret-0123456789abcdef';
const quiet = { log() {}, info() {}, warn() {}, error() {} };
const user = (id, name, extra = {}) => ({ id, name, email: `${id}@engosoft.test`, role: 'member', status: 'active', department: 'it', organizationId: DEFAULT_ORGANIZATION_ID, ...extra });
const boss = user('boss', 'Boss', { role: 'admin' });
const manager = user('manager', 'Manager', { role: 'manager' });
const sara = user('sara', 'Sara');
const omar = user('omar', 'Omar', { department: 'sales' });
const nour = user('nour', 'Nour');
const outsider = user('outsider', 'Outsider', { role: 'admin', organizationId: 'org-other' });

const database = await startTestDatabase();
const SKIP = database.url ? false : database.reason;
const today = cairoDay();

test('one send that reached three places is one message; separate messages stay separate', () => {
  const push = (source, at, extra = {}) => ({ userId: 'u', at, text: 'صباح الخير', cards: '', files: [], pushed: true, fromPerson: false, read: null, checkin: null, source, ...extra });
  const merged = mergeMessages([
    push('qodo', '2026-12-31T07:00:00.000Z', { read: false, checkin: 'morning' }),
    push('app', '2026-12-31T07:00:01.000Z', { read: true }),
    push('telegram', '2026-12-31T07:00:03.000Z'),
    push('qodo', '2026-12-31T09:00:00.000Z', { read: false }),
    { ...push('app', '2026-12-31T09:01:00.000Z'), pushed: false, fromPerson: true },
  ]);
  assert.deepEqual(merged.map((message) => message.sources), [['qodo', 'app', 'telegram'], ['qodo'], ['app']]);
  assert.equal(merged[0].read, true);
  const day = summarise(merged);
  assert.deepEqual([day.sent, day.wrote, day.replied], [2, 1, true]);
  assert.deepEqual(day.said, { at: '2026-12-31T09:01:00.000Z', text: 'صباح الخير', voice: false });
  assert.equal(summarise(merged.slice(0, 2)).said, null, 'Mosaed’s words are never shown as theirs');
  assert.equal(summarise([merged[2], merged[1]].map((m, i) => ({ ...m, at: `2026-12-31T0${i + 1}:00:00.000Z` }))).replied, false, 'writing before the message is not an answer to it');
});

describe('with a database', { skip: SKIP }, () => {
  let qodo;
  let app;
  let server;
  let conversations;
  const accounts = [
    { id: 'acc-sara', orgId: 'app-org', name: 'Sara', email: 'Sara@engosoft.test' },
    { id: 'acc-lost', orgId: 'app-org', name: 'Lost Account', email: 'lost@gmail.test' },
  ];
  const bridge = (payload, audience = OVERSIGHT_BRIDGE_AUDIENCE) =>
    signBridgeRequest(SECRET, { audience, email: boss.email, payload }).then((request) => fetch(`${server.url}/api/chat/bridge/oversight`, { method: 'POST', headers: request.headers, body: request.body }));
  const audits = async (action) => (await qodo.db.rows(`SELECT * FROM qodo_chat.audit WHERE action = $1 ORDER BY id`, [action]));
  const say = async (module, who, body, options) => module.service.sendMessage(who, await module.service.ensureAssistantConversation(who), { body }, options);

  before(async () => {
    for (const person of [boss, manager, sara, omar, nour, outsider]) await store.create('users', person);
    const adapter = (orgId, people) => ({ mode: 'test', orgId, chatPath: '/chat', authenticate: async () => null, directory: async (asked) => (asked === orgId ? people : []), push: async () => {}, inbox: async () => {} });
    qodo = createChatModule({ adapter: adapter(DEFAULT_ORGANIZATION_ID, [boss, manager, sara, omar, nour].map(chatUser)), databaseUrl: database.url, fanout: 'local', log: quiet });
    app = createChatModule({ adapter: adapter('app-org', accounts), databaseUrl: database.url, fanout: 'local', log: quiet });
    await qodo.start();
    await app.start();
    qodo.setAssistantHandler(async () => true);
    app.setAssistantHandler(async () => true);
    for (const account of accounts) await app.db.query(`INSERT INTO qodo_chat.accounts (id, org_id, email, name, role) VALUES ($1, $2, $3, $4, 'member')`, [account.id, account.orgId, account.email, account.name]);

    const link = createAgentLink({ chat: app, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, log: quiet });
    const web = express();
    web.post('/api/chat/bridge/oversight', ...link.oversightRoute);
    let signedIn = null;
    let internal = false;
    web.use('/api/assistant-conversations', (req, _res, next) => ((req.user = signedIn), (req.internalCaller = internal), next()), (req, res, next) => conversations && createConversationsRouter({ chat: qodo, conversations, log: quiet })(req, res, next));
    const listener = await new Promise((resolve) => { const s = web.listen(0, '127.0.0.1', () => resolve(s)); });
    server = { listener, url: `http://127.0.0.1:${listener.address().port}`, as: (who, viaServer = false) => ((signedIn = who), (internal = viaServer)) };
    conversations = createConversations({ chat: qodo, env: { CHAT_STANDALONE_URL: server.url, SSO_SECRET: SECRET }, log: quiet });

    // The morning message in Qodo and the app; Sara answers in the app, Omar does not answer.
    const morning = { asAssistant: true, internal: true, meta: { checkin: 'morning', day: today } };
    await say(qodo, chatUser(sara), 'صباح الخير يا سارة', morning);
    await say(app, accounts[0], 'صباح الخير يا سارة', morning);
    await say(app, accounts[0], 'هشتغل على شاشة الدفع');
    await say(app, accounts[0], 'تمام، سجّلتها', { asAssistant: true, internal: true, meta: { assistantReply: true, blocks: [{ type: 'note', tone: 'good', text: 'الخطة اتسجّلت' }] } });
    await say(qodo, chatUser(omar), 'صباح الخير يا عمر', morning);
    await say(app, accounts[1], 'حد سامعني؟');
    // A private chat between two colleagues: must never appear.
    const direct = await qodo.service.openDirect(chatUser(sara), omar.id);
    await qodo.service.sendMessage(chatUser(sara), direct.id, { body: 'SECRET-DM' });
  });
  after(async () => {
    server?.listener.close();
    await qodo?.stop();
    await app?.stop();
    await database.stop?.();
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  test('the day: who was written to, who answered and where, from both databases', async () => {
    const day = await conversations.day(boss);
    const of = (id) => day.people.find((person) => person.id === id);
    assert.equal(day.appStatus, 'ok');
    assert.deepEqual([of('sara').sent, of('sara').replied, of('sara').wrote], [1, true, 1]);
    assert.ok(of('sara').morningAt);
    assert.deepEqual(of('sara').sources.sort(), ['app', 'qodo']);
    assert.deepEqual([of('omar').sent, of('omar').replied, of('omar').read], [1, false, false]);
    assert.equal(of('nour').messages, 0);
    assert.deepEqual([day.totals.sent, day.totals.replied, day.totals.waiting], [2, 1, 1]);
    assert.deepEqual(day.unlinked, ['Lost Account']);
    assert.equal(of('outsider'), undefined);
    assert.ok(!JSON.stringify(day).includes('SECRET-DM'));
    assert.deepEqual((await conversations.day(boss, { department: 'sales' })).people.map((person) => person.id), ['omar']);
  });

  test('the conversation: in order, with cards, never a private chat, and logged with the reader', async () => {
    const thread = await conversations.thread(boss, 'sara', { days: 7 });
    assert.deepEqual(thread.messages.map((message) => [message.fromPerson, message.text]), [
      [false, 'صباح الخير يا سارة'],
      [true, 'هشتغل على شاشة الدفع'],
      [false, 'تمام، سجّلتها'],
    ]);
    assert.match(thread.messages[2].cards, /الخطة اتسجّلت/);
    assert.ok(!JSON.stringify(thread).includes('SECRET-DM'));
    assert.deepEqual(thread.readers.map((reader) => reader.name), ['Boss']);
    const log = await audits('assistant.thread_read');
    assert.deepEqual([log.at(-1).actor_id, log.at(-1).target_id], ['boss', 'sara']);
    assert.equal((await audits('assistant.day_read')).length, 1, 'refreshing the list is one entry');
  });

  test('a deleted message is shown as deleted, without its words', async () => {
    const message = await say(qodo, chatUser(nour), 'كلام اتمسح');
    await qodo.service.deleteMessage(chatUser(nour), message.conversationId ?? (await qodo.service.ensureAssistantConversation(chatUser(nour))), message.id);
    const thread = await conversations.thread(boss, 'nour');
    assert.deepEqual([thread.messages[0].deleted, thread.messages[0].text], [true, '']);
  });

  test('administrators only, their own organisation only, and not through the server itself', async () => {
    const get = (where) => fetch(`${server.url}/api/assistant-conversations${where}`).then((response) => response.status);
    server.as(null);
    assert.equal(await get('/day'), 401);
    for (const who of [manager, sara]) {
      server.as(who);
      assert.equal(await get('/day'), 403);
      assert.equal(await get('/people/sara'), 403);
      await assert.rejects(conversations.thread(who, 'sara'), { status: 403 });
    }
    server.as(boss, true);
    assert.equal(await get('/people/sara'), 403, 'an agent or MCP key acting as an administrator');
    server.as(boss);
    assert.equal(await get('/day'), 200);
    server.as(outsider);
    assert.equal(await get('/people/sara'), 404);
    const theirs = await conversations.day(outsider);
    assert.deepEqual([theirs.appStatus, theirs.people.map((person) => person.id)], ['off', ['outsider']]);
  });

  test('nothing is returned when the read cannot be logged', async () => {
    const broken = createConversations({ chat: { ...qodo, service: { ...qodo.service, audit: async () => { throw new Error('disk full'); } } }, env: {}, log: quiet });
    await assert.rejects(broken.thread(boss, 'sara'), /disk full/);
    await assert.rejects(broken.day(boss), /disk full/);
  });

  test('the app bridge answers only its own signed purpose', async () => {
    assert.equal((await bridge({ op: 'day', day: today })).status, 200);
    assert.equal((await bridge({ op: 'day', day: today }, CHAT_BRIDGE_AUDIENCE)).status, 401);
    assert.equal((await bridge({ op: 'everything' })).status, 400);
    assert.equal((await fetch(`${server.url}/api/chat/bridge/oversight`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  });

  test('the app being down is said, and the rest still shows', async () => {
    const alone = createConversations({ chat: qodo, env: { CHAT_STANDALONE_URL: server.url, SSO_SECRET: SECRET }, fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, log: quiet });
    const day = await alone.day(boss);
    assert.equal(day.appStatus, 'error');
    assert.equal(day.people.find((person) => person.id === 'sara').sent, 1);
  });

  test('opening Qodo: unknown before it was recorded, then yes or no', async () => {
    const before = (await conversations.day(boss)).people.find((person) => person.id === 'omar');
    assert.equal(before.qodo.opened, null);
    await qodo.db.query(`INSERT INTO qodo_chat.presence_days (org_id, user_id, day) VALUES ($1, 'nour', $2::date - 3)`, [DEFAULT_ORGANIZATION_ID, today]);
    assert.equal(await qodo.oversight.seen(chatUser(sara)), true);
    assert.equal(await qodo.oversight.seen(chatUser(sara)), false, 'once per five minutes');
    const day = await conversations.day(boss);
    const opened = (id) => day.people.find((person) => person.id === id).qodo.opened;
    assert.deepEqual([opened('sara'), opened('omar'), day.totals.openedQodo], [true, false, 1]);
    const { setPresenceRecorder, notePresence } = await import('./presence.js');
    const noted = [];
    setPresenceRecorder((who) => noted.push(who.id));
    notePresence({ headers: {} }, sara);
    notePresence({ headers: { 'x-qodo-visible': '1' } }, omar);
    setPresenceRecorder(null);
    assert.deepEqual(noted, ['omar'], 'a background tab does not count');
  });

  test('Telegram: told once, then both sides recorded; Mosaed’s own message counts once', async () => {
    const sent = [];
    const fetchImpl = async (url, init) => {
      const body = init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init?.body || '{}');
      if (String(url).endsWith('/sendMessage')) sent.push(body.text);
      return Response.json({ ok: true, result: { message_id: 1 } });
    };
    let fail = false;
    const telegram = createTelegram({
      turn: async () => { if (fail) throw new Error('model down'); return { text: 'عندك مهمتان', pendingAction: false }; },
      record: (who, message) => qodo.oversight.record({ id: who.id, orgId: DEFAULT_ORGANIZATION_ID }, 'telegram', message),
      config: { enabled: true, token: 't', secret: 's', base: '' }, fetchImpl, renderCard: null, log: quiet,
    });
    await store.create(LINKS, { id: '7', chatId: '7', userId: 'omar' });
    const write = (text) => telegram.handle({ message: { chat: { id: 7, type: 'private' }, from: { id: 7 }, text } });
    await write('ما مهامي؟');
    fail = true;
    await write('وغدًا؟');
    assert.equal(sent[0], REVIEW_NOTICE);
    assert.equal(sent.filter((text) => text === REVIEW_NOTICE).length, 1);
    await telegram.deliver(omar, 'صباح الخير يا عمر', { checkin: 'morning' });

    const thread = await conversations.thread(boss, 'omar');
    const mornings = thread.messages.filter((message) => message.text === 'صباح الخير يا عمر');
    assert.deepEqual(mornings.map((message) => message.sources), [['qodo', 'telegram']]);
    assert.deepEqual(thread.messages.filter((message) => !message.pushed).map((message) => [message.fromPerson, message.text, message.template]), [
      [true, 'ما مهامي؟', null],
      [false, 'عندك مهمتان', null],
      [true, 'وغدًا؟', null],
      [false, '', 'ai_error'],
    ]);
    assert.equal((await conversations.day(boss)).telegramSince, today);
  });
});
