/**
 * The marketing report (agent/fixedReports/marketing.js), rebuilt on the
 * owner's reference video (2026-12-16): the month so far against the same days
 * of last month, the media plan, per-course leads and conversion, the courses
 * that need someone, and its cross-checks. The fixture keeps the shape of the
 * hub's real answers (/api/overview, /api/media-plan); every figure in it is
 * made up (three days, a few courses), and they add up as real ones must.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

// The registry first: common.js → tools.js → the registry would otherwise
// reach marketing.js while it is still loading.
await import('./agent/fixedReports/index.js');
const { default: marketing, compose, courseRows, findings, topFindings, marketingChecks, marketingPeriods, windowFigures, planFigures, courseKey, DEFAULTS } = await import('./agent/fixedReports/marketing.js');
const { cleanReport } = await import('./agent/reportFile.js');

const course = (name, leads, won, spend) => ({ course: name, leads, won, spend, crmCpl: leads ? spend / leads : null, revenue: 0 });

/** An /api/overview answer whose days add up to its totals. */
function overview({ from, days, courses, extra = {}, prevRange = null }) {
  const sum = (key) => days.reduce((total, day) => total + day[key], 0);
  const spend = sum('spend');
  return {
    totals: {
      spend,
      spendByPlatform: { meta: spend - 100, tiktok: 60, google: 40, snapchat: 0, chatgpt: 0 },
      platformLeads: extra.platformLeads ?? 100,
      totalLeads: sum('leads'),
      won: sum('won'),
      lost: extra.lost ?? 0,
      revenue: sum('revenue'),
      accountingRevenue: sum('revenue'),
      orders: extra.orders ?? 10,
    },
    trend: days.map((day, i) => ({ date: `${from.slice(0, 8)}${String(Number(from.slice(8)) + i).padStart(2, '0')}`, ...day })),
    courseSales: courses,
    prevRange,
    prevComparable: true,
    spendCoverage: { complete: true },
  };
}

const DEC = () =>
  overview({
    from: '2026-12-01',
    days: [
      { spend: 1000, leads: 200, won: 6, revenue: 5000 },
      { spend: 1500, leads: 300, won: 5, revenue: 5000 },
      { spend: 1500.5, leads: 300, won: 5, revenue: 4000 },
    ],
    courses: [course('Auto', 180, 2, 300), course('PMP', 160, 4, 700), course('CFM', 130, 3, 900), course('Interior', 110, 2, 1200), course('BIM', 90, 2, 500), course('CMRP', 80, 2, 350), course('Mech', 15, 1, 30), course('Elec', 10, 0, 20)],
    extra: { platformLeads: 600, lost: 300, orders: 50 },
    prevRange: { from: '2026-11-01', to: '2026-11-03' },
  });
const NOV = () =>
  overview({
    from: '2026-11-01',
    days: [
      { spend: 1500, leads: 220, won: 15, revenue: 7000 },
      { spend: 1500, leads: 230, won: 15, revenue: 7000 },
      { spend: 1700, leads: 250, won: 12, revenue: 6000 },
    ],
    courses: [course('Interior', 160, 12, 1300), course('CFM', 90, 6, 800), course('PMP', 110, 13, 900), course('Auto', 100, 2, 300), course('BIM', 80, 3, 400), course('CMRP', 80, 3, 450)],
    extra: { platformLeads: 560, lost: 450, orders: 70 },
  });
// The report day read alone: CFM spent $100 for 4 leads — $25 a lead against a plan of $10.
const DAY = () => overview({ from: '2026-12-03', days: [{ spend: 1500.5, leads: 300, won: 5, revenue: 4000 }], courses: [course('CFM', 4, 0, 100), course('Auto', 20, 0, 20)] });
const PLAN = () => ({
  plan: {
    month: '2026-12',
    status: 'approved',
    totalMarketingBudgetUsd: 12000,
    leadTarget: 3240,
    courses: [
      { key: 'cfm', label: 'CFM', targetLeads: 540, targetCpl: 10 },
      { key: 'pmp', label: 'PMP', targetLeads: 500, targetCpl: 7 },
      { key: 'interior', label: 'Décor (Interior)', targetLeads: 600, targetCpl: 6 },
      { key: 'automotive', label: 'Automotive', targetLeads: 600, targetCpl: 2 },
    ],
  },
});

// The report day is the 3rd here (three days of fixture), so the month gone is 3/31.
const fixture = () => ({ day: '2026-12-03', cutAt: new Date('2026-12-04T07:03:00Z'), mtd: DEC(), prev: NOV(), today: DAY(), plan: PLAN() });

