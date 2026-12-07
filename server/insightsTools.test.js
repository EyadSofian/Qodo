/**
 * The campaign tool reads the dashboard's own answer (running = ACTIVE on the
 * platform, best / worst / zero-result / at-risk) for exactly the period asked,
 * and the audit tells ok from empty from error.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let insightsCampaigns;
let insightsCreatives;
let classify;
let dataDirectory;
const requested = [];
const realFetch = globalThis.fetch;
const row = (name, extra = {}) => ({ key: `id:${name}`, name, campaignName: name, platforms: ['meta'], course: 'PMP', spend: 100.456, crmLeads: 10, platformLeads: 12, won: 1, revenue: 300.3, cpl: 8.37, cpa: 100.456, roas: 2.99, spendDateMin: '2026-12-01', spendDateMax: '2026-12-07', ...extra });

before(async () => {
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-insights-'));
  process.env.DATA_DIR = dataDirectory;
  delete process.env.DATABASE_URL;
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    const query = new URL(url).searchParams;
    if (String(url).includes('/api/ads-creatives')) throw new Error('terminated');
    if (String(url).includes('/api/ads?')) {
      return new Response(JSON.stringify({ appliedFilters: { from: query.get('from'), to: query.get('to') }, byAd: [row('AD-1', { won: 2, platforms: ['meta'] }), row('AD-2', { won: 0 })].map((ad) => ({ ...ad, campaignName: 'PMP-4/11/26' })) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(
      JSON.stringify({
        appliedFilters: { from: query.get('from'), to: query.get('to') },
        rows: [row('Old one', { spend: 5 }), row('PMP-4/11/26'), row('CFM Search', { spend: 900, revenue: 0, won: 0 })],
        activity: {
          generatedAt: '2026-12-07T20:10:00Z',
          platformHealth: [{ platform: 'meta', ok: true, active: 2 }, { platform: 'chatgpt', ok: false, message: 'not configured' }],
          rows: [row('PMP-4/11/26'), row('CFM Search', { spend: 900, revenue: 0, won: 0 })],
          delivery: { 'id:PMP-4/11/26': { effectiveStatus: 'ACTIVE', servingStatus: 'ELIGIBLE', statusReason: 'all active' } },
          best: row('PMP-4/11/26'),
          worst: row('CFM Search', { spend: 900, revenue: 0 }),
          zeroResult: [row('CFM Search')],
          atRisk: [],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  ({ insightsCampaigns, insightsCreatives } = await import('./assistant/appData.js'));
  ({ classify } = await import('./agent/audit.js'));
});
after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

const admin = { id: 'a', role: 'admin', status: 'active' };

test('running campaigns are the ACTIVE ones, for the exact period, with the dashboard calls', async () => {
  const out = await insightsCampaigns({ period: 'this_month' }, admin, 'ar');
  assert.match(requested.at(-1), /\/api\/campaigns\?from=\d{4}-\d{2}-01&to=/);
  assert.equal(out.scope, 'running');
  assert.equal(out.running.count, 2);
  assert.deepEqual(out.running.byPlatform, { meta: 2, chatgpt: 'not checked: not configured' });
  assert.deepEqual(out.campaigns.map((c) => c.name), ['CFM Search', 'PMP-4/11/26'], 'sorted by spend');
  assert.equal(out.campaigns.find((c) => c.name === 'PMP-4/11/26').status, 'ACTIVE');
  assert.equal(out.campaigns[0].spend, 900);
  assert.equal(out.dashboardCalls.best.campaign.name, 'PMP-4/11/26');
  assert.match(out.dashboardCalls.best.definition, /أعلى تحصيل/);
  assert.deepEqual(out.dashboardCalls.spentWithoutResult.campaigns.map((c) => c.name), ['CFM Search']);
});

test('scope all lists every campaign that spent, and a course filter reaches the dashboard', async () => {
  const out = await insightsCampaigns({ period: 'last_month', scope: 'all', course: 'PMP', limit: 2 }, admin, 'ar');
  assert.match(requested.at(-1), /course=PMP/);
  assert.equal(out.totalCampaigns, 3);
  assert.equal(out.campaigns.length, 2);
  assert.match(out.note, /2 of 3/);
});

test('the audit tells ok, empty and error apart', () => {
  assert.equal(classify({ rows: [{ a: 1 }] }).outcome, 'ok');
  assert.equal(classify(JSON.stringify({ rows: [], other: [] })).outcome, 'empty');
  assert.equal(classify({ error: 'nope' }).outcome, 'error');
  assert.equal(classify({ httpStatus: 503, data: { error: 'down' } }).outcome, 'error');
  assert.equal(classify(null).outcome, 'empty');
});

test('when the creative report does not answer, the ads report still gives each ad\'s results — and says the images are missing', async () => {
  const out = await insightsCreatives({ period: 'this_week', limit: 5 }, admin, 'ar');
  assert.equal(requested.filter((url) => url.includes('/api/ads-creatives')).length, 2, 'tried twice');
  assert.match(out.source, /\/api\/ads/);
  assert.match(out.imagesUnavailable, /did not answer/);
  assert.deepEqual(out.ads.map((ad) => ad.ad), ['AD-1', 'AD-2'], 'Won first');
});

test('a gateway tool (Insights Hub, Mobde3, BiBo) reaches the model as its data, not "{}"', async () => {
  const { RAW_RESULT } = await import('./mcp.js');
  const { bindTools } = await import('./agent/tools.js');
  const definitions = [
    { name: 'pulse_overview', description: 'gateway', inputSchema: { type: 'object', properties: {} }, run: async () => ({ [RAW_RESULT]: { content: [{ type: 'text', text: '{"reach":12345,"posts":[{"id":1}]}' }] } }) },
    { name: 'bibo_team_day', description: 'gateway', inputSchema: { type: 'object', properties: {} }, run: async () => ({ [RAW_RESULT]: { content: [{ type: 'text', text: 'Unknown employee' }], isError: true } }) },
  ];
  const [ok, failing] = bindTools(definitions, { user: { id: 'a' } });
  const seen = await ok.invoke({});
  assert.match(seen, /"reach":12345/);
  assert.notEqual(seen, '{}');
  assert.match(await failing.invoke({}), /"error":"Unknown employee"/);
});

test('an endpoint that asks for an argument is "needs-input", not a failure; a crash stays an error', () => {
  assert.equal(classify({ httpStatus: 400, data: { error: 'A valid employee extension is required' } }).outcome, 'needs-input');
  assert.equal(classify({ error: '`course` is required, e.g. ?course=PMP.' }).outcome, 'needs-input');
  assert.equal(classify({ httpStatus: 400, data: { error: 'اختر الشهر.' } }).outcome, 'needs-input');
  assert.equal(classify({ httpStatus: 500, data: { error: 'server_error' } }).outcome, 'error');
  assert.equal(classify({ httpStatus: 404, data: { error: 'Application not found' } }).outcome, 'error');
});

test('a failing tool tells the model what else answers the same question, and a refusal is marked', async () => {
  const { bindTools } = await import('./agent/tools.js');
  const calls = [];
  const [failing, refusing] = bindTools(
    [
      { name: 'insights_creatives', description: 'x', inputSchema: { type: 'object', properties: {} }, run: async () => ({ error: 'Could not read the creatives' }) },
      { name: 'insights_campaigns', description: 'x', inputSchema: { type: 'object', properties: {} }, run: async () => ({ error: 'لا تملك صلاحية الوصول إلى Insights Hub.' }) },
    ],
    { user: { id: 'a' } },
    { onCall: (call) => calls.push(call) }
  );
  const out = JSON.parse(await failing.invoke({}));
  assert.match(out.next, /insights_get/);
  await refusing.invoke({});
  assert.equal(calls[0].ok, false);
  assert.equal(calls[1].refused, true);
});
