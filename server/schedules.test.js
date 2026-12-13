/**
 * Recurring schedules (server/agent/schedules.js): «فكّرني كل يوم ١١ …» and
 * «ابعتلي تقرير المبيعات كل يوم ١١». Each occurrence runs once at its Cairo
 * time, summer time included; reports go through the (read-only) runner;
 * missed ones are sent late or skipped when stale; failures are said, not hidden.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-schedules-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

const store = await import('./store.js');
const {
  nextOccurrence, normaliseRepeat, describeRepeat, createSchedule, listSchedules, cancelSchedule,
  createScheduleEngine, scheduleTools, reportPrompt, SCHEDULES,
} = await import('./agent/schedules.js');
const { CHAT_RUNS_IMMEDIATELY, LITE_TOOLS } = await import('./agent/chatAgent.js');

after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

const sara = { id: 'u-sara', name: 'Sara Adel', email: 'sara@engosoft.test', role: 'member', status: 'active' };
const omar = { id: 'u-omar', name: 'Omar Nabil', email: 'omar@engosoft.test', role: 'admin', status: 'active' };
await store.create('users', sara);
await store.create('users', omar);

const iso = (date) => date?.toISOString() ?? null;

test('the next time: daily, workdays (Sun–Thu), weekly, monthly, in winter and summer time', () => {
  const sunNoon = new Date('2026-12-13T10:00:00Z'); // Sunday 12:00 Cairo (UTC+2)
  assert.equal(iso(nextOccurrence({ every: 'day', time: '11:00' }, sunNoon)), '2026-12-14T09:00:00.000Z', 'passed today → tomorrow');
  assert.equal(iso(nextOccurrence({ every: 'day', time: '13:30' }, sunNoon)), '2026-12-13T11:30:00.000Z', 'still ahead today');
  const thuNoon = new Date('2026-12-17T10:00:00Z'); // Thursday
  assert.equal(iso(nextOccurrence({ every: 'workdays', time: '09:00' }, thuNoon)), '2026-12-20T07:00:00.000Z', 'skips Friday and Saturday');
  assert.equal(iso(nextOccurrence({ every: 'week', time: '09:00', days: [0, 3] }, sunNoon)), '2026-12-16T07:00:00.000Z', 'Wednesday');
  assert.equal(iso(nextOccurrence({ every: 'month', time: '10:00', dayOfMonth: 31 }, new Date('2027-02-01T10:00:00Z'))), '2027-02-28T08:00:00.000Z', 'a short month uses its last day');
  assert.equal(iso(nextOccurrence({ every: 'day', time: '11:00' }, new Date('2026-07-14T10:00:00Z'))), '2026-07-15T08:00:00.000Z', 'summer time is UTC+3');
  assert.equal(nextOccurrence({ every: 'day', time: '11:00' }, sunNoon, { until: '2026-12-13' }), null, 'nothing left before the end date');
});

test('what the model passes is checked, and reads back in Arabic', () => {
  assert.deepEqual(normaliseRepeat({ every: 'day', time: '9:05' }), { every: 'day', time: '09:05' });
  assert.throws(() => normaliseRepeat({ every: 'hourly', time: '09:00' }), /every must be/);
  assert.throws(() => normaliseRepeat({ every: 'day', time: '25:00' }), /HH:MM/);
  assert.throws(() => normaliseRepeat({ every: 'week', time: '09:00' }), /days/);
  assert.throws(() => normaliseRepeat({ every: 'month', time: '09:00', dayOfMonth: 40 }), /dayOfMonth/);
  assert.equal(describeRepeat({ every: 'day', time: '11:00' }), 'كل يوم الساعة 11:00');
  assert.equal(describeRepeat({ every: 'week', time: '09:00', days: [0, 4] }), 'كل الأحد والخميس الساعة 09:00');
});

test('a daily reminder goes off once a day at its time, and can be stopped', async () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const doc = await createSchedule(sara, { kind: 'remind', text: 'أراجع الإيميلات', repeat: { every: 'day', time: '11:00' } }, { now });
  assert.equal(doc.nextLocal, '2026-12-14 11:00');
  assert.deepEqual((await listSchedules(sara)).map((item) => [item.text, item.repeat, item.next]), [['أراجع الإيميلات', 'كل يوم الساعة 11:00', '2026-12-14 11:00']]);

  const sent = [];
  let clock = new Date('2026-12-14T08:59:00Z');
  const engine = createScheduleEngine({ deps: { now: () => clock, deliver: async (user, body, meta) => sent.push({ to: user.id, body, meta }) } });
  assert.deepEqual(await engine.tick(), { sent: 0, skipped: 0 }, 'not yet');
  clock = new Date('2026-12-14T09:00:20Z');
  assert.deepEqual(await engine.tick(), { sent: 1, skipped: 0 });
  assert.deepEqual(await engine.tick(), { sent: 0, skipped: 0 }, 'never twice');
  assert.deepEqual(sent[0], { to: 'u-sara', body: '⏰ فكرتك: أراجع الإيميلات\n— كل يوم الساعة 11:00', meta: { schedule: doc.id } });
  assert.equal((await listSchedules(sara))[0].next, '2026-12-15 11:00', 'moved on to tomorrow');

  clock = new Date('2026-12-15T09:30:00Z'); // the server was down at 11:00
  await engine.tick();
  assert.equal(sent[1].body, '⏰ فكرتك (كان ميعادها 11:00): أراجع الإيميلات\n— كل يوم الساعة 11:00');

  assert.equal(await cancelSchedule(omar, doc.id), false, 'not someone else’s');
  assert.equal(await cancelSchedule(sara, doc.id), true);
  clock = new Date('2026-12-16T09:00:30Z');
  assert.deepEqual(await engine.tick(), { sent: 0, skipped: 0 }, 'stopped');
  assert.deepEqual(await listSchedules(sara), []);
});

test('a scheduled report runs Mosaed as that person and sends the answer with its figures', async () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const doc = await createSchedule(omar, { kind: 'report', text: 'تقرير المبيعات النهارده', repeat: { every: 'workdays', time: '11:00' } }, { now });
  const runs = [];
  const sent = [];
  let clock = new Date('2026-12-14T09:00:05Z');
  const engine = createScheduleEngine({
    deps: {
      now: () => clock,
      deliver: async (user, body, meta) => sent.push({ to: user.id, body, meta }),
      runReport: async (user, prompt, schedule) => {
        runs.push({ user: user.id, prompt, schedule: schedule.id });
        return { text: 'التحصيل **$12,649**.', blocks: [{ type: 'stats', items: [{ label: 'التحصيل', value: '$12,649' }] }] };
      },
    },
  });
  assert.deepEqual(await engine.tick(), { sent: 1, skipped: 0 });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].user, 'u-omar');
  assert.match(runs[0].prompt, /«تقرير المبيعات النهارده»/);
  assert.match(runs[0].prompt, /متسألنيش/);
  assert.equal(sent[0].body, '📊 تقرير المبيعات النهارده\n\nالتحصيل **$12,649**.');
  assert.equal(sent[0].meta.blocks[0].type, 'stats');
  const stored = await store.findOne(SCHEDULES, (item) => item.id === doc.id);
  assert.equal(stored.lastStatus, 'sent');
  assert.equal(stored.runs, 1);
  assert.equal(stored.nextLocal, '2026-12-15 11:00');

  // Thursday 11:00, then the runner breaks: the person is told, and the next time still stands (Sunday).
  clock = new Date('2026-12-17T09:00:05Z');
  const broken = createScheduleEngine({ deps: { now: () => clock, deliver: async (user, body, meta) => sent.push({ to: user.id, body, meta }), runReport: async () => { throw new Error('model down'); } } });
  await store.getStore().then((s) => s.update(SCHEDULES, doc.id, { nextAt: '2026-12-17T09:00:00.000Z', nextLocal: '2026-12-17 11:00' }));
  assert.deepEqual(await broken.tick(), { sent: 0, skipped: 0 });
  assert.match(sent.at(-1).body, /مقدرتش أجهّز التقرير المجدول/);
  const afterFail = await store.findOne(SCHEDULES, (item) => item.id === doc.id);
  assert.equal(afterFail.lastStatus, 'failed');
  assert.equal(afterFail.nextLocal, '2026-12-20 11:00', 'skips the weekend');
});

test('an occurrence missed by hours is skipped, not sent stale', async () => {
  const doc = await createSchedule(sara, { kind: 'report', text: 'مهامي', repeat: { every: 'day', time: '08:00' } }, { now: new Date('2026-12-13T10:00:00Z') });
  let ran = 0;
  const engine = createScheduleEngine({ deps: { now: () => new Date('2026-12-14T19:00:00Z'), deliver: async () => {}, runReport: async () => { ran += 1; return { text: 'x' }; } } });
  assert.deepEqual(await engine.tick(), { sent: 0, skipped: 1 });
  assert.equal(ran, 0);
  const stored = await store.findOne(SCHEDULES, (item) => item.id === doc.id);
  assert.equal(stored.nextLocal, '2026-12-15 08:00');
  await cancelSchedule(sara, doc.id);
});

test('the agent’s tools: set from words, refuse bad input, run straight away in chat and on the lite path', async () => {
  const [create, list, cancel] = scheduleTools();
  assert.deepEqual([create.name, list.name, cancel.name], ['create_schedule', 'list_schedules', 'cancel_schedule']);
  assert.equal(create.write, true);
  assert.ok(!list.write, 'listing only reads — it stays available to background runs');
  for (const name of ['create_schedule', 'cancel_schedule']) assert.ok(CHAT_RUNS_IMMEDIATELY.has(name), name);
  for (const name of ['create_schedule', 'list_schedules', 'cancel_schedule']) assert.ok(LITE_TOOLS.has(name), name);

  const set = await create.run({ kind: 'remind', text: 'أشرب مية', repeat: { every: 'week', time: '15:00', days: [0, 2] } }, { user: sara });
  assert.equal(set.set, true);
  assert.equal(set.repeat, 'كل الأحد والتلات الساعة 15:00');
  const bad = await create.run({ kind: 'remind', text: 'x', repeat: { every: 'day', time: 'الصبح' } }, { user: sara });
  assert.equal(bad.set, false);
  assert.match(bad.error, /HH:MM/);
  const { schedules } = await list.run({}, { user: sara });
  assert.equal(schedules.length, 1);
  assert.deepEqual(await cancel.run({ id: schedules[0].id }, { user: sara }), { cancelled: true });
});

test('the background prompt says it is unattended and passes the request through', () => {
  const prompt = reportPrompt({ text: 'ملخص مهام فريقي', repeat: { every: 'day', time: '09:00' } }, { late: true, due: '2026-12-14 09:00' });
  assert.match(prompt, /«ملخص مهام فريقي»/);
  assert.match(prompt, /الميعاد كان 09:00/);
});
