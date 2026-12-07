/**
 * What a person reads of Insights Hub, Mobde3 and BiBo through the agent is
 * what their own MCP key — linked to their account by an admin — allows.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let store;
let keys;
let access;
let RAW_RESULT;
let dataDirectory;

const gateway = [
  'insights_list_surfaces', 'insights_read', 'insights_list_endpoints', 'insights_get', 'insights_refresh_data',
  'pulse_overview', 'pulse_list_posts', 'pulse_calendar', 'pulse_create_draft', 'pulse_content_media', 'pulse_list_endpoints', 'pulse_get',
  'bibo_team_day', 'bibo_employee_day',
].map((name) => ({
  name,
  description: name,
  annotations: ['insights_refresh_data', 'pulse_create_draft'].includes(name) ? { readOnlyHint: false } : { readOnlyHint: true },
  inputSchema: { type: 'object', properties: {} },
  run: async (args) => {
    const texts = {
      insights_list_surfaces: { surfaces: ['overview', 'teams', 'lost', 'accounting', 'campaigns'].map((id) => ({ id })) },
      insights_list_endpoints: { endpoints: ['/api/teams', '/api/lost', '/api/accounting', '/api/profitability'].map((p) => ({ path: p })) },
    };
    return { [RAW_RESULT]: { content: [{ type: 'text', text: JSON.stringify(texts[name] ?? { name, args }) }] } };
  },
}));

before(async () => {
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-keyaccess-'));
  process.env.DATA_DIR = dataDirectory;
  delete process.env.DATABASE_URL;
  store = await import('./store.js');
  keys = await import('./mcpKeys.js');
  access = await import('./agent/keyAccess.js');
  ({ RAW_RESULT } = await import('./mcp.js'));
});
after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

const user = (id, extra = {}) => ({ id, role: 'manager', department: 'sales', status: 'active', ...extra });
const names = async (person, options) => (await access.gatewayToolsForUser(person, gateway, options)).map((tool) => tool.name).sort();
let n = 0;
const key = (userId, scopes, extra = {}) => keys.createKey({ name: `key ${(n += 1)}`, scopes, userId, createdBy: 'admin', organizationId: 'engosoft', ...extra });

test('an admin has everything; someone with no linked key has none of the gateway', async () => {
  assert.equal((await names({ id: 'a', role: 'admin' })).length, gateway.length);
  assert.deepEqual(await names(user('nobody')), []);
});

test('a sales key (Insights: crm) gives the CRM screens and nothing of marketing, accounting, Mobde3 or BiBo', async () => {
  await key('mahfouz', { insights: ['crm'] });
  const tools = await names(user('mahfouz'));
  assert.deepEqual(tools, ['insights_get', 'insights_list_endpoints', 'insights_list_surfaces', 'insights_read'].sort());
  const [, read] = (await access.gatewayToolsForUser(user('mahfouz'), gateway)).filter((tool) => ['insights_list_surfaces', 'insights_read'].includes(tool.name));
  const readTool = (await access.gatewayToolsForUser(user('mahfouz'), gateway)).find((tool) => tool.name === 'insights_read');
  assert.ok((await readTool.run({ surface: 'lost', view: 'team' }, {}))[RAW_RESULT]);
  await assert.rejects(() => readTool.run({ surface: 'accounting' }, {}), /لا تملك صلاحية/);
  await assert.rejects(() => readTool.run({ surface: 'campaigns' }, {}), /does not include/);
  assert.ok(read);
});

test('listings show only what the key may read', async () => {
  const tools = await access.gatewayToolsForUser(user('mahfouz'), gateway);
  const surfaces = JSON.parse((await tools.find((tool) => tool.name === 'insights_list_surfaces').run({}, {}))[RAW_RESULT].content[0].text);
  assert.deepEqual(surfaces.surfaces.map((surface) => surface.id), ['teams', 'lost']);
  const endpoints = JSON.parse((await tools.find((tool) => tool.name === 'insights_list_endpoints').run({}, {}))[RAW_RESULT].content[0].text);
  assert.deepEqual(endpoints.endpoints.map((entry) => entry.path), ['/api/teams', '/api/lost']);
  const get = tools.find((tool) => tool.name === 'insights_get');
  await assert.rejects(() => get.run({ endpoint: '/api/profitability' }, {}), /does not include/);
});

test('a marketing key gets Mobde3 analytics but not its calendar, files or drafts; BiBo only with its own section', async () => {
  await key('mai', { insights: ['marketing'], pulse: ['analytics'] });
  const tools = await names(user('mai', { department: 'marketing' }));
  assert.ok(tools.includes('pulse_overview') && tools.includes('pulse_list_posts'));
  assert.ok(!tools.includes('pulse_calendar') && !tools.includes('pulse_create_draft') && !tools.includes('pulse_content_media'));
  assert.ok(!tools.some((name) => name.startsWith('bibo_')));
  await key('mai', { bibo: ['productivity'] });
  assert.ok((await names(user('mai', { department: 'marketing' }))).includes('bibo_team_day'), 'a second key adds to the first');
});

test('actions only when the key allows them', async () => {
  await key('sara', { insights: null });
  assert.ok(!(await names(user('sara'))).includes('insights_refresh_data'));
  await key('sara', { insights: null, actions: true });
  assert.ok((await names(user('sara'))).includes('insights_refresh_data'));
});

test('a revoked or expired key gives nothing; a key linked to someone else gives nothing', async () => {
  const revoked = await key('omar', { insights: null });
  await keys.revokeKey(revoked.key.id, 'engosoft', 'admin');
  assert.deepEqual(await names(user('omar')), []);
  await key('hana', { insights: null }, { expiresAt: new Date(Date.now() - 1000).toISOString() });
  assert.deepEqual(await names(user('hana')), []);
  await key('someone-else', { insights: null });
  assert.deepEqual(await names(user('mona')), []);
});

test('a key links to an account only when an admin says so, and can be unlinked', async () => {
  const unlinked = await keys.createKey({ name: 'Eyad dashboard', scopes: { insights: ['crm'] }, createdBy: 'admin', organizationId: 'engosoft' });
  assert.equal(unlinked.key.userId, null);
  assert.deepEqual(await names(user('eyad')), [], 'a name is never enough');
  await keys.linkKey(unlinked.key.id, 'engosoft', 'eyad', 'admin');
  assert.ok((await names(user('eyad'))).includes('insights_read'));
  await keys.linkKey(unlinked.key.id, 'engosoft', null, 'admin');
  assert.deepEqual(await names(user('eyad')), []);
});
