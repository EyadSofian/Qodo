/**
 * Scheduled set reports: text and pictures only (videos stopped 2026-12-23,
 * Eyad's call), the cross-checks behind their figures, and a report held back
 * when its source did not answer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-scheduled-reports-'));
delete process.env.DATABASE_URL;

const { salesChecks } = await import('./agent/fixedReports/sales.js');
const { leadsChecks } = await import('./agent/fixedReports/leads.js');
const { runScheduledReport, fixedReportTools } = await import('./agent/fixedReports/index.js');
const { sendFile } = await import('./chat/files.js');

/* ── the cross-checks ─────────────────────────────────────────────── */

const DAY = '2026-12-14';
const salesData = (over = {}) => ({
  day: DAY,
  totals: { day: { revenue: 300, orders: 2 }, mtd: { revenue: 1000, orders: 8 } },
  byDay: { mtd: [{ date: '2026-12-01', revenue: 400 }, { date: '2026-12-13', revenue: 300 }, { date: DAY, revenue: 300 }] },
  courses: [{ key: 'pmp', revenue: 700 }, { key: 'private', revenue: -50 }, { key: 'cfm', revenue: 350 }],
  targetUnits: {
    paidRevenue: 900,
    units: [{ key: 'a', nameAr: 'وحدة أ', paidRevenue: 600, leaders: [{ paidRevenue: 400 }, { paidRevenue: 200 }] }, { key: 'b', paidRevenue: 250, leaders: [{ paidRevenue: 250 }] }],
    standalone: [{ paidRevenue: 50 }],
    unassigned: [],
  },
  ...over,
});

test('sales: the day, the days, the courses and the units must all add up', () => {
  assert.ok(salesChecks(salesData()).every((check) => check.ok), JSON.stringify(salesChecks(salesData()).filter((c) => !c.ok)));
  const off = (data) => salesChecks(data).filter((check) => !check.ok).map((check) => check.id);
  assert.deepEqual(off(salesData({ courses: [{ revenue: 700 }] })), ['courses_add_up']);
  assert.deepEqual(off(salesData({ byDay: { mtd: [{ date: DAY, revenue: 300 }] } })), ['days_add_up']);
  assert.deepEqual(off(salesData({ totals: { day: { revenue: 290 }, mtd: { revenue: 1000 } } })), ['day_in_month']);
  const units = salesData().targetUnits;
  assert.deepEqual(off(salesData({ targetUnits: { ...units, paidRevenue: 1200 } })), ['units_add_up']);
  assert.deepEqual(off(salesData({ targetUnits: { ...units, units: [{ ...units.units[0], paidRevenue: 650 }, units.units[1]] } })), ['unit_a', 'units_add_up']);
  assert.ok(off(salesData({ totals: { day: null, mtd: null } })).includes('month_read'));
});

test('leads: the days add up to the month, yesterday is in it, people and outcomes fit inside it', () => {
  const data = (over = {}) => ({
    day: DAY,
    monthTotals: { totalLeads: 30, won: 3, lost: 10 },
    dayTotals: { totalLeads: 5 },
    monthAgents: [{ cleanLeads: 20 }, { cleanLeads: 8 }],
    dayAgents: [{ cleanLeads: 5 }],
    trend: [{ date: '2026-12-01', leads: 25 }, { date: DAY, leads: 5 }],
    ...over,
  });
  assert.ok(leadsChecks(data()).every((check) => check.ok));
  const off = (d) => leadsChecks(d).filter((check) => !check.ok).map((check) => check.id);
  assert.deepEqual(off(data({ trend: [{ date: DAY, leads: 5 }] })), ['days_add_up']);
  assert.deepEqual(off(data({ monthAgents: [{ cleanLeads: 40 }] })), ['people_within_total']);
  assert.deepEqual(off(data({ dayTotals: { totalLeads: 6 } })), ['day_in_month']);
  assert.deepEqual(off(data({ monthTotals: { totalLeads: 30, won: 25, lost: 10 } })), ['outcomes_fit']);
});

/* ── the scheduled run ─────────────────────────────────────────────── */

const user = { id: 'u-taha', name: 'Taha', role: 'admin' };

