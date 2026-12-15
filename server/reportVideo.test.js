/**
 * Report videos (server/agent/reportVideo): the owner's set reports as a
 * short video (2026-12-15) — drawn from the very pages the pictures print, so
 * every figure is the picture's figure; held back to the pictures whenever a
 * cross-check fails; a different look each day, the same video for the same
 * report and day.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-video-'));
delete process.env.DATABASE_URL;

const { videoHtml, lookFor, countable, THEMES } = await import('./agent/reportVideo/index.js');
const { wantsVideo, videoTemplates, renderVideo } = await import('./agent/reportVideo/render.js');
const { salesChecks } = await import('./agent/fixedReports/sales.js');
const { leadsChecks } = await import('./agent/fixedReports/leads.js');
const { runFixedReportVideo } = await import('./agent/fixedReports/index.js');
const { sendFile } = await import('./chat/files.js');

const pages = [
  {
    title: 'تقرير المبيعات — 14 ديسمبر',
    subtitle: 'الصورة 1 من 2 · اليوم السابق الاثنين 14 ديسمبر 2026',
    summary: ['التحصيل الفعلي بلغ $3,188.', 'قراءتي: المطلوب لباقي الشهر **$2,454** في اليوم.'],
    blocks: [
      { type: 'stats', items: [{ label: 'التحصيل يوم 14 ديسمبر', value: '$3,188' }, { label: 'التحصيل 1–14 ديسمبر', value: '$27,035' }, { label: 'تحقيق تارجت الشهر', value: '22.8%' }, { label: 'صفقات رابحة', value: '31' }] },
      { type: 'progress', title: 'تحقيق التارجت', items: [{ label: 'الشركة', value: 22.8, caption: '$12,290 من $54,000' }, { label: 'وحدة بهاء', value: 31.3 }] },
      { type: 'bars', title: 'الدورات', unit: '$', items: [{ label: 'PMP', value: 6097 }, { label: 'CFM', value: 5806 }] },
      { type: 'line', title: 'التحصيل التراكمي', series: [{ name: 'ديسمبر 2026', points: [{ label: '1', value: 1510 }, { label: '2', value: 3030 }, { label: '3', value: 4560 }] }] },
      { type: 'table', title: 'الدورات الأعلى والأقل', columns: ['الأعلى تحصيلًا', 'التحصيل', 'أوردرات', 'الأقل تحصيلًا', 'التحصيل', 'أوردرات'], rows: [['PMP', '$6,097', '32', 'Arch', '$89', '1']] },
      { type: 'note', tone: 'warning', text: 'فريق نادر عزيز <script>alert(1)</script> أقل تحقيق.' },
      { type: 'note', tone: 'info', text: 'الأساس: التحصيل الفعلي = فواتير مدفوعة بالدولار بتاريخ الدفع.' },
    ],
  },
];

test('every figure of the pictures is in the video, exactly as printed; text is escaped', () => {
  const { html, total, sceneCount } = videoHtml(pages, { name: 'تقرير المبيعات', seed: 'sales:2026-12-14' });
  // Counters end on the printed number: the value and its decimals are in the page.
  assert.match(html, /data-count="3188" data-dec="0"/);
  assert.match(html, /data-count="27035" data-dec="0"/);
  assert.match(html, /data-count="22.8" data-dec="1"/);
  assert.match(html, /\$6,097/, 'the wide table split into two keeps every cell');
  assert.match(html, /Arch/);
  assert.match(html, /<b>\$2,454<\/b>|<b><bdi dir="ltr">\$2,454<\/bdi><\/b>/, '«قراءتي» keeps its bold figure');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'model or source text never becomes markup');
  assert.match(html, /&lt;<bdi dir="ltr">script<\/bdi>&gt;/, 'shown as text');
  assert.match(html, /قبل ما تقرا الأرقام/);
  assert.match(html, /الأساس: التحصيل الفعلي/);
  assert.ok(total > 20 && total < 120, `length ${total}s`);
  assert.ok(sceneCount >= 7);
  assert.match(html, /window\.render = /);
});

test('the same report on the same day is the same video; other days look different', () => {
  const a = videoHtml(pages, { seed: 'sales:2026-12-14' });
  const b = videoHtml(pages, { seed: 'sales:2026-12-14' });
  assert.equal(a.html, b.html);
  const looks = new Set();
  for (let day = 1; day <= 20; day += 1) looks.add(JSON.stringify(lookFor(`sales:2026-12-${String(day).padStart(2, '0')}`)));
  assert.ok(looks.size >= 8, `${looks.size} different looks over 20 days`);
  const themes = new Set([...Array(20).keys()].map((day) => lookFor(`leads:${day}`).theme.name));
  assert.ok(themes.size >= 3, 'the colours change too');
  assert.equal(lookFor('x', 'paper').theme, THEMES.paper);
  // One morning's reports never share a palette.
  const morning = [0, 1, 2, 3].map((slot) => lookFor(`r${slot}:2026-12-15`, null, { day: '2026-12-15', slot }).theme.name);
  assert.equal(new Set(morning).size, 4);
});

test('a printed value counts up and ends exactly as printed', () => {
  assert.deepEqual(countable('$27,035'), { pre: '$', num: 27035, dec: 0, suf: '', grouped: true });
  assert.deepEqual(countable('22.8%'), { pre: '', num: 22.8, dec: 1, suf: '%', grouped: true });
  assert.equal(countable('غير محدد'), null);
  assert.equal(countable('12 من 25'), null, 'two numbers: shown as it is');
});

test('videos are on only for the reports switched on, and only with a renderer', () => {
  assert.equal(wantsVideo('sales', { REPORT_VIDEOS: 'sales,leads', VIDEO_RENDERER_URL: 'http://r:8080' }), true);
  assert.equal(wantsVideo('marketing', { REPORT_VIDEOS: 'sales,leads', VIDEO_RENDERER_URL: 'http://r:8080' }), false);
  assert.equal(wantsVideo('sales', { REPORT_VIDEOS: 'sales' }), false, 'no renderer, no video');
  assert.equal(wantsVideo('mobde3', { REPORT_VIDEOS: 'all', VIDEO_RENDERER_URL: 'http://r:8080' }), true);
  assert.deepEqual([...videoTemplates({})], []);
});

test('the renderer answer must be an MP4', async () => {
  const env = { VIDEO_RENDERER_URL: 'http://r:8080', VIDEO_RENDERER_TOKEN: 'k' };
  let sent = null;
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(2000)]);
  const bytes = await renderVideo('<html>window.render</html>', { env, fetchImpl: async (url, init) => ((sent = { url, init }), new Response(mp4)) });
  assert.equal(bytes.length, mp4.length);
  assert.equal(sent.url, 'http://r:8080/render');
  assert.equal(sent.init.headers.Authorization, 'Bearer k');
  await assert.rejects(renderVideo('x', { env, fetchImpl: async () => new Response('<html>oops</html>') }), /not an MP4/);
  await assert.rejects(renderVideo('x', { env, fetchImpl: async () => new Response('busy', { status: 503 }) }), /HTTP 503/);
});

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

/* ── the video run ─────────────────────────────────────────────────── */

