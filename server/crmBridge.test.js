/**
 * Odoo's CRM AI → Mosaed (server/crmBridge.js), and Mosaed → Odoo (server/agent/crmTools.js): only a fresh, signed
 * request is accepted; each person gets the message once (chat + bell/push), whatever Odoo retries; unknown or
 * disabled accounts are skipped and reported; Mosaed's questions go to Odoo signed, with the asker's e-mail.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-crm-bridge-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;
process.env.CRM_BRIDGE_SECRET = 'test-secret-0123456789abcdef';

const store = await import('./store.js');
const { createCrmBridgeRouter, signCrm, verifyCrm } = await import('./crmBridge.js');
const { askCrm, crmTools } = await import('./agent/crmTools.js');

const sabreen = { id: 'u-sabreen', name: 'Sabreen', email: 'sabreen.ibrahim@engosoft.com', role: 'member', status: 'active' };
const manager = { id: 'u-manager', name: 'Manager', email: 'manager@engosoft.com', role: 'manager', status: 'active' };
const gone = { id: 'u-gone', name: 'Gone', email: 'gone@engosoft.com', role: 'member', status: 'disabled' };
for (const user of [sabreen, manager, gone]) await store.create('users', user);

const chats = [];
const bells = [];
const app = express();
app.use('/api/crm-bridge', createCrmBridgeRouter({
  deliverAssistant: async (user, text, meta) => chats.push({ to: user.id, text, meta }),
  notifyImpl: async (row) => bells.push(row),
  log: { warn() {} },
}));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => {
  server.close();
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

const PATH = '/api/crm-bridge/event';
function post(payload, { secret = process.env.CRM_BRIDGE_SECRET, ts = String(Math.floor(Date.now() / 1000)), signature } = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  return fetch(base + PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Engo-Timestamp': ts, 'X-Engo-Signature': signature ?? signCrm(secret, ts, Buffer.concat([Buffer.from(PATH), body])) },
    body,
  });
}

const agreed = {
  id: 'followup_agreed:41', event: 'followup_agreed', to: ['SABREEN.ibrahim@engosoft.com'], title: 'ميعاد مع Kawkab',
  text: 'اتفقت مع **Kawkab** على مكالمة **الاثنين 21 ديسمبر · 3:28 م**.', link: 'https://odoo.test/web#id=306', level: 'info',
};

test('a request without the right signature, or too old, is refused', async () => {
  assert.equal((await post(agreed, { secret: 'wrong-secret-0123456789' })).status, 401);
  assert.equal((await post(agreed, { signature: 'nothex' })).status, 401);
  assert.equal((await post(agreed, { ts: String(Math.floor(Date.now() / 1000) - 3600) })).status, 401);
  assert.equal(chats.length + bells.length, 0);
});

test('the salesperson gets it in Mosaed and as a notification, once', async () => {
  const first = await (await post(agreed)).json();
  assert.deepEqual(first.delivered, ['sabreen.ibrahim@engosoft.com']);
  assert.equal(chats.length, 1);
  assert.equal(chats[0].to, sabreen.id);
  assert.match(chats[0].text, /\*\*Kawkab\*\*/);
  assert.equal(bells.length, 1);
  assert.equal(bells[0].type, 'crm.followup_agreed');
  assert.doesNotMatch(bells[0].body, /\*\*/, 'the bell and the phone get plain text');
  assert.equal(bells[0].link, agreed.link);
  await post(agreed); // Odoo retries
  assert.equal(chats.length, 1);
  assert.equal(bells.length, 1);
});

test('management alert: active people get it, unknown and disabled accounts are reported', async () => {
  const out = await (await post({ ...agreed, id: 'followup_missed:41:missed', event: 'followup_missed', to: [manager.email, gone.email, 'nobody@engosoft.com'], level: 'alert' })).json();
  assert.deepEqual(out.delivered, [manager.email]);
  assert.deepEqual(out.unknown.sort(), [gone.email, 'nobody@engosoft.com']);
  assert.equal(bells.at(-1).type, 'crm.followup_missed');
});

test('a malformed event is refused', async () => {
  assert.equal((await post({ ...agreed, id: 'x:1', to: [] })).status, 400);
  assert.equal((await post({ ...agreed, id: 'x:2', text: '' })).status, 400);
});

test('the signature check is the same both ways', () => {
  const body = Buffer.from('{"a":1}');
  const ts = '1766300000';
  const signature = signCrm('k'.repeat(20), ts, Buffer.concat([Buffer.from('/p'), body]));
  assert.equal(verifyCrm('k'.repeat(20), { ts, signature, path: '/p', rawBody: body, now: 1766300000 * 1000 }), true);
  assert.equal(verifyCrm('k'.repeat(20), { ts, signature, path: '/other', rawBody: body, now: 1766300000 * 1000 }), false);
});

test('Mosaed asks Odoo signed, with the asker e-mail, and has no CRM tools when unconfigured', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), headers: init.headers, body: JSON.parse(init.body.toString()) };
    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  };
  const env = { ODOO_CRM_ASK_URL: 'https://odoo.test/engo_crm_ai/mosaed/ask/EngoSoft', CRM_BRIDGE_SECRET: process.env.CRM_BRIDGE_SECRET };
  assert.deepEqual(await askCrm(sabreen, 'my_today', {}, { env, fetchImpl }), { items: [] });
  assert.equal(seen.body.email, sabreen.email);
  assert.equal(seen.body.op, 'my_today');
  assert.equal(seen.headers['X-Engo-Signature'], signCrm(env.CRM_BRIDGE_SECRET, seen.headers['X-Engo-Timestamp'], Buffer.concat([Buffer.from('/engo_crm_ai/mosaed/ask/EngoSoft'), Buffer.from(JSON.stringify(seen.body))])));
  delete process.env.ODOO_CRM_ASK_URL;
  assert.deepEqual(crmTools(), []);
});
