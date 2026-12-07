/**
 * What a sales or marketing manager may read of the dashboards behind the
 * gateway — and, as important, what nobody but an admin may.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RAW_RESULT } from './mcp.js';
import { allowedSurfaces, departmentGatewayTools } from './agent/departmentAccess.js';

const person = (department, role = 'manager', extra = {}) => ({ id: `${department}-${role}`, role, department, status: 'active', ...extra });
const gateway = ['insights_list_surfaces', 'insights_read', 'insights_list_endpoints', 'insights_get', 'insights_refresh_data', 'pulse_overview', 'pulse_list_posts', 'pulse_calendar', 'pulse_alerts', 'pulse_website', 'pulse_get', 'pulse_list_endpoints', 'pulse_content_media', 'pulse_create_draft', 'bibo_team_day', 'bibo_employee_day'].map((name) => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties: {} },
  run: async (args) =>
    name === 'insights_list_surfaces'
      ? { [RAW_RESULT]: { content: [{ type: 'text', text: JSON.stringify({ surfaces: ['overview', 'teams', 'accounting', 'campaigns', 'lost'].map((id) => ({ id, views: [] })) }) }] } }
      : { [RAW_RESULT]: { content: [{ type: 'text', text: JSON.stringify({ name, args }) }] } },
}));
const names = (user) => departmentGatewayTools(user, gateway).map((tool) => tool.name).sort();

test('a sales manager reads the sales screens and nothing else of the gateway', () => {
  assert.deepEqual(names(person('sales')), ['insights_list_surfaces', 'insights_read']);
  assert.ok(allowedSurfaces(person('sales')).includes('teams'));
  assert.ok(allowedSurfaces(person('sales')).includes('lost'));
  assert.ok(!allowedSurfaces(person('sales')).includes('accounting'), 'accounting rows carry customer names');
  assert.ok(!allowedSurfaces(person('sales')).includes('campaigns'));
});

test('a marketing manager gets the marketing screens and Mobde3 reads, never its files, drafts or raw endpoints', () => {
  const tools = names(person('marketing'));
  assert.deepEqual(tools, ['insights_list_surfaces', 'insights_read', 'pulse_alerts', 'pulse_calendar', 'pulse_list_posts', 'pulse_overview', 'pulse_website']);
  assert.ok(!tools.includes('pulse_content_media') && !tools.includes('pulse_create_draft') && !tools.includes('pulse_get'));
  assert.ok(allowedSurfaces(person('marketing')).includes('organic'));
  assert.ok(!allowedSurfaces(person('marketing')).includes('teams'));
});

test('nobody but an admin gets BiBo, raw rows or a refresh, whatever the department', () => {
  for (const user of [person('sales'), person('marketing'), person('hr'), person('it'), person('finance')]) {
    const tools = names(user);
    assert.ok(!tools.some((name) => /^bibo_|insights_get|insights_list_endpoints|insights_refresh/.test(name)), `${user.department}: ${tools}`);
  }
});

test('other departments, and employees who do not manage a team, get none of it', () => {
  assert.deepEqual(names(person('hr')), []);
  assert.deepEqual(names(person('sales', 'member')), []);
  assert.deepEqual(names(person('marketing', 'member')), []);
  assert.deepEqual(names(person('sales', 'manager', { appIds: ['tasks'] })), [], 'a manager whose apps exclude the Insights Hub');
});

test('the limits hold even when the model asks for more than it was offered', async () => {
  const read = departmentGatewayTools(person('sales'), gateway).find((tool) => tool.name === 'insights_read');
  await assert.rejects(() => read.run({ surface: 'accounting' }, {}), /لا تملك صلاحية/);
  await assert.rejects(() => read.run({ surface: 'campaigns' }, {}), /المتاح لقسمك/);
  const ok = await read.run({ surface: 'lost', view: 'team' }, {});
  assert.match(ok[RAW_RESULT].content[0].text, /"name":"insights_read"/);
});

test('the surface listing is narrowed to the department', async () => {
  const list = departmentGatewayTools(person('sales'), gateway).find((tool) => tool.name === 'insights_list_surfaces');
  const listed = JSON.parse((await list.run({}, {}))[RAW_RESULT].content[0].text);
  assert.deepEqual(listed.surfaces.map((surface) => surface.id), ['overview', 'teams', 'lost']);
});

test('an admin is not touched by any of this', () => {
  assert.equal(allowedSurfaces({ role: 'admin' }), null);
});