test('periods: 1 → the day, against 1 → the same day last month (clamped to its length)', () => {
  assert.deepEqual(marketingPeriods('2026-12-14'), { day: { from: '2026-12-14', to: '2026-12-14' }, mtd: { from: '2026-12-01', to: '2026-12-14' }, prev: { from: '2026-11-01', to: '2026-11-14' } });
  assert.deepEqual(marketingPeriods('2026-03-31').prev, { from: '2026-02-01', to: '2026-02-28' });
});

const blockOf = (out, title) => out.pages[0].blocks.find((block) => block.title === title);
const noteOf = (out, pattern) => out.pages[0].blocks.find((block) => block.type === 'note' && pattern.test(block.text))?.text;

test('the headline figures are the hub\'s own, compared with the same days last month', () => {
  const out = compose(fixture());
  const stats = out.pages[0].blocks.find((block) => block.type === 'stats');
  const stat = (label) => stats.items.find((item) => item.label === label);
  const rounded = (label) => Number(stat(label).change.toFixed(1));
  assert.equal(stat('الصرف الإعلاني').value, '$4,001');
  assert.equal(rounded('الصرف الإعلاني'), -14.9);
  assert.equal(stat('ليدز CRM').value, '800');
  assert.equal(rounded('ليدز CRM'), 14.3);
  assert.equal(rounded('ليدز المنصات'), 7.1);
  assert.equal(stat('معدل التحويل').value, '2%');
  assert.equal(stat('المحصّل').value, '$14,000');
  assert.equal(rounded('المحصّل'), -30);
  assert.equal(stat('التحصيل ÷ الصرف').value, '3.5×');
  assert.equal(stat('Lost من اللي اتقفل').value, '95%');
  assert.match(out.pages[0].subtitle, /الأرقام مقطوعة 4 ديسمبر · 09:03/);
  assert.match(out.text, /صرف \$4,001 \(-14\.9%\)، 800 ليد \(\+14\.3%\)، تحويل 2% مقابل 6%، محصّل \$14,000 \(-30%\)/);
});

test('the media plan: share spent against the month gone, and what is left per day', () => {
  // 4,000.5 of 12,000 = 33%; 3 of 31 days = 10%; 7,999.5 left over 28 days = 286 a day.
  assert.equal(noteOf(compose(fixture()), /^صرفنا/), 'صرفنا 33% من خطة الشهر (12,000) والشهر عدّى 10%، وباقي 8,000 على 28 يوم = 286 كل يوم.');
  const noPlan = compose({ ...fixture(), plan: null });
  assert.equal(noteOf(noPlan, /^صرفنا/), undefined);
  assert.ok(noteOf(noPlan, /خطة الميديا للشهر ما اتقرتش/));
});

test('course rows add up to every lead and won deal: what is not shown is «باقي الكورسات»', () => {
  const now = windowFigures(DEC());
  const rows = courseRows(now, windowFigures(NOV()), 7);
  assert.deepEqual(rows.map((row) => row.name), ['Auto', 'PMP', 'CFM', 'Interior', 'BIM', 'CMRP', 'Mech', 'باقي الكورسات']);
  assert.equal(rows.reduce((total, row) => total + row.leads, 0), now.leads);
  assert.equal(rows.reduce((total, row) => total + row.won, 0), now.won);
  assert.equal(rows.at(-1).leads, 800 - 765);
  assert.equal(rows[1].prev.won, 13, 'last month is matched by course');
  const table = blockOf(compose(fixture()), 'الكورسات · من 1 إلى 3 ديسمبر');
  assert.equal(table.rows.length, rows.length);
  assert.deepEqual(table.rows[1], ['PMP', '160', '4', '2.5%', '11.8%']);
});

test('the plan\'s names match the hub\'s: Automotive = Auto, Décor (Interior) = Interior', () => {
  assert.equal(courseKey('Automotive'), 'auto');
  assert.equal(courseKey('Décor (Interior)'), 'interior');
  assert.equal(planFigures(PLAN()).courses.get('auto').targetCpl, 2);
});

