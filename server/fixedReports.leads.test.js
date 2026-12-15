import test from 'node:test';
import assert from 'node:assert/strict';
// The registry first: leads.js → common.js → tools.js → index.js is a cycle, and
// entering it from index.js is the order the server uses.
import './agent/fixedReports/index.js';
import leads, { compose, rankConverters, distributionAdvice } from './agent/fixedReports/leads.js';
import { cleanReport } from './agent/reportFile.js';

// Shapes copied from live Insights Hub answers (/api/teams agents + totals,
// /api/overview trend, /api/uncalled-leads summary, /api/lost byReasonCanonical), trimmed.
const agent = (key, displayName, cleanLeads, won, lost, uncalledDistributedLeads) => ({
  key: key.toLowerCase(),
  name: key,
  displayName,
  team: 'Aziz Team',
  cleanLeads,
  won,
  lost,
  conversionRate: cleanLeads ? (won / cleanLeads) * 100 : null,
  uncalledDistributedLeads,
});

const monthAgents = [
  agent('Mahmoud Hassan Elsayed Amer', 'Mahmoud Hassan Elsayed', 98, 5, 40, 2),
  agent('Sherif Waleed Ahmed Mohamed', 'Sherif Walid Ahmed', 76, 5, 36, 1),
  agent('Ahmed Ehab Hosny Ahmed', 'Ahmed Ehab Hosny', 78, 0, 18, 3),
  agent('Hessein Mohamed Abdullah', 'Hessein Mohamed Abdullah', 72, 0, 10, 2),
  agent('Sabreen Ibrahim Ali', 'Sabreen Ibrahim Ali', 57, 3, 13, 4),
  agent('Radwa Sameh Salem', 'Radwa Sameh Mohamed', 51, 2, 6, 1),
  agent('Nader Refaat Aziz', 'Nader Refaat Aziz', 5, 1, 0, 0), // 20% from 5 leads: below the floor, and folded
  agent('Administrator', 'Administrator', 1, 0, 1, 0),
  agent('Ahmed Hisham Abdel kader', 'Ahmed Hisham Abdel kader', 0, 0, 0, 0),
];
// Σ cleanLeads = 438, won 16, lost 124, uncontacted 13; 20 more leads have no current owner (all lost, 2 open uncontacted).
const monthTotals = { totalLeads: 458, crmLeads: 330, won: 16, lost: 144, conversionRate: (16 / 458) * 100, lostRate: (144 / 458) * 100 };
const dayAgents = [
  agent('Mahmoud Hassan Elsayed Amer', 'Mahmoud Hassan Elsayed', 3, 0, 0, 1),
  agent('Ahmed Ehab Hosny Ahmed', 'Ahmed Ehab Hosny', 7, 0, 1, 3),
  agent('Sabreen Ibrahim Ali', 'Sabreen Ibrahim Ali', 5, 0, 0, 4),
  agent('Nader Refaat Aziz', 'Nader Refaat Aziz', 1, 0, 0, 0),
];
const dayTotals = { totalLeads: 18, won: 0, lost: 1 };
const trend = [
  { date: '2026-12-01', spend: 202.9, revenue: 1930.6, leads: 100, won: 2 },
  { date: '2026-12-02', spend: 633.4, revenue: 2977.2, leads: 140, won: 2 },
  { date: '2026-12-03', spend: 652.8, revenue: 2470.1, leads: 200, won: 1 },
  { date: '2026-12-04', spend: 392.3, revenue: 0, leads: 18, won: 0 },
];
const uncalled = { assignedLeads: 300, calledByAny: 285, uncalled: 15, uncalledUnconfirmed: 0, severity: { fresh: 9, critical: 2, warning: 4, stable: 0 } };
const lostReasons = [
  { canonicalReasonKey: 'not_interested', canonicalReasonLabelAr: 'غير مهتم', count: 60, share: 41.7 },
  { canonicalReasonKey: 'duplicate', canonicalReasonLabelAr: 'ليد مكرر', count: 40, share: 27.8 },
  { canonicalReasonKey: 'not_reached', canonicalReasonLabelAr: 'لم يتم الوصول للعميل / لا يرد', count: 44, share: 30.5 },
];
const data = { day: '2026-12-04', from: '2026-12-01', monthAgents, monthTotals, dayAgents, dayTotals, trend, uncalled, lostReasons, errors: {} };

const block = (page, type, titlePart) => page.blocks.find((b) => b.type === type && (!titlePart || String(b.title ?? b.text).includes(titlePart)));

test('one picture, accepted by the renderer, with the exact period', () => {
  const { text, pages } = compose(data);
  assert.equal(pages.length, 1);
  const page = cleanReport(pages[0]);
  assert.ok(page.blocks.length <= 12);
  assert.equal(page.blocks.length, pages[0].blocks.length, 'no block dropped by cleanReport');
  assert.match(page.subtitle, /الجمعة 4 ديسمبر 2026/);
  assert.match(page.subtitle, /1–4 ديسمبر/);
  assert.match(text, /أمس 18 ليد/);
  assert.match(text, /الشهر 458/);
  assert.ok(text.split('\n').length <= 4);
});

