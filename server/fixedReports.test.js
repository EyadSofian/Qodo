/**
 * Fixed reports (server/agent/fixedReports): the set daily reports run in code
 * — on demand through the fixed_report tool, or on a schedule with a template
 * — and go out as pictures; their adjustable numbers are admin-only.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-fixed-reports-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

const store = await import('./store.js');
const { createSchedule, createScheduleEngine, listSchedules } = await import('./agent/schedules.js');
const { FIXED_REPORTS, FIXED_REPORT_IDS, runFixedReport, fixedReportTools, reportSettings, setReportSetting } = await import('./agent/fixedReports/index.js');
const { FIXED_REPORT_NAMES } = await import('./agent/fixedReports/ids.js');
const common = await import('./agent/fixedReports/common.js');
const { CHAT_RUNS_IMMEDIATELY } = await import('./agent/chatAgent.js');

after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

const taha = { id: 'u-taha', name: 'Taha Aref', email: 'taha@engosoft.test', role: 'admin', status: 'active' };
const sara = { id: 'u-sara', name: 'Sara Adel', email: 'sara@engosoft.test', role: 'member', status: 'active' };
await store.create('users', taha);
await store.create('users', sara);

test('the six templates are registered, each with an Arabic name and a build', () => {
  assert.deepEqual([...FIXED_REPORT_IDS].sort(), ['attendance', 'leads', 'marketing', 'mobde3', 'productivity', 'sales']);
  for (const report of FIXED_REPORTS) {
    assert.equal(typeof report.build, 'function', report.id);
    assert.ok(FIXED_REPORT_NAMES[report.id], report.id);
    assert.ok(report.describe, report.id);
  }
});

test('Cairo days and figures read the same everywhere', () => {
  assert.equal(common.cairoDay(new Date('2026-12-14T22:30:00Z')), '2026-12-15', 'after midnight in Cairo');
  assert.equal(common.shiftMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(common.shiftMonths('2026-01-15', -1), '2025-12-15');
  assert.equal(common.shiftMonths('2026-12-14', -12), '2025-12-14');
  assert.equal(common.rangeLabel('2026-12-01', '2026-12-14'), '1–14 ديسمبر');
  assert.equal(common.usd(12649.5), '$12,650');
  assert.equal(common.usd(42.5), '$42.50');
  assert.equal(common.usd(40), '$40');
  assert.equal(common.usd(null), '—');
  assert.equal(common.pct(13.333), '13.3%');
  assert.equal(common.change(80, 100), -20);
  assert.equal(common.change(5, 0), null);
  assert.equal(common.share(1, 3), 33.3);
  assert.throws(() => common.toolValue('{"error":"nope"}', 'x'), /x: nope/);
  assert.deepEqual(common.toolValue('{"a":1}', 'x'), { a: 1 });
});

test('a report is built from its tools, cleaned, and printed one picture per page', async () => {
  const calls = [];
  const printed = [];
  const out = await runFixedReport('sales', {
    user: taha,
    now: new Date('2026-12-15T08:00:00Z'),
    deps: {
      settings: {},
      call: async (name, args) => {
        calls.push(name);
        throw Object.assign(new Error(`${name}: offline in this test`), { code: 'tool_failed' });
      },
      render: async (html) => {
        printed.push(html);
        return Buffer.from('png');
      },
    },
  });
  assert.ok(calls.length > 0, 'it read through the tools');
  assert.equal(out.files.length, out.pages.length);
  assert.equal(printed.length, out.pages.length);
  for (const file of out.files) assert.equal(file.mime, 'image/png');
  if (out.files.length > 1) assert.match(out.files[0].name, /\(1 من \d\)\.png$/);
});

test('when the printer fails the words still go out, without pictures, saying so', async () => {
  const fake = FIXED_REPORTS[0];
  const original = fake.build;
  fake.build = async () => ({ text: 'السطر الأول', pages: [{ title: 'تقرير', summary: ['سطر'] }] });
  try {
    const out = await runFixedReport(fake.id, { user: taha, deps: { call: async () => ({}), settings: {}, render: async () => { throw new Error('printer down'); } } });
    assert.deepEqual(out.files, []);
    assert.match(out.text, /^السطر الأول\n\n⚠️ الصورة ما اتعملتش المرة دي \(printer down\)\.$/);
  } finally {
    fake.build = original;
  }
});

test('a schedule can name a template: no model, the pictures go out with a set heading', async () => {
  const now = new Date('2026-12-15T10:00:00Z');
  await assert.rejects(createSchedule(taha, { kind: 'report', template: 'weather', repeat: { every: 'day', time: '15:00' } }, { now }), /template/);
  await assert.rejects(createSchedule(taha, { kind: 'remind', text: 'x', template: 'attendance', repeat: { every: 'day', time: '15:00' } }, { now }), /template/);
  const doc = await createSchedule(taha, { kind: 'report', template: 'attendance', repeat: { every: 'workdays', time: '15:00' } }, { now });
  assert.equal(doc.template, 'attendance');
  assert.equal(doc.text, FIXED_REPORT_NAMES.attendance, 'the name stands in for the text');
  assert.equal(doc.nextLocal, '2026-12-15 15:00');
  assert.equal((await listSchedules(taha)).find((item) => item.id === doc.id).template, 'attendance');

  let clock = new Date('2026-12-15T13:00:10Z');
  const sent = [];
  const ran = [];
  const engine = createScheduleEngine({
    deps: {
      now: () => clock,
      runReport: async () => assert.fail('the model is not used for a template'),
      runFixed: async (user, schedule) => {
        ran.push([user.id, schedule.template]);
        return { text: 'غياب بدون طلب: 3', files: [{ name: 'a.png', mime: 'image/png', bytes: Buffer.from('x') }] };
      },
      deliver: async (user, body, meta, files) => sent.push({ to: user.id, body, meta, files }),
    },
  });
  assert.deepEqual(await engine.tick(), { sent: 1, skipped: 0 });
  assert.deepEqual(ran, [['u-taha', 'attendance']]);
  assert.equal(sent[0].body, `📊 ${FIXED_REPORT_NAMES.attendance}\n\nغياب بدون طلب: 3`);
  assert.equal(sent[0].files.length, 1);
  assert.deepEqual(sent[0].meta, { schedule: doc.id });
});

test('the leads daily target is adjustable by admins only, and reaches the reports', async () => {
  const [, setter] = fixedReportTools();
  assert.equal(setter.name, 'set_report_setting');
  assert.ok(CHAT_RUNS_IMMEDIATELY.has('set_report_setting'), 'runs at once in chat, like the other writes');
  assert.deepEqual(await setter.run({ key: 'leads.dailyTarget', value: 120 }, { user: sara }), { set: false, error: 'Only admins change the report settings.' });
  assert.equal((await setter.run({ key: 'leads.dailyTarget', value: 120 }, { user: taha })).set, true);
  assert.deepEqual(await reportSettings(), { leads: { dailyTarget: 120 } });
  assert.equal((await setter.run({ key: 'leads.dailyTarget', value: -4 }, { user: taha })).set, false);
  await setReportSetting('leads.dailyTarget', 150);
  assert.equal((await reportSettings()).leads.dailyTarget, 150, 'changed in place');

  let seen = null;
  const fake = FIXED_REPORTS.find((report) => report.id === 'leads');
  const original = fake.build;
  fake.build = async ({ settings }) => {
    seen = settings;
    return { text: 'x', pages: [] };
  };
  try {
    await runFixedReport('leads', { user: taha, deps: { call: async () => ({}), render: async () => Buffer.from('') } });
  } finally {
    fake.build = original;
  }
  assert.equal(seen.leads.dailyTarget, 150);
});

test('the chat tool pushes the pictures into the reply and hands back the words', async () => {
  const [tool] = fixedReportTools();
  assert.equal(tool.name, 'fixed_report');
  const fake = FIXED_REPORTS.find((report) => report.id === 'mobde3');
  const original = fake.build;
  fake.build = async () => ({ text: '12 منشور امبارح', pages: [{ title: 'منشورات', summary: ['سطر'] }] });
  const outbox = [];
  try {
    const result = await tool.run({ template: 'mobde3' }, { user: taha, outbox, deps: undefined });
    // No printer in tests: the words come back, without a picture.
    assert.equal(result.text.startsWith('12 منشور امبارح'), true);
    assert.equal(result.attached, false);
  } finally {
    fake.build = original;
  }
  assert.deepEqual(await tool.run({ template: 'weather' }, { user: taha, outbox }), { attached: false, error: 'Unknown fixed report "weather". Known: sales, marketing, leads, productivity, attendance, mobde3.' });
});
