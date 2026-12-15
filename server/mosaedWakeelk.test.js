/**
 * The pieces of Mosaed-on-Wakeelk that need no server: the per-turn
 * credential, the agent specs built from today's prompt and tools, the Bridge
 * reply parser, and the eval set's routes.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { SignJWT } from 'jose';

process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-mosaed-wakeelk-unit-'));
process.env.SSO_SECRET = 'unit-test-sso-secret-1234567890';
delete process.env.MOSAED_TOOLS_SECRET;
delete process.env.PUBLIC_URL;
delete process.env.MOSAED_QODO_URL;
for (const key of ['INSIGHTS_MCP_URL', 'PULSE_MCP_URL', 'BIBO_MCP_URL', 'INSIGHTS_HUB_URL']) delete process.env[key];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { mintToolCredential, verifyToolCredential, TOOLS_AUDIENCE } = await import('./agent/wakeelk/credential.js');
const { mainRules, WORKSPACE_TOOLS, DASHBOARD_ACTIONS } = await import('./agent/wakeelk/spec.js');
const { readTurn } = await import('./agent/wakeelk/client.js');
const { mosaedBackend } = await import('./agent/wakeelk/brain.js');
const { PROMPT_RULES } = await import('./agent/prompt.js');
const { LITE_TOOLS, wantsLite, CHAT_RUNS_IMMEDIATELY } = await import('./agent/chatAgent.js');
const { toolDefinitionsFor } = await import('./agent/tools.js');

const person = { id: 'u-1', email: 'Mai@Engosoft.com', role: 'member', department: 'sales', name: 'مي' };

test('a credential names the person and its scope, and dies with its turn', async () => {
  const minted = await mintToolCredential(person, { conversationId: 'conv-1', scope: 'lite' });
  const read = await verifyToolCredential(minted.token);
  assert.deepEqual({ ...read, jti: undefined }, { email: 'mai@engosoft.com', userId: 'u-1', scope: 'lite', conversationId: 'conv-1', jti: undefined });
  assert.ok(await verifyToolCredential(`Bearer ${minted.token}`), 'the Authorization form works too');
  minted.release();
  assert.equal(await verifyToolCredential(minted.token), null, 'refused once the turn ended');
});

test('a credential is refused with another secret, another audience, or past its life', async () => {
  const key = new TextEncoder().encode(process.env.SSO_SECRET);
  const sign = (audience, expires = '5m', jti = 'x') => new SignJWT({ uid: 'u-1', scope: 'full' }).setProtectedHeader({ alg: 'HS256' }).setIssuer('qodo-mosaed').setAudience(audience).setSubject('mai@engosoft.com').setJti(jti).setIssuedAt().setExpirationTime(expires).sign(key);
  assert.equal(await verifyToolCredential(await sign('qodo-agent-bridge')), null);
  assert.equal(await verifyToolCredential(await sign(TOOLS_AUDIENCE)), null, 'not minted by this process');
  const minted = await mintToolCredential(person, { seconds: 99_999 });
  const payload = JSON.parse(Buffer.from(minted.token.split('.')[1], 'base64url').toString());
  assert.ok(payload.exp - payload.iat <= 15 * 60, 'never more than 15 minutes');
  await assert.rejects(mintToolCredential(person, { scope: 'admin' }));
  minted.release();
});

test('the backend stays local unless asked, configured, and (in a pilot) listed', () => {
  const saved = { ...process.env };
  try {
    delete process.env.MOSAED_BACKEND;
    assert.equal(mosaedBackend(person), 'local');
    process.env.MOSAED_BACKEND = 'wakeelk';
    assert.equal(mosaedBackend(person), 'local', 'no Wakeelk configured');
    process.env.WAKEELK_BRIDGE_URL = 'https://wakeelk.example/v1/bridge';
    process.env.WAKEELK_MOSAED_KEY = 'k';
    assert.equal(mosaedBackend(person), 'wakeelk');
    process.env.MOSAED_WAKEELK_USERS = 'someone@engosoft.com';
    assert.equal(mosaedBackend(person), 'local');
    process.env.MOSAED_WAKEELK_USERS = 'someone@engosoft.com, mai@engosoft.com';
    assert.equal(mosaedBackend(person), 'wakeelk');
    process.env.WAKEELK_BRIDGE_URL = 'http://wakeelk.example/v1/bridge';
    assert.equal(mosaedBackend(person), 'local', 'never plain http to another host');
  } finally {
    for (const key of ['MOSAED_BACKEND', 'WAKEELK_BRIDGE_URL', 'WAKEELK_MOSAED_KEY', 'MOSAED_WAKEELK_USERS']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test('the main instructions are today\'s rules with only the panel card and the repeated "Answers" taken out', () => {
  const rules = mainRules();
  assert.ok(!rules.includes('## Answers'));
  assert.ok(!rules.includes('confirmation card'));
  assert.ok(rules.includes('it runs immediately (their own words are the go-ahead)'));
  assert.equal(rules.split('**Always answer in Arabic**').length, 2, 'the Arabic rule kept exactly once');
  // Everything else is word for word.
  const before = PROMPT_RULES.slice(0, PROMPT_RULES.indexOf('## How you sound'));
  assert.ok(rules.startsWith(before.replace(/in Qodo Chat it runs immediately[^]*?in text as well\./, 'it runs immediately (their own words are the go-ahead) — do not ask "shall I?" in text as well.')));
  assert.throws(() => mainRules('something else entirely'), /rule 4 changed/);
});

test('the specs list every tool the in-house agent has, pinned, on terra and luna, never Sol', async () => {
  const { buildAll } = await import('../scripts/wakeelk-mosaed.mjs');
  const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, 'wakeelk/gateway-tools.pinned.json'), 'utf8'));
  const { main, lite } = await buildAll();
  assert.equal(main.model.id, 'gpt-6.1-terra');
  assert.equal(lite.model.id, 'gpt-6-luna');
  assert.doesNotMatch(JSON.stringify([main.model, lite.model]), /sol/i);
  for (const tool of [...main.tools, ...lite.tools]) {
    assert.ok(tool.allow.length >= 1 && tool.allow.length <= 50, `${tool.name}: ${tool.allow.length} names`);
    assert.match(tool.url, /^https:\/\/.+\/api\/agent-tools\/mcp/);
    assert.deepEqual(tool.headers, { 'X-Qodo-User-Token': { endUser: 'credential' } }, 'the person\'s credential, as a header only');
    assert.deepEqual(tool.pinned.map((pin) => pin.name), tool.allow, `${tool.name}: one pin per allowed tool`);
    for (const pin of tool.pinned) assert.match(pin.hash, /^[0-9a-f]{64}$/);
    assert.equal(tool.resultChars, 24_000);
    assert.equal(tool.timeoutMs, 180_000, 'the approved 180 s for slow dashboard reads');
  }
  assert.ok(main.instructions.length <= 40_000 && lite.instructions.length <= 40_000);
  // Every workspace tool an owner gets today (with Qodo Chat connected), nothing more.
  const owner = await toolDefinitionsFor({ id: 'o', role: 'admin', department: 'general', email: 'o@x' }, { chat: { db: {}, service: {} } });
  assert.deepEqual([...WORKSPACE_TOOLS].sort(), owner.map((tool) => tool.name).sort());
  // The dashboards: every pinned tool. Nothing waits for «موافق» — the owner's writes included (Eyad, 2026-12-15).
  const allowed = main.tools.flatMap((tool) => tool.allow);
  for (const upstream of pinned.upstreams) for (const tool of upstream.tools) assert.ok(allowed.includes(tool.name), tool.name);
  for (const name of DASHBOARD_ACTIONS) assert.ok(main.tools.find((tool) => tool.name === 'dash').allow.includes(name), name);
  assert.deepEqual(main.tools.map((tool) => tool.name), ['ws', 'dash']);
  assert.ok([...main.tools, ...lite.tools].every((tool) => tool.approval === 'never'));
  assert.deepEqual([...lite.tools[0].allow].sort(), [...LITE_TOOLS].sort());
});

test('the model reads every tool by the name Wakeelk gives it (<entry>_<tool>)', async () => {
  const { buildAll } = await import('../scripts/wakeelk-mosaed.mjs');
  const { main, lite } = await buildAll();
  // No bare tool name is left in the instructions or the pinned descriptions…
  const bare = new RegExp(`(?<![a-z0-9_])(${WORKSPACE_TOOLS.join('|')})(?![a-z0-9_])`);
  for (const spec of [main, lite]) {
    assert.doesNotMatch(spec.instructions, bare, `${spec.name}: a bare tool name`);
    for (const tool of spec.tools) for (const pin of tool.pinned) assert.doesNotMatch(pin.description, bare, `${pin.name}: a bare tool name`);
  }
  // …and every prefixed name it reads is one it can call.
  const callable = new Set(main.tools.flatMap((tool) => tool.allow.map((name) => `${tool.name}_${name}`)));
  for (const name of main.instructions.match(/\b(ws|dash)_[a-z0-9_]+/g)) assert.ok(callable.has(name), name);
  const liteCallable = new Set(lite.tools[0].allow.map((name) => `ws_${name}`));
  for (const name of lite.instructions.match(/\bws_[a-z0-9_]+/g)) assert.ok(liteCallable.has(name), `lite reads ${name} but cannot call it`);
});

test('the pins are Wakeelk\'s: the subset schema, and the hash of the listing', async () => {
  const { pinTool, normalizeInputSchema, toolHash } = await import('./agent/wakeelk/pin.js');
  const raw = { type: 'object', properties: { a: { type: ['string', 'null'], default: 'x', title: 'A', format: 'email' }, b: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 3 }] } }, required: ['a', 'zz'], additionalProperties: false };
  assert.deepEqual(normalizeInputSchema(raw), { type: 'object', properties: { a: { type: ['string', 'null'], description: 'A', format: 'email' }, b: { type: 'integer', minimum: 3 } }, required: ['a'] });
  const pin = pinTool({ name: 't', description: 'call search_tasks', inputSchema: raw }, (text) => text.replace('search_tasks', 'ws_search_tasks'));
  assert.equal(pin.description, 'call ws_search_tasks');
  assert.equal(pin.hash, toolHash({ name: 't', description: 'call search_tasks', inputSchema: raw }), 'the hash is of what the server lists, not of the rewritten text');
});

test('the per-person context stays inside ADR-107\'s 4 000-character block', async () => {
  const { personContext, endUser, CONTEXT_BUDGET } = await import('./agent/wakeelk/brain.js');
  await (await import('./store.js')).getStore();
  for (const user of [
    { id: 'c-a', name: 'إياد صوفيان', role: 'admin', department: 'general', email: 'a@x' },
    { id: 'c-m', name: 'مي أحمد', role: 'member', department: 'sales', email: 'm@x' },
    { id: 'c-g', name: 'هاني سمير', role: 'manager', department: 'marketing', email: 'g@x' },
  ]) {
    const recent = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'نص '.repeat(200) }));
    for (const tier of ['full', 'lite']) {
      const context = await personContext(user, { tier, recent });
      const block = JSON.stringify(endUser(user, context, { token: 't' }).attributes);
      assert.ok(block.length <= CONTEXT_BUDGET, `${user.role} ${tier}: ${block.length} characters`);
      assert.doesNotMatch(context, /How to run it/, 'the check-in rules are in the instructions, not the context');
    }
  }
});

test('the committed specs are what the build makes', async () => {
  const { buildAll } = await import('../scripts/wakeelk-mosaed.mjs');
  const built = await buildAll();
  assert.equal(fs.readFileSync(path.join(ROOT, 'wakeelk/mosaed.agent.json'), 'utf8'), `${JSON.stringify(built.main, null, 2)}\n`, 'run: node scripts/wakeelk-mosaed.mjs build');
  assert.equal(fs.readFileSync(path.join(ROOT, 'wakeelk/mosaed-lite.agent.json'), 'utf8'), `${JSON.stringify(built.lite, null, 2)}\n`, 'run: node scripts/wakeelk-mosaed.mjs build');
});

test('a Wakeelk turn reads back as text, blocks and waiting actions', () => {
  const done = readTurn({ status: 'completed', messages: [
    { payload: { type: 'text', text: 'أول سطر' } },
    { payload: { type: 'custom', name: 'qodo.blocks', data: [{ type: 'stats', items: [] }] } },
    { payload: { type: 'text', text: 'تاني سطر' } },
  ], events: [] });
  assert.equal(done.text, 'أول سطر\n\nتاني سطر');
  assert.deepEqual(done.blocks, [{ type: 'stats', items: [] }]);
  assert.equal(done.approval, null);
  const waiting = readTurn({ status: 'waiting', messages: [], events: [{ type: 'agent.approval_required', data: { actions: [{ callId: 'c1', tool: 'pulse_create_draft', input: { text: 'x' } }] } }] });
  assert.deepEqual(waiting.approval, [{ callId: 'c1', name: 'pulse_create_draft', args: { text: 'x' } }]);
  assert.equal(readTurn({ status: 'failed', messages: [], events: [] }).failed, true);
});

test('the eval set has ≥40 real cases and its routes are the router\'s', () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, 'wakeelk/eval/cases.json'), 'utf8'));
  assert.ok(cases.length >= 40, `${cases.length} cases`);
  assert.equal(new Set(cases.map((item) => item.id)).size, cases.length);
  for (const category of ['tasks', 'attendance', 'sales_kpi', 'sales', 'permissions', 'dialect', 'quick']) assert.ok(cases.some((item) => item.category === category), category);
  for (const item of cases.filter((entry) => entry.route !== 'quick')) {
    const lite = wantsLite([].concat(item.ask).at(-1), { checkinWaiting: Boolean(item.checkin) });
    assert.equal(lite ? 'lite' : 'full', item.route, item.id);
  }
});

test('in chat no write waits for «موافق» — on either brain (Eyad, 2026-12-15)', async () => {
  const { WRITE_TOOLS } = await import('./agent/tools.js');
  const owner = await toolDefinitionsFor({ id: 'o2', role: 'admin', department: 'general', email: 'o2@x' }, { chat: { db: {}, service: {} } });
  const writes = new Set([...WRITE_TOOLS, ...owner.filter((tool) => tool.write).map((tool) => tool.name)]);
  for (const name of writes) assert.ok(CHAT_RUNS_IMMEDIATELY.has(name), `${name} would wait for «موافق» in chat`);
});