test('lead volume: yesterday, month, daily average, and no target → the setup line', () => {
  const page = compose(data).pages[0];
  const stats = block(page, 'stats', 'معدل الليدز اليومي');
  const values = stats.items.map((item) => item.value);
  assert.deepEqual(values, ['18', '458', '114.5', 'غير محدد']); // 458 ÷ 4 days
  assert.equal(stats.items[0].change, -84.3); // 18 vs 114.5
  assert.ok(page.blocks.some((b) => b.type === 'note' && b.text === 'الهدف اليومي غير محدد — يتحدد من مساعد'));
  const line = block(page, 'line');
  assert.deepEqual(line.series[0].points.map((p) => p.value), [100, 140, 200, 18]);
  assert.equal(line.series.length, 1);
});

test('an adjustable daily target shows progress and a target line', () => {
  const page = compose(data, { settings: { leads: { dailyTarget: 120 } } }).pages[0];
  const progress = block(page, 'progress');
  assert.deepEqual(progress.items.map((item) => item.value), [15, 95.4]); // 18/120, 114.5/120
  assert.equal(block(page, 'stats', 'معدل').items[3].value, '120');
  assert.equal(block(page, 'line').series[1].points[0].value, 120);
  assert.ok(!page.blocks.some((b) => b.type === 'note' && b.text.startsWith('الهدف اليومي غير محدد')));
});

test('outcome: conversion and lost share on all the month\'s leads, uncontacted from the contact-evidence report', () => {
  const page = compose(data).pages[0];
  const outcome = block(page, 'stats', 'نتيجة ليدز');
  assert.deepEqual(outcome.items.map((item) => item.value), ['16', '3.5%', '31.4%', '15']); // 16/458, 144/458
  const note = page.blocks.find((b) => b.type === 'note' && b.text.startsWith('الخاسرة ='));
  assert.match(note.text, /144 من 458/);
  assert.match(note.text, /منها 40 سببها «مكرر»/);
  assert.match(note.text, /15 من 300/);
  assert.match(note.text, /منها 6 متأخرة \(2 حرجة\)/);
});

test('distribution table: rows sum to the totals, small accounts folded, no-owner row kept', () => {
  const page = compose(data).pages[0];
  const table = block(page, 'table', 'توزيع الليدز على الموظفين');
  assert.deepEqual(table.columns, ['الموظف', 'أمس', 'الشهر', 'مكسوب', 'تحويل', 'خاسر', 'بدون تواصل']);
  const names = table.rows.map((row) => row[0]);
  assert.deepEqual(names.slice(0, 6), ['Mahmoud Hassan Elsayed', 'Ahmed Ehab Hosny', 'Sherif Walid Ahmed', 'Hessein Mohamed Abdullah', 'Sabreen Ibrahim Ali', 'Radwa Sameh Mohamed']);
  assert.ok(!names.includes('Ahmed Hisham Abdel kader'), 'nobody with zero leads');
  const others = table.rows.find((row) => row[0].startsWith('آخرون'));
  assert.deepEqual(others, ['آخرون (2 حساب أقل من 20 ليد)', '1', '6', '1', '16.7%', '1', '0']);
  const unowned = table.rows.find((row) => row[0] === 'بدون مسؤول حالي');
  assert.deepEqual(unowned, ['بدون مسؤول حالي', '2', '20', '0', '0%', '20', '2']);
  const total = table.rows.at(-1);
  assert.deepEqual(total, ['الإجمالي', '18', '458', '16', '3.5%', '144', '15']);
  const body = table.rows.slice(0, -1);
  for (const column of [1, 2, 3, 5, 6]) {
    const sum = body.reduce((acc, row) => acc + Number(row[column].replace(/,/g, '')), 0);
    assert.equal(sum, Number(total[column].replace(/,/g, '')), `column ${table.columns[column]}`);
  }
});

test('strongest and weakest respect the floor and the tie rules', () => {
  const people = monthAgents.map((a) => ({ key: a.key, name: a.displayName, leads: a.cleanLeads, won: a.won }));
  const { eligible, strongest, weakest } = rankConverters(people, { minLeads: 30 });
  assert.equal(eligible.length, 6);
  assert.deepEqual(strongest.map((p) => p.name), ['Sherif Walid Ahmed', 'Sabreen Ibrahim Ali', 'Mahmoud Hassan Elsayed']); // 6.6, 5.3, 5.1
  assert.deepEqual(weakest.map((p) => p.name), ['Ahmed Ehab Hosny', 'Hessein Mohamed Abdullah', 'Radwa Sameh Mohamed']); // 0 of 78 before 0 of 72
  assert.ok(!strongest.some((p) => p.name === 'Nader Refaat Aziz'), '20% from 5 leads stays out');
  const page = compose(data).pages[0];
  const table = block(page, 'table', 'الأقوى والأضعف');
  assert.match(table.title, /30 ليد أو أكثر: 6 موظف/);
  assert.deepEqual(table.rows[0], ['الأقوى 1', 'Sherif Walid Ahmed', '76', '5', '6.6%']);
  assert.deepEqual(table.rows[3], ['الأضعف 1', 'Ahmed Ehab Hosny', '78', '0', '0%']);
  const floor = compose(data, { settings: { leads: { minLeads: 80 } } }).pages[0];
  assert.match(block(floor, 'table', 'الأقوى والأضعف').title, /80 ليد أو أكثر: 1 موظف/);
});

