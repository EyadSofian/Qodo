/**
 * The sales report in two pictures (agent/fixedReports/sales.js). The fixture
 * keeps the shape of the real Insights Hub answers for 14 December 2026
 * (/api/accounting totals and byDay, /api/teams targetUnits, /api/courses),
 * trimmed to a few rows.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

// The registry first: common.js → tools.js → the registry would otherwise
// reach sales.js while it is still loading.
await import('./agent/fixedReports/index.js');
const { default: sales, compose, salesPeriods, periodFigures, runningTotal, rankPeople, rankCourses, rosterPeople, targetRows } = await import('./agent/fixedReports/sales.js');
const { cleanReport } = await import('./agent/reportFile.js');

const DAY = '2026-12-14';

const totals = {
  day: { revenue: 3187.8018187283187, orders: 8, invoicedOrders: 8, won: 1, totalLeads: 104, crmLeads: 91, archivedLeads: 13, conversionRate: 0.9615384615384616, avgOrder: 398.47522734103984 },
  mtd: { revenue: 27035.143111329944, orders: 88, invoicedOrders: 91, won: 31, totalLeads: 1622, crmLeads: 1152, archivedLeads: 470, conversionRate: 1.911220715166461, avgOrder: 307.2175353560221 },
  prev: { revenue: 39344.72215902023, orders: 116, invoicedOrders: 127, won: 82, totalLeads: 1365, crmLeads: 567, archivedLeads: 798, conversionRate: 6.007326007326007, avgOrder: 339.17863930189856 },
  // Last year: the live CRM holds only archived rows for that window.
  lastYear: { revenue: 44230.76320160679, orders: 120, invoicedOrders: 0, won: 0, totalLeads: 467, crmLeads: 0, archivedLeads: 467, conversionRate: 0, avgOrder: 368.5896933467232 },
};

/** byDay rows that add up to `total` over `from`..`to` (the last day takes the rest). */
function byDayFor(from, to, total) {
  const rows = [];
  let sum = 0;
  for (let d = Number(from.slice(8)); d <= Number(to.slice(8)); d += 1) {
    const date = `${from.slice(0, 8)}${String(d).padStart(2, '0')}`;
    const revenue = date === to ? total - sum : 1500 + d * 10;
    sum += revenue;
    rows.push({ date, spend: 200, revenue });
  }
  return rows;
}

const member = (employeeId, name, target, paidRevenue, extra = {}) => ({
  key: name.toLowerCase(),
  employeeId,
  name,
  target,
  paidRevenue,
  orderRevenue: paidRevenue,
  achievement: target ? (paidRevenue / target) * 100 : null,
  remaining: target ? target - paidRevenue : null,
  leaderPersonalSales: false,
  ...extra,
});

const targetUnits = {
  units: [
    {
      key: 'bahaa',
      nameAr: 'وحدة بهاء',
      nameEn: "Bahaa's Unit",
      leaders: [
        {
          key: 'bahaa-ramadan',
          nameAr: 'فريق بهاء رمضان',
          target: 24500,
          paidRevenue: 7644.36,
          achievement: 31.2,
          remaining: 16855.64,
          members: [
            member('346', 'Sherif Walid Ahmed', 8000, 3312.800518564125),
            member('606', 'Eslam Khaled Abdelmonem', 8000, 2331.557110499338),
            member('482', 'Mohamad Abdullah Mohamad', 4500, 2203.08),
            member('900', 'Bahaa Ramadan', 0, 4000, { leaderPersonalSales: true }),
          ],
        },
        {
          key: 'ahmed-saeed',
          nameAr: 'فريق أحمد سعيد',
          target: 9000,
          paidRevenue: 2830,
          achievement: 31.4,
          remaining: 6170,
          members: [member('635', 'Mustafa Reda Abdelglel', 4500, 2510), member('sara.abdullah@engosoft.com', 'Sara Abdullah Ahmed', 4500, 320.44)],
        },
      ],
      target: 33500,
      paidRevenue: 10474.36,
      achievement: 31.27,
      remaining: 23025.64,
    },
    {
      key: 'asmaa',
      nameAr: 'وحدة أسماء',
      leaders: [
        {
          key: 'nader-aziz',
          nameAr: 'فريق نادر عزيز',
          target: 16000,
          paidRevenue: 935,
          achievement: 5.84,
          remaining: 15065,
          members: [member('619', 'Hazem Taalat Abdel Azem', 8000, 400.5), member('631', 'Ahmed Ehab Hosny', 8000, 534.5)],
        },
        {
          key: 'asmaa-fathy',
          nameAr: 'فريق أسماء فتحي',
          target: 4500,
          paidRevenue: 881,
          achievement: 19.58,
          remaining: 3619,
          members: [member('workbook:solaf-ali', 'Solaf Ali Mostafa', 4500, 881), member('4290', 'Ziad Ashraf Abdelwahab', 0, 0)],
        },
      ],
      target: 20500,
      paidRevenue: 1816,
      achievement: 8.86,
      remaining: 18684,
    },
  ],
  standalone: [],
  unassigned: [],
  target: 54000,
  paidRevenue: 12290.36,
  achievement: 22.76,
  remaining: 41709.64,
};

