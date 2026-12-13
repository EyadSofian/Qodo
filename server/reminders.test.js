/**
 * One-off reminders (server/agent/reminders.js): «فكّرني بكرة ١٠ …» goes off
 * once at its Cairo time, summer time included, late ones say so, and the
 * agent's tool never sets one in the past.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-reminders-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

const store = await import('./store.js');
const { cairoInstant, createReminder, createOneOffReminderEngine, upcomingReminders, cancelReminder, reminderText, reminderTools } = await import('./agent/reminders.js');
const { CHAT_RUNS_IMMEDIATELY, LITE_TOOLS } = await import('./agent/chatAgent.js');

after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

const sara = { id: 'u-sara', name: 'Sara Adel', email: 'sara@engosoft.test', role: 'member', status: 'active' };
await store.create('users', sara);

test('Cairo wall-clock time → the instant, in winter (UTC+2) and in summer time (UTC+3)', () => {
  assert.equal(cairoInstant('2026-12-14 10:00').toISOString(), '2026-12-14T08:00:00.000Z');
  assert.equal(cairoInstant('2026-07-14 10:00').toISOString(), '2026-07-14T07:00:00.000Z');
  assert.equal(cairoInstant('2026-12-14T23:30').toISOString(), '2026-12-14T21:30:00.000Z');
  for (const bad of ['', 'بكرة', '2026-13-01 10:00', '2026-12-14 25:00', '2026-02-30 10:00']) assert.equal(cairoInstant(bad), null, bad);
});

test('a reminder is refused in the past, without words, or with a time it cannot read', async () => {
  const now = new Date('2026-12-13T10:00:00Z'); // 12:00 Cairo
  await assert.rejects(createReminder(sara, { text: 'x', when: '2026-12-13 11:00' }, { now }), /already passed/);
  await assert.rejects(createReminder(sara, { text: '  ', when: '2026-12-14 10:00' }, { now }), /reminder_text_required/);
  await assert.rejects(createReminder(sara, { text: 'x', when: 'بكرة الصبح' }, { now }), /YYYY-MM-DD HH:MM/);
  await assert.rejects(createReminder(sara, { text: 'x', when: '2028-01-01 10:00' }, { now }), /year/);
});

test('it goes off once at its time, to that person, as a template; a late one says when it was due', async () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const soon = await createReminder(sara, { text: 'اجتماع المبيعات', when: '2026-12-13 12:15', from: 'فريق المبيعات' }, { now });
  const later = await createReminder(sara, { text: 'أراجع كورس PMP', when: '2026-12-14 10:00' }, { now });
  assert.deepEqual((await upcomingReminders(sara)).map((item) => item.when), ['2026-12-13 12:15', '2026-12-14 10:00']);

  const sent = [];
  let clock = new Date('2026-12-13T10:14:00Z');
  const engine = createOneOffReminderEngine({ deps: { now: () => clock, deliver: async (user, body, meta) => sent.push({ to: user.id, body, meta }) } });
  assert.deepEqual(await engine.tick(), { sent: 0 }, 'not yet');
  clock = new Date('2026-12-13T10:15:20Z');
  assert.deepEqual(await engine.tick(), { sent: 1 });
  assert.deepEqual(await engine.tick(), { sent: 0 }, 'never twice');
  assert.deepEqual(sent[0], { to: 'u-sara', body: '⏰ فكرتك: اجتماع المبيعات\n— من «فريق المبيعات»', meta: { oneOffReminder: soon.id } });

  clock = new Date('2026-12-14T09:30:00Z'); // the server was down at 10:00 Cairo
  await engine.tick();
  assert.equal(sent[1].body, '⏰ فكرتك (كان ميعادها 10:00): أراجع كورس PMP');
  assert.equal(sent[1].meta.oneOffReminder, later.id);
  assert.deepEqual(await upcomingReminders(sara), []);
});

test('a cancelled reminder never goes off', async () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const doc = await createReminder(sara, { text: 'أكلم العميل', when: '2026-12-15 09:00' }, { now });
  assert.equal(await cancelReminder({ id: 'someone-else' }, doc.id), false, 'only its owner cancels it');
  assert.equal(await cancelReminder(sara, doc.id), true);
  const sent = [];
  await createOneOffReminderEngine({ deps: { now: () => new Date('2026-12-16T00:00:00Z'), deliver: async (...args) => sent.push(args) } }).tick();
  assert.equal(sent.length, 0);
});

test('the agent sets reminders straight away in chat, on the lite path too, and the tool reports what it set', async () => {
  for (const name of ['create_reminder', 'cancel_reminder']) assert.ok(CHAT_RUNS_IMMEDIATELY.has(name), name);
  for (const name of ['create_reminder', 'list_reminders', 'cancel_reminder']) assert.ok(LITE_TOOLS.has(name), name);
  const create = reminderTools().find((tool) => tool.name === 'create_reminder');
  const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(await create.run({ text: 'أبعت التقرير لهاني', when: `${future} 09:00` }, { user: sara }), { set: true, when: `${future} 09:00`, text: 'أبعت التقرير لهاني' });
  assert.equal((await create.run({ text: 'x', when: '2020-01-01 09:00' }, { user: sara })).set, false, 'an error the model can read, not a crash');
  assert.equal(reminderText({ local: '2026-12-14 10:00', text: 'x' }), '⏰ فكرتك: x');
});

test('a retired lite model moves the work to the main model instead of failing', async () => {
  const { withLiteFallback, liteModelGone, liteConfig } = await import('./agent/model.js');
  const saved = { ...process.env };
  Object.assign(process.env, { AGENT_PROVIDER: 'openai', AGENT_API_KEY: 'k', AGENT_MODEL: 'big-model', AGENT_LITE_MODEL: 'old-mini' });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(liteModelGone(new Error('429 rate limited')), false, 'other errors are not this');
    const used = [];
    const out = await withLiteFallback(async (config) => {
      used.push(config.model);
      if (config.model === 'old-mini') throw Object.assign(new Error('404 The model `old-mini` has been deprecated, learn more here'), { status: 404 });
      return 'answered';
    });
    assert.equal(out, 'answered');
    assert.deepEqual(used, ['old-mini', 'big-model']);
    assert.equal(liteConfig(), null, 'set aside for a while');
  } finally {
    console.warn = warn;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