test('interventions: today\'s spike comes first, one card per course, each with its figures', () => {
  const f = fixture();
  const all = findings({ day: f.day, now: windowFigures(f.mtd), prev: windowFigures(f.prev), today: windowFigures(f.today), plan: planFigures(f.plan) });
  assert.equal(all[0].rule, 'spike');
  assert.equal(all[0].course, 'CFM');
  assert.equal(all[0].lines[0], '25 دولار لليد يوم 3 · 4 ليدز بـ100');
  assert.ok(all.some((item) => item.rule === 'costly' && item.course === 'Interior'), 'Interior: 10.91 a lead against a plan of 6');
  assert.ok(all.some((item) => item.rule === 'lowConv' && item.course === 'PMP'), 'PMP: 2.5% against 11.8% last month');
  const cards = topFindings(all, 3);
  assert.equal(new Set(cards.map((item) => item.course)).size, 3);
  const table = blockOf(compose(f), 'محتاج تدخل');
  assert.equal(table.rows.length, 3);
  assert.deepEqual(table.rows[0].slice(0, 3), ['CFM', 'تكلفة الليد قافزة', '25 دولار لليد يوم 3 · 4 ليدز بـ100']);
  assert.equal(table.rows[0].at(-1), 'راجع الكرياتيف والاستهداف', 'each with its step');
});

test('rules are adjustable: a looser spike rule drops the CFM card', () => {
  const out = compose(fixture(), { spikeMultiple: 3 });
  assert.ok(!blockOf(out, 'محتاج تدخل').rows.some((row) => row[1] === 'تكلفة الليد قافزة'));
});

test('checks: all pass on figures that agree, and each disagreement is caught', () => {
  const f = fixture();
  const out = compose(f);
  assert.ok(out.checks.length >= 15);
  assert.deepEqual(out.checks.filter((check) => !check.ok), []);
  const failing = (data) => compose(data).checks.filter((check) => !check.ok).map((check) => check.id);

  const offDays = fixture();
  offDays.mtd.trend[1].leads += 1;
  assert.deepEqual(failing(offDays), ['الشهر:leadDays']);

  const offPlatforms = fixture();
  offPlatforms.prev.totals.spendByPlatform.meta += 5;
  assert.deepEqual(failing(offPlatforms), ['الشهر اللي فات:platforms']);

  const offDay = fixture();
  offDay.today.totals.spend += 1;
  offDay.today.trend[0].spend += 1;
  assert.deepEqual(failing(offDay), ['day:spend']);

  const offWindow = fixture();
  offWindow.mtd.prevRange = { from: '2026-11-01', to: '2026-11-04' };
  assert.deepEqual(failing(offWindow), ['mtd:prevRange']);

  const tooManyWon = fixture();
  tooManyWon.mtd.courseSales.push(course('Arch', 0, 9, 0));
  assert.deepEqual(failing(tooManyWon), ['الشهر:courses']);
});

test('a missing source is said in words that hold the report back, never a zero', () => {
  const noPrev = compose({ ...fixture(), prev: null, errors: { prev: 'HTTP 502' } });
  assert.ok(noPrev.pages[0].blocks.some((block) => block.type === 'note' && /ما اتقرتش: HTTP 502/.test(block.text)));
  assert.ok(noPrev.checks.some((check) => !check.ok));
  const nothing = compose({ day: '2026-12-14', mtd: null, errors: { mtd: 'timeout' } });
  assert.match(nothing.text, /الداشبورد ما ردّش/);
  cleanReport(nothing.pages[0]);
});

test('the picture page passes cleanReport untouched', () => {
  const page = compose(fixture()).pages[0];
  const clean = cleanReport(page);
  assert.equal(clean.blocks.length, page.blocks.length);
  for (const [i, block] of page.blocks.entries()) {
    if (block.type === 'note') assert.equal(clean.blocks[i].text, block.text);
    if (block.type === 'table') assert.deepEqual(clean.blocks[i].rows, block.rows);
  }
});

test('build: four reads for the report day, yesterday on Cairo\'s calendar', async () => {
  const calls = [];
  const f = fixture();
  const call = async (name, args) => {
    calls.push([args.endpoint, JSON.stringify(args.params)]);
    if (args.endpoint === '/api/media-plan') return { httpStatus: 200, data: f.plan };
    const { from, to } = args.params;
    return { httpStatus: 200, data: from === to ? f.today : from.slice(5, 7) === '12' ? f.mtd : f.prev };
  };
  const out = await marketing.build({ call, now: new Date('2026-12-03T22:30:00Z'), settings: {} });
  assert.deepEqual(calls.sort(), [
    ['/api/media-plan', '{"month":"2026-12"}'],
    ['/api/overview', '{"from":"2026-11-01","to":"2026-11-03"}'],
    ['/api/overview', '{"from":"2026-12-01","to":"2026-12-03"}'],
    ['/api/overview', '{"from":"2026-12-03","to":"2026-12-03"}'],
  ]);
  assert.deepEqual(out.checks.filter((check) => !check.ok), []);
  assert.equal(DEFAULTS.courseRows, 7);
});