const courses = [
  { key: 'pmp', name: 'PMP', revenue: 6097.000692673483, invoices: 32, orders: 32 },
  { key: 'cfm', name: 'CFM', revenue: 5805.661536240932, invoices: 11, orders: 11 },
  { key: 'interior', name: 'Interior', revenue: 4125.4185245507715, invoices: 12, orders: 12 },
  { key: 'auto', name: 'Auto', revenue: 3987.2373374629537, invoices: 8, orders: 8 },
  { key: 'bim', name: 'BIM', revenue: 3771.7913117774274, invoices: 15, orders: 15 },
  { key: 'cmrp', name: 'CMRP', revenue: 2557.909913758578, invoices: 9, orders: 9 },
  { key: 'mech', name: 'Mech', revenue: 674.0772277227724, invoices: 3, orders: 3 },
  { key: 'unattributed', name: 'Unattributed', revenue: 121.66715616906524, invoices: 3, orders: 3 },
  { key: 'arch', name: 'Arch', revenue: 89.00488612394201, invoices: 1, orders: 1 },
  { key: 'certificate', name: 'Certificate', revenue: 7.054174565455371, invoices: 1, orders: 1 },
  { key: 'other', name: 'Other', revenue: 0, invoices: 0, orders: 0 },
  { key: 'rmp', name: 'RMP', revenue: 0, invoices: 0, orders: 0 },
  { key: 'private', name: 'Private', revenue: -1460.0299041465303, invoices: 1, orders: 1 },
];

function fixture(overrides = {}) {
  const periods = salesPeriods(DAY);
  return {
    day: DAY,
    periods,
    totals,
    byDay: {
      mtd: byDayFor(periods.mtd.from, periods.mtd.to, totals.mtd.revenue),
      prev: byDayFor(periods.prev.from, periods.prev.to, totals.prev.revenue),
      lastYear: byDayFor(periods.lastYear.from, periods.lastYear.to, totals.lastYear.revenue),
    },
    targetUnits,
    courses,
    errors: [],
    ...overrides,
  };
}

const block = (page, title) => page.blocks.find((b) => b.title && b.title.includes(title));
const row = (table, label) => table.rows.find((r) => r[0] === label);