const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(100)]);
const user = { id: 'u-taha', name: 'Taha', role: 'admin' };

test('all checks pass → one video; a failed check or a failed render → the pictures, saying why', async () => {
  // The sales template reads through `call`; answer it from the fixture above, all adding up.
  const data = salesData();
  const call = async (_tool, { endpoint, params, path: at }) => {
    if (endpoint === '/api/accounting' && at === 'totals') return { data: params.from === params.to ? data.totals.day : params.from === '2026-12-01' ? data.totals.mtd : { revenue: 500, orders: 4 } };
    if (endpoint === '/api/accounting' && at === 'byDay') return { data: params.from === '2026-12-01' ? data.byDay.mtd : [{ date: params.to, revenue: 500 }] };
    if (endpoint === '/api/teams') return { data: data.targetUnits };
    if (endpoint === '/api/courses') return { data: data.courses };
    return { data: null };
  };
  const rendered = [];
  const deps = { call, settings: {}, render: async () => Buffer.from('png'), renderVideo: async (html) => (rendered.push(html), mp4) };
  const now = new Date('2026-12-15T08:00:00Z');
  const ok = await runFixedReportVideo('sales', { user, now, deps });
  assert.equal(ok.video, true, JSON.stringify(ok.failed ?? ok.videoError));
  assert.equal(ok.files.length, 1);
  assert.equal(ok.files[0].mime, 'video/mp4');
  assert.match(ok.files[0].name, /^تقرير المبيعات\.mp4$/);
  assert.match(rendered[0], /تقرير المبيعات/);

  const broken = await runFixedReportVideo('sales', { user, now, deps: { ...deps, call: async (tool, args) => (args.endpoint === '/api/courses' ? { data: [{ revenue: 1 }] } : call(tool, args)) } });
  assert.equal(broken.video, false);
  assert.deepEqual(broken.failed.map((check) => check.id), ['courses_add_up']);
  assert.ok(broken.files.every((file) => file.mime === 'image/png') && broken.files.length === 2, 'the two pictures still go');

  const noRender = await runFixedReportVideo('sales', { user, now, deps: { ...deps, renderVideo: async () => { throw new Error('renderer down'); } } });
  assert.equal(noRender.video, false);
  assert.equal(noRender.videoError, 'renderer down');
  assert.equal(noRender.files.length, 2);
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
  let answer = { held: true, video: false, files: [], text: 'الداشبورد ما ردّش', failed: [{ id: 'source_down', detail: 'الداشبورد ما ردّش' }] };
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
  answer = { video: true, files: [{ name: 'تقرير التسويق اليومي.mp4', mime: 'video/mp4', bytes: Buffer.from('x') }], text: 'تقرير التسويق' };
  await engine.tick();
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].body, /^🎬 تقرير التسويق اليومي/);
  stored = await store.findOne(SCHEDULES, (item) => item.id === 's-hold');
  assert.equal(stored.nextLocal, '2026-12-17 10:30');
  assert.equal(stored.lastStatus, 'sent');

  // Down all morning: three tries, then it stops for the day without sending anything.
  await store.getStore().then((s) => s.update(SCHEDULES, 's-hold', { nextAt: '2026-12-17T08:30:00.000Z', nextLocal: '2026-12-17 10:30' }));
  answer = { held: true, video: false, files: [], failed: [{ id: 'source_down', detail: 'x' }] };
  for (let i = 0; i < 4; i += 1) {
    stored = await store.findOne(SCHEDULES, (item) => item.id === 's-hold');
    clock = new Date(Date.parse(stored.nextAt) + 1000);
    await engine.tick();
  }
  stored = await store.findOne(SCHEDULES, (item) => item.id === 's-hold');
  assert.equal(delivered.length, 1, 'still nothing more reached the owner');
  assert.equal(stored.nextLocal, '2026-12-18 10:30', 'back to its usual time tomorrow');
});

