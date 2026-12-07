/**
 * Figures for exact periods: shared/periods.js turns words into Cairo dates,
 * and insights_metrics asks the dashboard for exactly those dates and reports
 * the dates the dashboard says it used — never the data's coverage window.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolvePeriod } from '../shared/periods.js';

const TODAY = '2026-12-07'; // a Monday
const range = (input) => {
  const p = resolvePeriod(input, TODAY);
  return [p.from, p.to];
};

test('named periods are exact Cairo dates; weeks run Saturday to Friday', () => {
  assert.deepEqual(range({ period: 'today' }), ['2026-12-07', '2026-12-07']);
  assert.deepEqual(range({ period: 'yesterday' }), ['2026-12-06', '2026-12-06']);
  assert.deepEqual(range({ period: 'this_week' }), ['2026-12-05', '2026-12-07']);
  assert.deepEqual(range({ period: 'last_week' }), ['2026-11-28', '2026-12-04']);
  assert.deepEqual(range({ period: 'this_month' }), ['2026-12-01', '2026-12-07']);
  assert.deepEqual(range({ period: 'last_month' }), ['2026-11-01', '2026-11-30']);
  assert.deepEqual(range({ period: 'this_quarter' }), ['2026-10-01', '2026-12-07']);
  assert.deepEqual(range({ period: 'last_quarter' }), ['2026-07-01', '2026-09-30']);
  assert.deepEqual(range({ period: 'this_year' }), ['2026-01-01', '2026-12-07']);
  assert.deepEqual(range({ period: 'last_year' }), ['2025-01-01', '2025-12-31']);
});

test('no period means this month to date, and the label says so', () => {
  const p = resolvePeriod({}, TODAY);
  assert.deepEqual([p.from, p.to], ['2026-12-01', '2026-12-07']);
  assert.match(p.label, /الشهر ده لحد النهارده \(من 1 ديسمبر 2026 لحد 7 ديسمبر 2026\)/);
});

test('months, custom ranges, year boundaries, and no future dates', () => {
  assert.deepEqual(range({ month: '2026-11' }), ['2026-11-01', '2026-11-30']);
  assert.deepEqual(range({ month: '2026-12' }), ['2026-12-01', '2026-12-07'], 'the current month stops today');
  assert.deepEqual(range({ from: '2026-12-01', to: '2026-12-25' }), ['2026-12-01', '2026-12-07'], 'a range into the future stops today');
  assert.deepEqual(range({ from: '2026-11-10', to: '2026-11-03' }), ['2026-11-03', '2026-11-10'], 'reversed dates are put in order');
  assert.deepEqual(resolvePeriod({ period: 'last_month' }, '2026-01-15').from, '2025-12-01');
  assert.deepEqual([resolvePeriod({ period: 'last_quarter' }, '2026-02-10').from, resolvePeriod({ period: 'last_quarter' }, '2026-02-10').to], ['2025-10-01', '2025-12-31']);
  assert.deepEqual(range({ period: 'all' }), [null, null]);
});

/* ── insights_metrics against a recorded dashboard answer ───────── */

let dataDirectory;
let insightsMetrics;
const requested = [];
const realFetch = globalThis.fetch;

before(async () => {
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-periods-'));
  process.env.DATA_DIR = dataDirectory;
  delete process.env.DATABASE_URL;
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    const query = new URL(url).searchParams;
    const from = query.get('from');
    const to = query.get('to');
    return new Response(
      JSON.stringify({
        appliedFilters: { from, to, fxEgp: '50.5', fxSar: '3.7453' },
        prevRange: { from: '2026-11-01', to: '2026-11-07' },
        prevComparable: true,
        deltas: { accountingRevenue: -26.649, spend: -7.801, won: 40 },
        totals: { revenue: 12406.9415, accountingRevenue: 12406.9415, orders: 41, avgOrder: 302.608, won: 7, lost: 150, crmLeads: 543, totalLeads: 693, conversionRate: 1.0101, spend: 3338.9096, cpl: 6.7317, cpaWon: 476.987, roas: 3.7159, attributedRoas: 0.7678, attributedRevenue: 2563.5116 },
        courseSales: [{ course: 'PMP', revenue: 2709.5978, paidInvoices: 17, won: 3, leads: 175, spend: 688.82 }],
        coverage: { adsDateMin: '2025-01-01', adsDateMax: '2026-12-07', crmDateMax: '2026-12-07', revenueDateMax: '2026-12-07' },
        summary: { ar: 'من 2026-12-01 لحد 2026-12-07: دخل $12,407', en: '…' },
        syncedAt: '2026-12-07T19:45:56Z',
        staleTabs: [],
        fetchErrors: [],
        spendCoverage: { complete: true },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  ({ insightsMetrics } = await import('./assistant/appData.js'));
});
after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

const admin = { id: 'a', role: 'admin', status: 'active' };

test('the dashboard is asked for exactly the period, and the answer carries its dates — not the coverage window', async () => {
  const out = await insightsMetrics({ from: '2026-12-01', to: '2026-12-07' }, admin, 'ar');
  assert.match(requested.at(-1), /\/api\/overview\?from=2026-12-01&to=2026-12-07$/);
  assert.deepEqual([out.period.from, out.period.to], ['2026-12-01', '2026-12-07']);
  assert.notEqual(out.period.from, '2025-01-01', 'never the data coverage start');
  assert.equal(out.sales.collectedRevenue.value, 12406.94);
  assert.equal(out.sales.paidOrders.value, 41);
  assert.equal(out.crm.wonDeals.value, 7);
  assert.equal(out.crm.wonDeals.changeVsPreviousPercent, 40, 'each change sits with its own figure');
  assert.equal(out.crm.activeCrmLeads.changeVsPreviousPercent, undefined, 'no change invented where the dashboard gave none');
  assert.equal(out.currency.code, 'USD');
  assert.match(out.sales.collectedRevenue.means, /بتاريخ الدفع/);
  assert.deepEqual([out.comparedWith.from, out.comparedWith.to], ['2026-11-01', '2026-11-07']);
  assert.equal(out.sales.collectedRevenue.changeVsPreviousPercent, -26.6);
  assert.equal(out.topCoursesByRevenue[0].course, 'PMP');
  assert.match(out.dashboardSummary, /\$12,407/);
});

test('"all" asks for the whole range, and a filter travels to the dashboard', async () => {
  await insightsMetrics({ period: 'all', course: 'PMP' }, admin, 'ar');
  assert.match(requested.at(-1), /range=all&course=PMP$/);
});