test('the periods: the day, the month so far, and the same day number a month and a year back', () => {
  assert.deepEqual(salesPeriods(DAY), {
    day: { from: DAY, to: DAY },
    mtd: { from: '2026-12-01', to: DAY },
    prev: { from: '2026-11-01', to: '2026-11-14' },
    lastYear: { from: '2025-12-01', to: '2025-12-14' },
  });
  // A day the previous month does not have is clamped to its last day.
  const march = salesPeriods('2026-03-31');
  assert.deepEqual(march.prev, { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(march.lastYear, { from: '2025-03-01', to: '2025-03-31' });
  // The 1st: the month so far is that one day.
  assert.deepEqual(salesPeriods('2026-12-01').mtd, { from: '2026-12-01', to: '2026-12-01' });
});

test('exactly two pictures, and the renderer accepts both', () => {
  const out = compose(fixture());
  assert.equal(out.pages.length, 2);
  for (const page of out.pages) {
    const clean = cleanReport(page);
    assert.ok(clean.blocks.length >= 3 && clean.blocks.length <= 12);
    for (const b of clean.blocks) if (b.type === 'table') for (const r of b.rows) for (const cell of r) assert.ok(cell.length <= 60);
  }
  assert.match(out.pages[0].title, /تقرير المبيعات — 14 ديسمبر/);
  assert.match(out.pages[0].subtitle, /الصورة 1 من 2/);
  assert.match(out.pages[0].subtitle, /الاثنين 14 ديسمبر 2026/);
  assert.match(out.pages[0].subtitle, /1–14 ديسمبر 2026/);
  assert.match(out.pages[1].subtitle, /الصورة 2 من 2 · 1–14 ديسمبر 2026 مقابل 1–14 نوفمبر 2026 و1–14 ديسمبر 2025/);
  const lines = out.text.split('\n');
  assert.ok(lines.length >= 2 && lines.length <= 4);
  assert.match(out.text, /\$3,188/);
  assert.match(out.text, /\$27,035/);
  assert.match(out.text, /قراءتي/);
});

test('picture 1: the day and the month, figure by figure, on their own basis', () => {
  const [page] = compose(fixture()).pages;
  const stats = page.blocks.find((b) => b.type === 'stats');
  assert.deepEqual(stats.items.map((i) => i.value), ['$3,188', '$27,035', '22.8%', '31']);

  const table = block(page, 'اليوم السابق والشهر حتى اليوم');
  assert.deepEqual(table.columns, ['المؤشر', 'يوم 14 ديسمبر', 'الشهر 1–14 ديسمبر']);
  assert.deepEqual(row(table, 'التحصيل الفعلي'), ['التحصيل الفعلي', '$3,188', '$27,035']);
  assert.deepEqual(row(table, 'الأوردرات المدفوعة (فواتير)'), ['الأوردرات المدفوعة (فواتير)', '8', '88']);
  assert.deepEqual(row(table, 'متوسط الفاتورة'), ['متوسط الفاتورة', '$398', '$307']);
  assert.deepEqual(row(table, 'صفقات CRM الرابحة'), ['صفقات CRM الرابحة', '1', '31']);
  assert.deepEqual(row(table, 'الليدز'), ['الليدز', '104', '1,622']);
  // Win rate = won ÷ leads, as the dashboard's conversionRate.
  assert.deepEqual(row(table, 'معدل الفوز (رابحة ÷ ليدز)'), ['معدل الفوز (رابحة ÷ ليدز)', '1%', '1.9%']);

  const basis = page.blocks.find((b) => b.type === 'note' && b.text.includes('الأساس'));
  assert.match(basis.text, /بتاريخ الدفع/);
  assert.match(basis.text, /منفصل عن التحصيل/);
});

test('picture 1: target achievement for the company, each unit and each team, and a rule-made reading', () => {
  const [page] = compose(fixture()).pages;
  const progress = page.blocks.find((b) => b.type === 'progress');
  assert.deepEqual(progress.items.map((i) => i.label), ['الشركة (كل الوحدات)', 'وحدة بهاء', '↳ فريق بهاء رمضان', '↳ فريق أحمد سعيد', 'وحدة أسماء', '↳ فريق نادر عزيز', '↳ فريق أسماء فتحي']);
  assert.equal(progress.items[0].value, 22.8);
  assert.equal(progress.items[0].caption, '$12,290 من $54,000 · المتبقي $41,710');
  // 14 of 31 days gone (45.2%) with 22.8% done → behind; 17 days left.
  const reading = page.summary.find((line) => line.startsWith('قراءتي'));
  assert.match(page.summary.join(' '), /45.2% من الشهر — أبطأ من المعدل المطلوب/);
  assert.match(reading, /\$2,454 في اليوم \(المتبقي \$41,710 على 17 يوم\)/);
  // The team with the lowest achievement is the one to follow up.
  assert.match(reading, /أولوية المتابعة: فريق نادر عزيز \(أقل تحقيق 5.8%/);
});

test('picture 1: courses ranked by collections; the bucket rows and credit notes are not courses', () => {
  const ranked = rankCourses(courses, 5);
  assert.deepEqual(ranked.top.map((c) => c.name), ['PMP', 'CFM', 'Interior', 'Auto', 'BIM']);
  assert.deepEqual(ranked.bottom.map((c) => c.name), ['Certificate', 'Arch', 'Mech', 'CMRP']);
  assert.equal(ranked.total, 9);
  const [page] = compose(fixture()).pages;
  const table = block(page, 'الدورات الأعلى والأقل تحصيلًا');
  assert.deepEqual(table.rows[0], ['PMP', '$6,097', '32', 'Certificate', '$7.05', '1']);
  assert.deepEqual(table.rows[4], ['BIM', '$3,772', '15', '', '', '']);
  assert.match(table.title, /من 9 دورة عليها تحصيل/);
});

test('picture 2: the month against the previous month through the same day', () => {
  const [, page] = compose(fixture()).pages;
  const table = block(page, 'مقابل الشهر السابق');
  assert.deepEqual(table.columns, ['المؤشر', '1–14 ديسمبر 2026', '1–14 نوفمبر 2026', 'التغير']);
  assert.deepEqual(row(table, 'التحصيل الفعلي'), ['التحصيل الفعلي', '$27,035', '$39,345', '▼ 31.3%']);
  assert.deepEqual(row(table, 'الأوردرات المدفوعة (فواتير)'), ['الأوردرات المدفوعة (فواتير)', '88', '116', '▼ 24.1%']);
  assert.deepEqual(row(table, 'صفقات CRM الرابحة'), ['صفقات CRM الرابحة', '31', '82', '▼ 62.2%']);
  assert.deepEqual(row(table, 'الليدز'), ['الليدز', '1,622', '1,365', '▲ 18.8%']);
  // Rates move in points, not percent.
  assert.deepEqual(row(table, 'معدل الفوز (رابحة ÷ ليدز)'), ['معدل الفوز (رابحة ÷ ليدز)', '1.9%', '6%', '▼ 4.1 نقطة']);
  assert.match(page.summary[0], /بلغ \$27,035، أقل 31.3% من نفس الفترة في نوفمبر 2026 \(\$39,345\)، وأقل 38.9% من نفس الفترة في ديسمبر 2025 \(\$44,231\)/);
  assert.match(page.summary.at(-1), /^قراءتي: أكبر تراجع عن الشهر السابق في صفقات CRM الرابحة \(▼ 62.2%\)، وعن السنة السابقة في التحصيل الفعلي \(▼ 38.9%\)/);
});

test('picture 2: last year — money compared, CRM figures the live CRM does not hold are «غير متاح», never zero', () => {
  const [, page] = compose(fixture()).pages;
  const table = block(page, 'مقابل نفس الشهر من السنة السابقة');
  assert.deepEqual(row(table, 'التحصيل الفعلي'), ['التحصيل الفعلي', '$27,035', '$44,231', '▼ 38.9%']);
  assert.deepEqual(row(table, 'صفقات CRM الرابحة'), ['صفقات CRM الرابحة', '31', 'غير متاح', '—']);
  assert.deepEqual(row(table, 'الليدز'), ['الليدز', '1,622', 'غير متاح', '—']);
  assert.deepEqual(row(table, 'معدل الفوز (رابحة ÷ ليدز)'), ['معدل الفوز (رابحة ÷ ليدز)', '1.9%', 'غير متاح', '—']);
  assert.ok(page.blocks.some((b) => b.type === 'note' && b.text.includes('غير متاح')));
  assert.equal(periodFigures(totals.lastYear).crm, false);
  assert.equal(periodFigures(totals.prev).crm, true);
});

test('picture 2: top and lowest sellers among the people with a target; a leader\'s own sales and no-target joiners are not ranked', () => {
  const people = rosterPeople(targetUnits);
  assert.equal(people.length, 9); // the leader's personal sales row is left out
  const ranked = rankPeople(people, 3);
  assert.deepEqual(ranked.top.map((p) => p.name), ['Sherif Walid Ahmed', 'Mustafa Reda Abdelglel', 'Eslam Khaled Abdelmonem']);
  assert.deepEqual(ranked.bottom.map((p) => p.name), ['Sara Abdullah Ahmed', 'Hazem Taalat Abdel Azem', 'Ahmed Ehab Hosny']);
  assert.equal(ranked.ranked, 8);
  assert.equal(ranked.unranked, 1);
  const [, page] = compose(fixture(), { top: 3 }).pages;
  const top = block(page, 'الأعلى بيعًا');
  assert.deepEqual(top.rows[0], ['1', 'Sherif Walid Ahmed', 'فريق بهاء رمضان', '$3,313', '41.4%']);
  const bottom = block(page, 'الأقل بيعًا');
  assert.deepEqual(bottom.rows[0], ['1', 'Sara Abdullah Ahmed', 'فريق أحمد سعيد', '$320', '7.1%']);
  assert.match(page.blocks.at(-1).text, /بين 8 موظف عليهم تارجت الشهر \(1 على القائمة من غير تارجت مش داخلين\)/);
});

test('the running line ends on each period\'s own total, or that line is left out', () => {
  const periods = salesPeriods(DAY);
  const points = runningTotal(byDayFor(periods.mtd.from, periods.mtd.to, 27035.14), periods.mtd, 27035.14);
  assert.equal(points.length, 14);
  assert.equal(points.at(-1).value, 27035);
  assert.equal(points[0].label, '1');
  // A missing day counts as nothing collected; a sum that disagrees drops the line.
  assert.equal(runningTotal([{ date: '2026-12-03', revenue: 50 }], periods.mtd, 50).at(-1).value, 50);
  assert.equal(runningTotal([{ date: '2026-12-03', revenue: 50 }], periods.mtd, 900), null);

  const data = fixture();
  data.byDay.lastYear = [{ date: '2025-12-01', revenue: 1 }];
  const [, page] = compose(data).pages;
  const line = page.blocks.find((b) => b.type === 'line');
  assert.deepEqual(line.series.map((s) => s.name), ['ديسمبر 2026', 'نوفمبر 2026']);
});

test('a source that cannot be read is named in a note; the rest still goes out, nothing guessed', () => {
  const out = compose(
    fixture({
      targetUnits: null,
      totals: { ...totals, prev: null },
      byDay: {},
      errors: [
        { part: 'targets', label: 'التارجت والموظفين', message: 'timeout' },
        { part: 'prev', label: 'أرقام نفس الفترة من الشهر السابق', message: 'HTTP 502' },
      ],
    })
  );
  assert.equal(out.pages.length, 2);
  for (const page of out.pages) cleanReport(page);
  const [one, two] = out.pages;
  assert.ok(one.blocks.some((b) => b.type === 'note' && b.tone === 'warning' && b.text.includes('التارجت والموظفين')));
  assert.ok(!one.blocks.some((b) => b.type === 'progress'));
  assert.ok(two.blocks.some((b) => b.type === 'note' && b.tone === 'warning' && b.text.includes('الشهر السابق')));
  assert.ok(!block(two, 'مقابل الشهر السابق'));
  assert.ok(block(two, 'مقابل نفس الشهر من السنة السابقة'));
  assert.ok(!two.blocks.some((b) => b.type === 'line'));

  // Nothing at all: still two pages, each saying so.
  const empty = compose({ day: DAY, totals: {}, byDay: {}, targetUnits: null, courses: null, errors: [{ part: 'mtd', label: 'أرقام الشهر حتى اليوم' }] });
  assert.equal(empty.pages.length, 2);
  for (const page of empty.pages) cleanReport(page);
  assert.match(empty.text, /ما قدرتش أقرأ/);
});

test('build reads each window through insights_get, for yesterday on Cairo\'s calendar', async () => {
  const calls = [];
  const call = async (name, args) => {
    calls.push([name, args]);
    assert.equal(name, 'insights_get');
    const { endpoint, path, params } = args;
    if (endpoint === '/api/accounting' && path === 'totals') {
      const key = params.from === params.to ? 'day' : params.from === '2026-12-01' ? 'mtd' : params.from === '2026-11-01' ? 'prev' : 'lastYear';
      return { endpoint, httpStatus: 200, path, kind: 'object', data: totals[key] };
    }
    if (endpoint === '/api/accounting' && path === 'byDay') return { endpoint, httpStatus: 200, path, kind: 'array', data: byDayFor(params.from, params.to, totals[params.from === '2026-12-01' ? 'mtd' : params.from === '2026-11-01' ? 'prev' : 'lastYear'].revenue) };
    if (endpoint === '/api/teams') throw new Error('insights_get: upstream timeout');
    if (endpoint === '/api/courses') return { endpoint, httpStatus: 200, path, kind: 'array', data: courses };
    throw new Error(`unexpected ${endpoint}`);
  };
  // 01:30 Cairo on 15 December → the report is about 14 December.
  const out = await sales.build({ call, now: new Date('2026-12-14T23:30:00Z'), day: null, settings: {} });
  assert.equal(out.pages.length, 2);
  const totalsCalls = calls.filter(([, a]) => a.path === 'totals').map(([, a]) => `${a.params.from}..${a.params.to}`);
  assert.deepEqual(totalsCalls, ['2026-12-01..2026-12-14', '2026-12-14..2026-12-14', '2026-11-01..2026-11-14', '2025-12-01..2025-12-14']);
  assert.ok(calls.some(([, a]) => a.endpoint === '/api/teams' && a.path === 'targetUnits' && a.params.from === '2026-12-01' && a.params.to === DAY));
  assert.ok(out.pages[0].blocks.some((b) => b.type === 'note' && b.tone === 'warning' && b.text.includes('التارجت')));
  assert.ok(out.pages[1].blocks.some((b) => b.type === 'line'));
  assert.equal(targetRows(null), null);
});