test('a scheduled report is pictures, even where videos were switched on; a failed check is listed and the pictures still go', async () => {
  process.env.REPORT_VIDEOS = 'all';
  process.env.VIDEO_RENDERER_URL = 'http://r:8080';
  // The sales template reads through `call`; answer it from the fixture above, all adding up.
  const data = salesData();
  const call = async (_tool, { endpoint, params, path: at }) => {
    if (endpoint === '/api/accounting' && at === 'totals') return { data: params.from === params.to ? data.totals.day : params.from === '2026-12-01' ? data.totals.mtd : { revenue: 500, orders: 4 } };
    if (endpoint === '/api/accounting' && at === 'byDay') return { data: params.from === '2026-12-01' ? data.byDay.mtd : [{ date: params.to, revenue: 500 }] };
    if (endpoint === '/api/teams') return { data: data.targetUnits };
    if (endpoint === '/api/courses') return { data: data.courses };
    return { data: null };
  };
  const deps = { call, settings: {}, render: async () => Buffer.from('png') };
  const now = new Date('2026-12-15T08:00:00Z');
  try {
    const ok = await runScheduledReport('sales', { user, now, deps });
    assert.deepEqual(ok.failed, []);
    assert.deepEqual(ok.files.map((file) => file.mime), ['image/png', 'image/png']);

    const broken = await runScheduledReport('sales', { user, now, deps: { ...deps, call: async (tool, args) => (args.endpoint === '/api/courses' ? { data: [{ revenue: 1 }] } : call(tool, args)) } });
    assert.deepEqual(broken.failed.map((check) => check.id), ['courses_add_up']);
    assert.equal(broken.files.length, 2, 'the two pictures still go');

    const down = await runScheduledReport('marketing', { user, now, deps: { ...deps, call: async () => { throw new Error('HTTP 502'); } } });
    assert.equal(down.held, true, 'no figures: nothing is sent');
    assert.deepEqual(down.files, []);
  } finally {
    delete process.env.REPORT_VIDEOS;
    delete process.env.VIDEO_RENDERER_URL;
  }
});

test('Mosaed has no way to make a video, and none crosses to the app', async () => {
  const [tool] = fixedReportTools();
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['template', 'day']);
  const { toolDefinitionsFor } = await import('./agent/tools.js');
  const names = (await toolDefinitionsFor(user, {})).map((definition) => definition.name);
  assert.ok(names.includes('fixed_report'));
  assert.ok(!names.some((name) => /video/.test(name)), names.filter((name) => /video/.test(name)).join());
  const { filesFromWire } = await import('./agent/chatAgent.js');
  const data = Buffer.from('x').toString('base64');
  assert.deepEqual(filesFromWire([{ name: 'a.mp4', mime: 'video/mp4', data }, { name: 'a.png', mime: 'image/png', data }]).map((file) => file.name), ['a.png']);
});

/* ── playing it ───────────────────────────────────────────────────── */

function fakeResponse() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.status = (code) => ((res.statusCode = code), res);
  res.set = (headers) => (Object.assign(res.headers, headers), res);
  res.send = (body) => ((res.body = body), res);
  res.end = () => res;
  return res;
}

test('a video answers byte ranges, as the iPhone asks for them', () => {
  const file = { mime: 'video/mp4', name: 'تقرير.mp4', sha256: 'x' };
  const bytes = Buffer.from('0123456789');
  const ranged = fakeResponse();
  sendFile(ranged, file, bytes, { range: 'bytes=2-5' });
  assert.equal(ranged.statusCode, 206);
  assert.equal(ranged.headers['Content-Range'], 'bytes 2-5/10');
  assert.equal(ranged.body.toString(), '2345');
  const tail = fakeResponse();
  sendFile(tail, file, bytes, { range: 'bytes=-3' });
  assert.equal(tail.body.toString(), '789');
  const whole = fakeResponse();
  sendFile(whole, file, bytes, {});
  assert.equal(whole.headers['Content-Type'], 'video/mp4');
  assert.equal(whole.headers['Accept-Ranges'], 'bytes');
  const outside = fakeResponse();
  sendFile(outside, file, bytes, { range: 'bytes=20-30' });
  assert.equal(outside.statusCode, 416);
  // Anything else is never ranged, and a download stays a download.
  const pdf = fakeResponse();
  sendFile(pdf, { mime: 'application/pdf', name: 'a.pdf', sha256: 'y' }, bytes, { range: 'bytes=0-1' });
  assert.equal(pdf.statusCode, 200);
});

/* ── a source that did not answer ─────────────────────────────────── */

