/**
 * What a sales or marketing person may read of the dashboards behind the
 * gateway — by department, with no keys and no app tiles — and, as important,
 * what nobody but an admin may.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RAW_RESULT } from './mcp.js';
import { allowedSurfaces, departmentGatewayTools, departmentMayRead } from './agent/departmentAccess.js';

const person = (department, role = 'manager', extra = {}) => ({ id: `${department}-${role}`, role, department, status: 'active', ...extra });
const listing = {
  insights_list_surfaces: { surfaces: ['overview', 'teams', 'accounting', 'campaigns', 'lost'].map((id) => ({ id, views: [] })) },
  insights_list_endpoints: { endpoints: [{ path: '/api/leads' }, { path: '/api/campaigns' }, { path: '/api/profitability' }, { path: '/api/overview' }, { path: '/api/agent-insights' }] },
  pulse_list_endpoints: { tabs: { analytics: { endpoints: ['/api/dashboard'] }, competitors: { endpoints: ['/api/radar'] }, team: { endpoints: ['/api/users', '/api/settings/ai'] } } },
};
const gateway = ['insights_list_surfaces', 'insights_read', 'insights_list_endpoints', 'insights_get', 'insights_refresh_data', 'pulse_overview', 'pulse_list_posts', 'pulse_calendar', 'pulse_alerts', 'pulse_website', 'pulse_get', 'pulse_list_endpoints', 'pulse_content_media', 'pulse_create_draft', 'bibo_team_day', 'bibo_employee_day'].map((name) => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties: {} },
  run: async (args) => ({ [RAW_RESULT]: { content: [{ type: 'text', text: JSON.stringify(listing[name] ?? { name, args }) }] } }),
}));
const tools = (user) => departmentGatewayTools(user, gateway);
const names = (user) => tools(user).map((tool) => tool.name).sort();
const toolOf = (user, name) => tools(user).find((tool) => tool.name === name);
const json = (result) => JSON.parse(result[RAW_RESULT].content[0].text);

test('anyone in sales reads the sales side of the Insights Hub, manager or not, tile or not', () => {
  const expected = ['insights_get', 'insights_list_endpoints', 'insights_list_surfaces', 'insights_read'];
  assert.deepEqual(names(person('sales')), expected);
  assert.deepEqual(names(person('sales', 'member')), expected, 'department, not job title');
  assert.deepEqual(names(person('sales', 'member', { appIds: ['tasks'] })), expected, 'not the home-screen tile');
  for (const surface of ['overview', 'leads', 'lost', 'teams', 'accounting', 'courses']) assert.ok(allowedSurfaces(person('sales')).includes(surface), surface);
  assert.ok(!allowedSurfaces(person('sales')).includes('campaigns'));
});

test('anyone in marketing reads the marketing side and Mobde3, competitors included', () => {
  const marketing = person('marketing', 'member', { appIds: [] });
  assert.deepEqual(names(marketing), [
    'insights_get', 'insights_list_endpoints', 'insights_list_surfaces', 'insights_read',
    'pulse_alerts', 'pulse_calendar', 'pulse_get', 'pulse_list_endpoints', 'pulse_list_posts', 'pulse_overview', 'pulse_website',
  ]);
  assert.ok(departmentMayRead(marketing, 'pulse', '/api/radar'), 'competitors');
  assert.ok(departmentMayRead(marketing, 'insights', '/api/campaigns'));
  assert.ok(departmentMayRead(marketing, 'insights', '/api/ads-creatives'));
  assert.ok(!departmentMayRead(marketing, 'insights', '/api/leads'));
  assert.ok(!departmentMayRead(marketing, 'pulse', '/api/users'), "Mobde3's team and settings");
  assert.ok(allowedSurfaces(marketing).includes('organic'));
  assert.ok(!allowedSurfaces(marketing).includes('teams'));
});

test('nobody but an admin gets BiBo, the P&L, a refresh, drafts or media files, whatever the department', () => {
  for (const user of [person('sales'), person('marketing'), person('hr'), person('it'), person('finance')]) {
    assert.ok(!names(user).some((name) => /^bibo_|refresh|create_draft|content_media/.test(name)), `${user.department}: ${names(user)}`);
    assert.ok(!departmentMayRead(user, 'insights', '/api/profitability'));
    assert.ok(!departmentMayRead(user, 'insights', '/api/agent-insights'), 'the whole-app gateway');
  }
});

test('other departments get nothing from the gateway', () => {
  assert.deepEqual(names(person('hr')), []);
  assert.deepEqual(names(person('it', 'member')), []);
  assert.deepEqual(names({ id: 'x', role: 'member', status: 'active' }), []);
});

test('the limits hold even when the model asks for more than it was offered', async () => {
  const sales = person('sales', 'member');
  const read = toolOf(sales, 'insights_read');
  await assert.rejects(() => read.run({ surface: 'campaigns' }, {}), /لا تملك صلاحية.*المتاح لقسمك/);
  await assert.rejects(() => read.run({ surface: 'accounting', view: 'profitability' }, {}), /P&L/);
  assert.match(json(await read.run({ surface: 'lost', view: 'team' }, {})).name, /insights_read/);
  const get = toolOf(sales, 'insights_get');
  await assert.rejects(() => get.run({ endpoint: '/api/profitability' }, {}), /لا تملك صلاحية/);
  await assert.rejects(() => get.run({ endpoint: '/api/campaigns?from=2026-12-01' }, {}), /لا تملك صلاحية/);
  assert.equal(json(await get.run({ endpoint: '/api/leads?from=2026-12-01' }, {})).name, 'insights_get');
  const pulse = toolOf(person('marketing'), 'pulse_get');
  await assert.rejects(() => pulse.run({ endpoint: '/api/settings/ai' }, {}), /لا تملك صلاحية/);
  assert.equal(json(await pulse.run({ endpoint: '/api/radar' }, {})).name, 'pulse_get');
});

test('listings are narrowed to the department', async () => {
  const sales = person('sales');
  assert.deepEqual(json(await toolOf(sales, 'insights_list_surfaces').run({}, {})).surfaces.map((surface) => surface.id), ['overview', 'teams', 'accounting', 'lost']);
  assert.deepEqual(json(await toolOf(sales, 'insights_list_endpoints').run({}, {})).endpoints.map((entry) => entry.path), ['/api/leads', '/api/overview']);
  const tabs = json(await toolOf(person('marketing'), 'pulse_list_endpoints').run({}, {})).tabs;
  assert.deepEqual(Object.keys(tabs), ['analytics', 'competitors']);
});

test('an admin is not touched by any of this', () => {
  assert.equal(allowedSurfaces({ role: 'admin' }), null);
  assert.ok(departmentMayRead({ role: 'admin' }, 'insights', '/api/profitability'));
});
