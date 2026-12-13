/**
 * Mosaed on phones: what made the app "drop" (2026-12-13), and voice AI for
 * management only.
 *
 * - Two servers sign and check bridge tokens; a clock a second ahead made a
 *   fresh token look issued in the future and refused (random 401s).
 * - A workspace 401 on an app tab was passed to the phone, which took it as
 *   "signed out" and showed the login screen.
 * - Transcription used OPENAI_API_KEY, which had run out of credit.
 * - Talking to Mosaed by voice: admins (the admin pages) only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import express from 'express';
import { AGENT_BRIDGE_AUDIENCE, APP_BRIDGE_AUDIENCE, signBridgeRequest, verifyBridgeRequest } from './chat/bridge.js';
import { createAgentLink } from './chat/agentLink.js';
import { createAppLink } from './chat/appLink.js';
import { transcriptionConfig } from './agent/transcribe.js';
import { PERMISSIONS, canUseVoiceAI } from '../shared/permissions.js';

const SECRET = 'shared-sso-secret-0123456789abcdef';
const sara = { id: 'acc-1', orgId: 'default', name: 'Sara', email: 'sara@engosoft.test' };

async function tokenFrom(clockOffsetSeconds, body) {
  const crypto = await import('node:crypto');
  const now = Math.floor(Date.now() / 1000) + clockOffsetSeconds;
  return new SignJWT({ h: crypto.createHash('sha256').update(body).digest('base64url') })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('qodo-bridge')
    .setAudience(AGENT_BRIDGE_AUDIENCE)
    .setSubject(sara.email)
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(new TextEncoder().encode(SECRET));
}

test('a bridge token from a server whose clock runs a few seconds ahead is still accepted', async () => {
  const body = JSON.stringify({ text: 'hi' });
  for (const ahead of [1, 2, 10]) {
    const token = await tokenFrom(ahead, body);
    const email = await verifyBridgeRequest(SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: `Bearer ${token}`, rawBody: body });
    assert.equal(email, sara.email, `${ahead}s ahead`);
  }
});

test('an old bridge token is still refused, and so is one for other text', async () => {
  const body = JSON.stringify({ text: 'hi' });
  const stale = await tokenFrom(-180, body);
  assert.equal(await verifyBridgeRequest(SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: `Bearer ${stale}`, rawBody: body }), null);
  const { headers } = await signBridgeRequest(SECRET, { audience: AGENT_BRIDGE_AUDIENCE, email: sara.email, payload: { text: 'hi' } });
  assert.equal(await verifyBridgeRequest(SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: headers.Authorization, rawBody: '{"text":"other"}' }), null);
});

test('a workspace 401 on an app tab is not passed to the phone as "signed out"', async () => {
  const chat = { adapter: { authenticate: async () => sara } };
  const fetchImpl = async () => new Response('{"error":"unauthorized"}', { status: 401 });
  const link = createAppLink({ chat, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, fetchImpl, log: { warn() {} } });
  const app = express();
  app.use('/api/chat/app', link.router);
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/chat/app/attendance`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'workspace_unreachable' });
  } finally {
    server.close();
  }
});

test('the app tabs are signed for the person (and the workspace accepts them)', async () => {
  const { headers, body } = await signBridgeRequest(SECRET, { audience: APP_BRIDGE_AUDIENCE, email: sara.email, payload: { op: 'leave' } });
  assert.equal(await verifyBridgeRequest(SECRET, { audience: APP_BRIDGE_AUDIENCE, authorization: headers.Authorization, rawBody: body }), sara.email);
});

test('transcription uses the agent\'s key before OPENAI_API_KEY', () => {
  const env = { AGENT_PROVIDER: 'openai', AGENT_API_KEY: 'agent-key', OPENAI_API_KEY: 'old-key' };
  assert.equal(transcriptionConfig(env).apiKey, 'agent-key');
  assert.equal(transcriptionConfig({ ...env, AGENT_TRANSCRIBE_API_KEY: 'voice-key' }).apiKey, 'voice-key');
  assert.equal(transcriptionConfig({ OPENAI_API_KEY: 'old-key' }).apiKey, 'old-key', 'still works with only OPENAI_API_KEY');
  assert.equal(transcriptionConfig({}).enabled, false);
});

test('voice AI is for whoever has the admin pages, nobody else', () => {
  const person = (extra) => ({ id: 'u', email: 'x@e.test', status: 'active', ...extra });
  assert.equal(canUseVoiceAI(person({ role: 'admin' })), true);
  assert.equal(canUseVoiceAI(person({ role: 'manager' })), false, 'a department manager has no admin pages');
  assert.equal(canUseVoiceAI(person({ role: 'member' })), false);
  assert.equal(canUseVoiceAI(person({ role: 'viewer' })), false);
  assert.equal(canUseVoiceAI(person({ role: 'member', permissions: [PERMISSIONS.APPS_VIEW, PERMISSIONS.SETTINGS_MANAGE] })), true, 'granted workspace settings');
  assert.equal(canUseVoiceAI(person({ role: 'member', permissions: [PERMISSIONS.APPS_VIEW, PERMISSIONS.USERS_MANAGE] })), true, 'granted user management');
  assert.equal(canUseVoiceAI(person({ role: 'admin', status: 'disabled' })), false);
  assert.equal(canUseVoiceAI(null), false);
});

test('the standalone app asks the workspace who may talk by voice, and says what each recording is for', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, email: await verifyBridgeRequest(SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: init.headers.Authorization, rawBody: init.body }) });
    if (url.endsWith('/voice-access')) return Response.json({ allowed: false });
    return Response.json({ text: 'تمام' });
  };
  const chat = { service: {}, realtime: { publish() {} } };
  const link = createAgentLink({ chat, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, fetchImpl, log: { warn() {} } });
  assert.equal(await link.voiceAccess(sara), false);
  assert.equal(await link.voiceAccess(sara), false);
  assert.equal(calls.filter((call) => call.url.endsWith('/voice-access')).length, 1, 'cached for a few minutes');
  assert.equal(calls[0].email, sara.email);

  await link.transcribe(sara, Buffer.from('audio'), 'audio/mp4', 'note');
  await link.transcribe(sara, Buffer.from('audio'), 'audio/mp4');
  const purposes = calls.filter((call) => call.url.endsWith('/transcribe')).map((call) => call.body.purpose);
  assert.deepEqual(purposes, ['note', 'assistant'], 'no purpose means talking to Mosaed (the guarded one)');
});

test('a task raised in the «مساعد» app goes to Qodo Task Management as the person, for the assignee by e-mail', async () => {
  const calls = [];
  let reply = { status: 200, body: { externalId: 't-42', externalRef: 'SAL-42', notifiesAssignee: true } };
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), email: await verifyBridgeRequest(SECRET, { audience: APP_BRIDGE_AUDIENCE, authorization: init.headers.Authorization, rawBody: init.body }) });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  };
  const link = createAppLink({ chat: { adapter: {} }, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, fetchImpl, log: { warn() {} } });
  const omar = { id: 'acc-2', email: 'Omar@Engosoft.test', name: 'Omar' };
  const out = await link.createTask(sara, { title: 'تقرير المبيعات', details: 'قبل الخميس', dueDate: '2026-12-17', priority: 'high', assignee: omar });
  assert.deepEqual(out, { externalId: 't-42', externalRef: 'SAL-42', externalUrl: 'https://qodo.example/tasks?task=t-42', notifiesAssignee: true });
  assert.equal(calls[0].url, 'https://qodo.example/api/app-bridge');
  assert.equal(calls[0].email, sara.email, 'signed as the person raising it — Task Management applies their rules');
  assert.deepEqual(calls[0].body, { op: 'task.create', title: 'تقرير المبيعات', details: 'قبل الخميس', dueDate: '2026-12-17', priority: 'high', assigneeEmail: 'Omar@Engosoft.test' });

  reply = { status: 404, body: { error: 'assignee_not_linked' } };
  assert.equal(await link.createTask(sara, { title: 'x', assignee: omar }), null, 'not in Qodo: stays a chat task');

  reply = { status: 403, body: { error: 'task_other_department' } };
  await assert.rejects(link.createTask(sara, { title: 'x', assignee: omar }), (error) => error.code === 'task_other_department' && error.status === 403);

  reply = { status: 401, body: { error: 'unauthorized' } };
  await assert.rejects(link.createTask(sara, { title: 'x', assignee: omar }), (error) => error.code === 'workspace_unreachable' && error.status === 502, 'never a 401 the phone reads as signed out');

  const unlinked = createAppLink({ chat: { adapter: {} }, config: { hub: null, secret: null, enabled: false }, fetchImpl, log: { warn() {} } });
  assert.equal(await unlinked.createTask(sara, { title: 'x', assignee: omar }), null);
});