test('in production a set report runs on its own queue: the tick does not wait for a video', async () => {
  const store = await import('./store.js');
  const { createScheduleEngine, SCHEDULES } = await import('./agent/schedules.js');
  const owner = { id: 'u-bg', name: 'Owner', email: 'bg@engosoft.test', role: 'admin', status: 'active' };
  await store.create('users', owner);
  await store.create(SCHEDULES, { id: 's-bg', userId: owner.id, kind: 'report', template: 'sales', text: 'تقرير المبيعات', repeat: { every: 'day', time: '10:00' }, nextAt: '2026-12-20T08:00:00.000Z', nextLocal: '2026-12-20 10:00', cancelledAt: null, runs: 0 });
  await store.create(SCHEDULES, { id: 's-bg-remind', userId: owner.id, kind: 'remind', text: 'اجتماع', repeat: { every: 'day', time: '10:00' }, nextAt: '2026-12-20T08:00:00.000Z', nextLocal: '2026-12-20 10:00', cancelledAt: null, runs: 0 });
  let finish;
  const slowVideo = new Promise((resolve) => (finish = resolve));
  const delivered = [];
  const engine = createScheduleEngine({
    background: true,
    deps: {
      now: () => new Date('2026-12-20T08:00:10Z'),
      deliver: async (_user, body) => delivered.push(body),
      runFixed: async () => (await slowVideo, { video: true, text: 'x', files: [] }),
    },
  });
  const result = await engine.tick();
  assert.equal(result.queued, 1, 'the video is queued');
  assert.equal(result.sent, 1, 'the reminder went at once');
  assert.deepEqual(delivered.map((body) => body.slice(0, 9)), ['⏰ فكرتك: ']);
  finish();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(delivered[1], /^🎬 تقرير المبيعات/);
  assert.equal((await store.findOne(SCHEDULES, (item) => item.id === 's-bg')).lastStatus, 'sent');
});
