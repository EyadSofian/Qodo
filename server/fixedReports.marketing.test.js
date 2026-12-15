/**
 * The daily marketing report (agent/fixedReports/marketing.js): one picture
 * from the Insights Hub's /api/overview and /api/campaigns. The fixture keeps
 * the shape of the real answers for 14 December 2026, trimmed to a few rows.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

// The registry first: common.js → tools.js → the registry would otherwise
// reach marketing.js while it is still loading.
await import('./agent/fixedReports/index.js');
const { default: marketing, compose, dayCampaigns, platformTotals, platformVerdicts, bestCampaigns, interventions, campaignsText, DEFAULTS } = await import('./agent/fixedReports/marketing.js');
const { cleanReport } = await import('./agent/reportFile.js');
const { change, usd } = await import('./agent/fixedReports/common.js');

const row = (name, platform, course, objective, spend, crmLeads, revenue, extra = {}) => ({
  spendDateMin: '2026-12-14',
  spendDateMax: '2026-12-14',
  key: `id:${name}`,
  name,
  campaignKey: `id:${name}`,
  campaignName: name,
  platforms: platform ? [platform] : [],
  course,
  courseInferred: Boolean(course),
  objective,
  spend,
  platformLeads: platform ? crmLeads : null,
  crmLeads,
  won: 0,
  revenue,
  invoices: revenue > 0 ? 1 : 0,
  cpl: null,
  roas: spend ? revenue / spend : null,
  ...extra,
});

const ROWS = [
  row('PMP-4/11/26-sayed', 'meta', 'PMP', 'leads', 67, 8, 0),
  row('INTERIOR-6/12/26-sayed-saudi', 'meta', 'Interior', 'leads', 59.61, 6, 0),
  row('CFM-8/12/26-SAYED', 'meta', 'CFM', 'leads', 48.06, 3, 0),
  row('cfm-2/12/26-sayed-saudi', 'meta', 'CFM', 'leads', 34.33, 0, 0),
  row('cfm-17/11/26-sayed-youtube', 'google', 'CFM', 'leads', 20.33, 1, 0),
  row('mech-14/12/26-Purchase', 'google', 'Mech', 'traffic', 20.01, 0, 0),
  row('bim - Kuwit - SH - 12/12/26', 'meta', 'BIM', 'leads', 19.82, 6, 0),
  row('INTERIOR-3/12/26- sayed-off', 'tiktok', 'Interior', 'leads', 17.72, 2, 0),
  row('Lead automotive - آراء متدربين - 7/12/26 - SH Test New Creative', 'tiktok', 'Auto', 'leads', 15.37, 18, 0),
  row('Automotive - Riyadh - 4/7/26 - CBO - sh', 'meta', 'Auto', 'leads', 5.54, 2, 507.3),
  row('Con - Sa - 12/11/26', 'meta', 'Web', 'website_conversion', 0, 0, 0),
  row('CFM-DEC-ORGANIC', null, null, 'leads', 0, 0, 454),
  row('INTERIOR-21/11/25- sayed', null, null, 'leads', 0, 0, 534.05),
];

const LIFETIME = {
  'id:PMP-4/11/26-sayed': { spend: 2703.54, revenue: 4699.72, firstSpendDate: '2026-11-04' },
  'id:INTERIOR-6/12/26-sayed-saudi': { spend: 682.26, revenue: 480.67, firstSpendDate: '2026-12-06' },
  'id:CFM-8/12/26-SAYED': { spend: 481.01, revenue: 0, firstSpendDate: '2026-12-08' },
  'id:cfm-2/12/26-sayed-saudi': { spend: 535.08, revenue: 1121.51, firstSpendDate: '2026-12-02' },
  'id:cfm-17/11/26-sayed-youtube': { spend: 553.2, revenue: 0, firstSpendDate: '2026-11-17' },
};

const SPEND = 307.79; // the ad rows above
const totals = (over = {}) => ({
  spend: SPEND,
  spendByPlatform: { meta: 234.36, tiktok: 33.09, google: 40.34, snapchat: 0 },
  impressions: 96530,
  clicksAll: 948,
  cpc: SPEND / 948,
  platformLeads: 46,
  crmLeads: 50,
  totalLeads: 58,
  won: 1,
  cpl: SPEND / 46,
  revenue: 2400,
  accountingRevenue: 2400,
  attributedRevenue: 507.3,
  attributedRoas: 507.3 / SPEND,
  roas: 2400 / SPEND,
  ...over,
});

const fixture = () => ({
  day: '2026-12-14',
  prevDay: '2026-12-13',
  overview: { totals: totals(), spendCoverage: { complete: true }, fetchErrors: [] },
  previous: { totals: totals({ spend: 350, impressions: 120000, clicksAll: 1100, cpc: 350 / 1100, platformLeads: 60, totalLeads: 80, won: 1, cpl: 350 / 60, accountingRevenue: 1000, attributedRevenue: 250, attributedRoas: 250 / 350, roas: 1000 / 350 }) },
  campaigns: { rows: ROWS, activity: { lifetime: LIFETIME } },
});

const tableNamed = (page, title) => page.blocks.find((block) => block.type === 'table' && block.title.startsWith(title));

test('every page passes cleanReport untouched: ≤12 blocks, no cell or note clipped', () => {
  const { pages, text } = compose(fixture());
  assert.equal(pages.length, 1);
  const page = pages[0];
  const clean = cleanReport(page);
  assert.ok(page.blocks.length <= 12);
  assert.equal(clean.blocks.length, page.blocks.length);
  for (const block of page.blocks) {
    if (block.type === 'table') {
      assert.ok(block.columns.length <= 7);
      for (const cells of block.rows) for (const cell of cells) assert.ok(String(cell).length <= 60, `cell too long: ${cell}`);
    }
    if (block.type === 'note') assert.ok(block.text.length <= 300, `note too long: ${block.text.length}`);
    if (block.type === 'stats') assert.ok(block.items.length <= 8);
  }
  const lines = text.split('\n');
  assert.ok(lines.length >= 2 && lines.length <= 4);
  assert.match(text, /قراءتي/);
});

test('the period: one Cairo day, compared with the day before', () => {
  const page = compose(fixture()).pages[0];
  assert.equal(page.title, 'تقرير التسويق اليومي — 14 ديسمبر');
  assert.match(page.subtitle, /الاثنين 14 ديسمبر 2026/);
  assert.match(page.subtitle, /المقارنة بيوم 13 ديسمبر/);
  assert.match(page.blocks[0].title, /مقارنة بيوم 13 ديسمبر/);
});

test('headline figures are the overview\'s own, with the change against the day before', () => {
  const page = compose(fixture()).pages[0];
  const [ads, money] = page.blocks;
  const item = (block, label) => block.items.find((entry) => entry.label.startsWith(label));
  assert.equal(item(ads, 'الصرف الإعلاني').value, usd(SPEND));
  assert.equal(item(ads, 'الصرف الإعلاني').change, change(SPEND, 350));
  assert.equal(item(ads, 'ليدز CRM').value, '58');
  assert.equal(item(ads, 'ليدز CRM').change, change(58, 80));
  assert.equal(item(ads, 'ليدز المنصات').value, '46');
  // Cost figures carry the day before in the label (an up arrow would read as good).
  assert.equal(item(ads, 'تكلفة ليد المنصة').label, `تكلفة ليد المنصة · قبله ${usd(350 / 60)}`);
  assert.equal(item(ads, 'تكلفة ليد المنصة').change, undefined);
  assert.equal(item(money, 'التحصيل الفعلي').value, '$2,400');
  assert.equal(item(money, 'التحصيل الفعلي').change, 140);
  assert.equal(item(money, 'إيراد الحملات').value, '$507');
  assert.equal(item(money, 'ROAS الحملات').value, '1.65×');
});

test('spend vs revenue per campaign: largest spend first, totals equal the dashboard\'s attributed revenue', () => {
  const page = compose(fixture()).pages[0];
  const table = tableNamed(page, 'صرف كل حملة');
  assert.deepEqual(table.columns, ['الحملة', 'الكورس', 'الصرف', 'ليدز CRM', 'الإيراد', 'ROAS']);
  assert.deepEqual(table.rows.slice(0, 3).map((r) => r[0]), ['PMP-4/11/26-sayed', 'INTERIOR-6/12/26-sayed-saudi', 'CFM-8/12/26-SAYED']);
  // 10 ad campaigns with spend (the zero-spend Web row and the CRM-only tags are left out) → 8 shown + «+2».
  assert.deepEqual(table.rows.at(-2), ['+2 حملة أخرى', '', '$20.91', '20', '$507', '24.26']);
  assert.deepEqual(table.rows.at(-1), ['الإجمالي (10 حملات صرفت)', '', usd(SPEND), '46', '$507', '1.65']);
  const { ads, otherRevenue } = dayCampaigns(fixture().campaigns);
  assert.equal(ads.length, 10);
  assert.equal(Math.round(ads.reduce((s, ad) => s + ad.spend, 0) * 100) / 100, SPEND);
  assert.equal(ads.reduce((s, ad) => s + ad.revenue, 0), 507.3);
  assert.equal(otherRevenue, 454 + 534.05);
});

test('fewer rows when asked: the cut rows are summed into «+N حملة أخرى»', () => {
  const table = tableNamed(compose(fixture(), { campaignRows: 3 }).pages[0], 'صرف كل حملة');
  assert.equal(table.rows.length, 5);
  assert.equal(table.rows[3][0], '+7 حملة أخرى');
  assert.equal(table.rows[3][2], usd(SPEND - 67 - 59.61 - 48.06));
});

test('best course-linked campaigns: attributed revenue first, then the cheapest CRM lead (≥3 leads)', () => {
  const { ads } = dayCampaigns(fixture().campaigns);
  assert.deepEqual(bestCampaigns(ads).map((ad) => ad.name), [
    'Automotive - Riyadh - 4/7/26 - CBO - sh',
    'Lead automotive - آراء متدربين - 7/12/26 - SH Test New Creative',
    'bim - Kuwit - SH - 12/12/26',
  ]);
  const table = tableNamed(compose(fixture()).pages[0], 'أفضل الحملات');
  assert.deepEqual(table.rows[0], ['1', 'Automotive - Riyadh - 4/7/26…', 'Auto', 'إيراد $507 من صرف $5.54 (ROAS 91.57)']);
  assert.equal(table.rows[1][3], '18 ليد CRM بـ $0.85 لليد');
});

test('platforms: totals per platform, best and worst by cost per CRM lead and by ROAS', () => {
  const { ads } = dayCampaigns(fixture().campaigns);
  const platforms = platformTotals(ads);
  assert.deepEqual(platforms.map((p) => [p.platform, Math.round(p.spend * 100) / 100, p.leads, p.revenue]), [
    ['meta', 234.36, 25, 507.3],
    ['google', 40.34, 1, 0],
    ['tiktok', 33.09, 20, 0],
  ]);
  const verdicts = platformVerdicts(platforms);
  assert.equal(verdicts.bestLeads.platform, 'tiktok');
  assert.deepEqual(verdicts.worstLeads.map((p) => p.platform), ['google']);
  assert.equal(verdicts.bestReturn.platform, 'meta');
  assert.deepEqual(verdicts.worstReturn.map((p) => p.platform).sort(), ['google', 'tiktok']);
  const note = compose(fixture()).pages[0].blocks.find((block) => block.type === 'note' && block.text.startsWith('الأفضل في الليدز'));
  assert.equal(note.text, 'الأفضل في الليدز: TikTok (ليد بـ $1.65) · الأضعف: Google (ليد بـ $40.34) · الأفضل في العائد: Meta (ROAS 2.16) · الأضعف: Google وTikTok (ROAS 0).');
});

test('interventions: each rule, with its reason; traffic campaigns and small spends are not judged on leads', () => {
  const { ads } = dayCampaigns(fixture().campaigns);
  const flagged = interventions(ads, platformTotals(ads));
  assert.deepEqual(
    flagged.map((ad) => [ad.name, ad.reasons.map((r) => r.rule)]),
    [
      ['INTERIOR-6/12/26-sayed-saudi', ['weakRoas']],
      ['CFM-8/12/26-SAYED', ['neverSold']],
      ['cfm-2/12/26-sayed-saudi', ['noLeads']],
      ['cfm-17/11/26-sayed-youtube', ['neverSold']],
      ['INTERIOR-3/12/26- sayed-off', ['costly']],
    ],
  );
  assert.equal(flagged[4].reasons[0].text, 'ليد بـ $8.86 = 5.4 ضعف متوسط TikTok');
  assert.equal(flagged[1].reasons[0].text, '$481 على عمرها بلا بيع');
  assert.equal(flagged[0].reasons[0].text, 'ROAS عمرها 0.7 ($682)');
  // A higher floor leaves only the campaigns that spent that much in the day.
  assert.deepEqual(interventions(ads, platformTotals(ads), { ...DEFAULTS, minSpend: 50 }).map((ad) => ad.name), ['INTERIOR-6/12/26-sayed-saudi']);
  const page = compose(fixture()).pages[0];
  assert.equal(tableNamed(page, 'حملات محتاجة تدخل').title, 'حملات محتاجة تدخل (5)');
  assert.ok(page.blocks.some((block) => block.type === 'note' && block.text.startsWith('قواعد التدخل')));
  assert.match(compose(fixture()).text, /قراءتي: 5 حملات محتاجة تدخل صرفت \$180 في اليوم \(58% من الصرف\) — أكبرها INTERIOR-6\/12\/26-sayed-saudi/);
});

test('the revenue outside campaign ROAS is explained, split by its source', () => {
  const note = compose(fixture()).pages[0].blocks.find((block) => block.type === 'note' && block.text.startsWith('باقي التحصيل'));
  assert.equal(note.text, 'باقي التحصيل $1,893 مش داخل في ROAS الحملات: $988 من ليدز حملات ما صرفتش في اليوم (قديمة أو أورجانيك) و$905 من غير حملة.');
});

test('one source down: the rest still goes out, with a note naming what could not be read', () => {
  const noCampaigns = compose({ ...fixture(), campaigns: null, errors: { campaigns: 'timeout' } }).pages[0];
  assert.equal(noCampaigns.blocks[0].type, 'note');
  assert.match(noCampaigns.blocks[0].text, /صفحة الحملات ما اتقريتش: timeout/);
  assert.ok(noCampaigns.blocks.some((block) => block.type === 'stats'));
  assert.ok(!noCampaigns.blocks.some((block) => block.type === 'table'));
  cleanReport(noCampaigns);

  const noOverview = compose({ ...fixture(), overview: null, previous: null, errors: { overview: 'HTTP 502' } });
  assert.match(noOverview.pages[0].blocks[0].text, /الإجماليات .* ما اتقريتش: HTTP 502/);
  assert.ok(tableNamed(noOverview.pages[0], 'صرف كل حملة'));
  assert.ok(!noOverview.pages[0].blocks.some((block) => block.type === 'stats'));
  cleanReport(noOverview.pages[0]);

  const noPrevious = compose({ ...fixture(), previous: null }).pages[0];
  assert.ok(noPrevious.blocks.some((block) => block.type === 'note' && /أرقام يوم 13 ديسمبر ما اتقريتش/.test(block.text)));
  assert.equal(noPrevious.blocks.find((block) => block.type === 'stats').items[0].change, undefined);

  const nothing = compose({ day: '2026-12-14', prevDay: '2026-12-13', overview: null, previous: null, campaigns: null, errors: {} });
  cleanReport(nothing.pages[0]);
  assert.match(nothing.text, /الداشبورد ما ردّش/);
});

test('build: yesterday on Cairo\'s calendar, three reads, settings.marketing applied', async () => {
  const calls = [];
  const call = async (name, args) => {
    calls.push([name, args.endpoint, args.params.from, args.params.to]);
    const f = fixture();
    if (args.endpoint === '/api/campaigns') return { endpoint: args.endpoint, httpStatus: 200, kind: 'object', data: f.campaigns };
    return { endpoint: args.endpoint, httpStatus: 200, kind: 'object', data: args.params.from === '2026-12-14' ? f.overview : f.previous };
  };
  // 00:30 on 15 December in Cairo is still 14 December in UTC: the report is about the 14th.
  const out = await marketing.build({ call, now: new Date('2026-12-14T22:30:00Z'), day: null, settings: { marketing: { minSpend: 50 }, leads: { dailyTarget: 9 } } });
  assert.deepEqual(calls.sort(), [
    ['insights_get', '/api/campaigns', '2026-12-14', '2026-12-14'],
    ['insights_get', '/api/overview', '2026-12-13', '2026-12-13'],
    ['insights_get', '/api/overview', '2026-12-14', '2026-12-14'],
  ]);
  assert.equal(out.pages[0].title, 'تقرير التسويق اليومي — 14 ديسمبر');
  assert.equal(tableNamed(out.pages[0], 'حملات محتاجة تدخل').title, 'حملات محتاجة تدخل (1)');

  const failing = await marketing.build({ call: async (name, args) => { if (args.endpoint === '/api/campaigns') throw new Error('insights_get: timeout'); return call(name, args); }, now: new Date('2026-12-15T10:00:00Z'), day: '2026-12-14' });
  assert.match(failing.pages[0].blocks[0].text, /صفحة الحملات ما اتقريتش: insights_get: timeout/);
});

test('Arabic counts of campaigns', () => {
  assert.deepEqual([1, 2, 3, 10, 11, 26].map(campaignsText), ['حملة واحدة', 'حملتين', '3 حملات', '10 حملات', '11 حملة', '26 حملة']);
});

test('a day with nothing collected says so instead of «$0 منه $0»', () => {
  const f = fixture();
  f.overview.totals = totals({ revenue: 0, accountingRevenue: 0, attributedRevenue: 0, attributedRoas: 0, roas: 0 });
  const out = compose(f);
  assert.match(out.text.split('\n')[0], /، ومفيش تحصيل مسجّل في اليوم\.$/);
  assert.match(out.pages[0].summary[0], /ومفيش تحصيل مسجّل في اليوم/);
});