test('distribution advice follows the stated rule and moves whole leads', () => {
  const people = monthAgents.filter((a) => a.cleanLeads >= 30).map((a) => ({ key: a.key, name: a.displayName, leads: a.cleanLeads, won: a.won }));
  const advice = distributionAdvice(people, { days: 4 });
  // R = 15/432 = 3.47%, L = 72; low < 1.74% & > 72 → Ahmed Ehab (78): (78-72)/4*7 = 10.5 → 11 a week.
  assert.equal(Math.round(advice.rate * 100) / 100, 3.47);
  assert.equal(advice.load, 72);
  assert.deepEqual(advice.less.map((p) => [p.name, p.perWeek]), [['Ahmed Ehab Hosny', 11]]);
  // high ≥ 5.21% & < 72 → Sabreen (5.26%) only; Radwa 3.9% is not high enough.
  assert.deepEqual(advice.more.map((p) => [p.name, p.perWeek]), [['Sabreen Ibrahim Ali', 11]]);
  const page = compose(data).pages[0];
  const table = block(page, 'table', 'اقتراح توزيع');
  assert.deepEqual(table.rows, [
    ['Ahmed Ehab Hosny', '0%', '78', 'أقل 11 في الأسبوع'],
    ['Sabreen Ibrahim Ali', '5.3%', '57', 'أكتر 11 في الأسبوع'],
  ]);
  const rule = page.blocks.find((b) => b.type === 'note' && b.text.startsWith('القاعدة'));
  assert.ok(rule.text.length <= 300);
  assert.match(rule.text, /أقل من 1.7%/);
});

test('a source that fails is named, the rest still comes', () => {
  const broken = { ...data, monthAgents: null, monthTotals: null, errors: { month: 'HTTP 502' } };
  const { pages, text } = compose(broken);
  const page = cleanReport(pages[0]);
  assert.ok(!page.blocks.some((b) => b.type === 'table'));
  const note = page.blocks.find((b) => b.type === 'note' && b.text.startsWith('ما قدرتش أقرا'));
  assert.match(note.text, /أداء الموظفين للشهر/);
  assert.equal(block(page, 'stats', 'معدل').items[1].value, '458', 'month total falls back to the daily series');
  assert.match(text, /أداء الموظفين ما اتقراش/);
});

test('a daily series that disagrees with the totals is flagged, not hidden', () => {
  const off = { ...data, trend: trend.map((p, i) => (i === 0 ? { ...p, leads: 101 } : p)) };
  const page = compose(off).pages[0];
  assert.ok(page.blocks.some((b) => b.type === 'note' && b.tone === 'bad' && /459/.test(b.text) && /458/.test(b.text)));
});

test('build reads the month and the day from the right endpoints and uses yesterday in Cairo', async () => {
  const calls = [];
  const answers = {
    'agents': (p) => (p.from === p.to ? dayAgents : monthAgents),
    'totals': (p) => (p.from === p.to ? dayTotals : monthTotals),
    'trend': () => trend,
    'summary': () => uncalled,
    'breakdown.byReasonCanonical': () => lostReasons,
  };
  const call = async (name, args) => {
    calls.push([name, args.endpoint, args.path, args.params]);
    assert.equal(name, 'insights_get');
    return { endpoint: args.endpoint, path: args.path, data: answers[args.path](args.params) };
  };
  // 2026-12-05 00:30 Cairo = 2026-12-04 22:30 UTC → the report is about 4 December.
  const out = await leads.build({ call, now: new Date('2026-12-04T22:30:00Z'), day: null, settings: {} });
  assert.match(out.pages[0].subtitle, /4 ديسمبر/);
  assert.ok(calls.some(([, endpoint, path, params]) => endpoint === '/api/teams' && path === 'agents' && params.from === '2026-12-01' && params.to === '2026-12-04'));
  assert.ok(calls.some(([, endpoint, path, params]) => endpoint === '/api/teams' && path === 'agents' && params.from === '2026-12-04' && params.to === '2026-12-04'));
  assert.ok(calls.some(([, endpoint]) => endpoint === '/api/uncalled-leads'));
  assert.equal(calls.length, 7);
});