test('a report with no figures, or a source that did not answer, is never sent — it is held and tried again', async () => {
  const { missingData } = await import('./agent/fixedReports/index.js');
  // Production, 2026-12-15: the marketing video went out with «الداشبورد ما ردّش، فمفيش أرقام المرة دي».
  assert.match(missingData({ text: 'تقرير التسويق: الداشبورد ما ردّش، فمفيش أرقام المرة دي.', pages: [{ blocks: [{ type: 'note', text: 'x' }], summary: [] }] }), /من غير أرقام/);
  assert.match(missingData({ text: 'ok', pages: [{ blocks: [{ type: 'stats', items: [] }, { type: 'note', text: 'ما قدرتش أقرأ: التارجت' }], summary: [] }] }), /ما قدرتش أقرأ/);
  assert.equal(missingData({ text: 'ok', pages: [{ blocks: [{ type: 'stats', items: [] }, { type: 'note', text: 'الأساس: …' }], summary: ['قراءتي: كويس'] }] }), null);

  const store = await import('./store.js');
  const { createScheduleEngine, SCHEDULES } = await import('./agent/schedules.js');
  const taha = { id: 'u-taha-hold', name: 'Taha', email: 'taha@engosoft.test', role: 'admin', status: 'active' };
  await store.create('users', taha);
  const doc = { id: 's-hold', userId: taha.id, kind: 'report', template: 'marketing', text: 'تقرير التسويق اليومي', repeat: { every: 'day', time: '10:30' }, nextAt: '2026-12-16T08:30:00.000Z', nextLocal: '2026-12-16 10:30', cancelledAt: null, runs: 0 };
  await store.create(SCHEDULES, doc);
  const delivered = [];
  const alerts = [];
  let clock = new Date('2026-12-16T08:30:05Z');
  let answer = { held: true, files: [], text: 'الداشبورد ما ردّش', failed: [{ id: 'source_down', detail: 'الداشبورد ما ردّش' }] };
  const engine = createScheduleEngine({
    deps: {
      now: () => clock,
      deliver: async (user, body, meta, files) => delivered.push({ to: user.id, body, files }),
      runFixed: async () => answer,
      alertFailedChecks: async (_doc, _user, out) => alerts.push(out),
    },
  });
  await engine.tick();
  assert.equal(delivered.length, 0, 'nothing reaches the owner');
  assert.equal(alerts.length, 1);
  let stored = await store.findOne(SCHEDULES, (item) => item.id === 's-hold');
  assert.equal(stored.lastStatus, 'held');
  assert.equal(stored.nextAt, '2026-12-16T08:50:05.000Z', 'tried again in 20 minutes');
  assert.equal(stored.heldTries, 1);

  // The dashboard is back: the retry sends it, and the schedule returns to tomorrow 10:30.
  clock = new Date('2026-12-16T08:50:10Z');
  answer = { files: [{ name: 'تقرير التسويق.png', mime: 'image/png', bytes: Buffer.from('x') }], text: 'تقرير التسويق' };
  await engine.tick();
  assert.equal(delivered.length, 1);
  assert.equal(alerts.length, 1, 'nothing wrong with it, nobody is alerted');
  assert.match(delivered[0].body, /^📊 تقرير التسويق اليومي/);
  stored = await store.findOne(SCHEDULES, (item) => item.id === 's-hold');
  assert.equal(stored.nextLocal, '2026-12-17 10:30');
  assert.equal(stored.lastStatus, 'sent');

  // Down all morning: three tries, then it stops for the day without sending anything.
  await store.getStore().then((s) => s.update(SCHEDULES, 's-hold', { nextAt: '2026-12-17T08:30:00.000Z', nextLocal: '2026-12-17 10:30' }));
  answer = { held: true, files: [], failed: [{ id: 'source_down', detail: 'x' }] };
  for (let i = 0; i < 4; i += 1) {
    stored = await store.findOne(SCHEDULES, (item) => item.id === 's-hold');
    clock = new Date(Date.parse(stored.nextAt) + 1000);
    await engine.tick();
  }
  stored = await store.findOne(SCHEDULES, (item) => item.id === 's-hold');
  assert.equal(delivered.length, 1, 'still nothing more reached the owner');
  assert.equal(stored.nextLocal, '2026-12-18 10:30', 'back to its usual time tomorrow');
});

test('in production a set report runs on its own queue: the tick does not wait for it', async () => {
  const store = await import('./store.js');
  const { createScheduleEngine, SCHEDULES } = await import('./agent/schedules.js');
  const owner = { id: 'u-bg', name: 'Owner', email: 'bg@engosoft.test', role: 'admin', status: 'active' };
  await store.create('users', owner);
  await store.create(SCHEDULES, { id: 's-bg', userId: owner.id, kind: 'report', template: 'sales', text: 'تقرير المبيعات', repeat: { every: 'day', time: '10:00' }, nextAt: '2026-12-20T08:00:00.000Z', nextLocal: '2026-12-20 10:00', cancelledAt: null, runs: 0 });
  await store.create(SCHEDULES, { id: 's-bg-remind', userId: owner.id, kind: 'remind', text: 'اجتماع', repeat: { every: 'day', time: '10:00' }, nextAt: '2026-12-20T08:00:00.000Z', nextLocal: '2026-12-20 10:00', cancelledAt: null, runs: 0 });
  let finish;
  const slowReport = new Promise((resolve) => (finish = resolve));
  const delivered = [];
  const engine = createScheduleEngine({
    background: true,
    deps: {
      now: () => new Date('2026-12-20T08:00:10Z'),
      deliver: async (_user, body) => delivered.push(body),
      runFixed: async () => (await slowReport, { text: 'x', files: [] }),
    },
  });
  const result = await engine.tick();
  assert.equal(result.queued, 1, 'the report is queued');
  assert.equal(result.sent, 1, 'the reminder went at once');
  assert.deepEqual(delivered.map((body) => body.slice(0, 9)), ['⏰ فكرتك: ']);
  finish();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(delivered[1], /^📊 تقرير المبيعات/);
  assert.equal((await store.findOne(SCHEDULES, (item) => item.id === 's-bg')).lastStatus, 'sent');
});
