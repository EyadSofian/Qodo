/**
 * The standalone chat's side of the agent link (server/chat/agentLink.js):
 * Qodo Assistant there forwards to the workspace agent with a signed request,
 * posts the answer, tells people without a workspace account so plainly, and
 * accepts the daily check-in only when the workspace signed it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_BRIDGE_AUDIENCE, CHAT_BRIDGE_AUDIENCE, signBridgeRequest, verifyBridgeRequest } from './chat/bridge.js';
import { agentLinkConfig, createAgentLink, notLinkedText } from './chat/agentLink.js';

const SECRET = 'shared-sso-secret-0123456789abcdef';
const sara = { id: 'acc-1', orgId: 'default', name: 'Sara', email: 'sara@engosoft.test' };

function fakeChat() {
  const posted = [];
  return {
    posted,
    chat: {
      service: {
        people: async () => new Map(),
        sendMessage: async (user, conversationId, { body }, options) => (posted.push({ to: user.id, conversationId, body, meta: options.meta }), { id: `m${posted.length}` }),
        ensureAssistantConversation: async (user) => `assistant-${user.id}`,
      },
      realtime: { publish() {} },
      db: { row: async (_sql, [email]) => (email === sara.email ? { id: sara.id, org_id: 'default' } : null) },
      adapter: { directory: async () => [sara] },
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('linked only when the chat trusts a workspace for sign-in', () => {
  assert.equal(agentLinkConfig({}).enabled, false);
  assert.equal(agentLinkConfig({ CHAT_SSO_HUB_ORIGIN: 'https://qodo.example/x' }).enabled, false, 'no secret, no link');
  const config = agentLinkConfig({ CHAT_SSO_HUB_ORIGIN: 'https://qodo.example/x', CHAT_SSO_SECRET: SECRET });
  assert.deepEqual([config.enabled, config.hub], [true, 'https://qodo.example']);
});

test('a message to Qodo Assistant goes to the workspace signed for that person, and the answer is posted', async () => {
  const { chat, posted } = fakeChat();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, email: await verifyBridgeRequest(SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: init.headers.Authorization, rawBody: init.body }), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ text: 'تمام يا سارة، سجّلت خطة النهارده.', pendingAction: false }), { status: 200 });
  };
  const link = createAgentLink({ chat, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, fetchImpl, log: { warn() {} } });
  assert.equal(await link.onAssistantMessage({ user: sara, conversation: { id: 'c1' }, message: { senderId: sara.id, body: 'النهارده هخلّص شاشة الدخول' } }), true);
  await settle();
  assert.equal(calls[0].url, 'https://qodo.example/api/agent-bridge/turn');
  assert.equal(calls[0].email, sara.email, 'signed for the person who wrote');
  assert.equal(calls[0].body.text, 'النهارده هخلّص شاشة الدخول');
  assert.deepEqual([posted[0].conversationId, posted[0].body], ['c1', 'تمام يا سارة، سجّلت خطة النهارده.']);
});

test('no workspace account with that e-mail: a plain explanation, not "AI is not enabled"', async () => {
  const { chat, posted } = fakeChat();
  const link = createAgentLink({ chat, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, fetchImpl: async () => new Response('{"error":"unknown_user"}', { status: 404 }), log: { warn() {} } });
  await link.onAssistantMessage({ user: sara, conversation: { id: 'c1' }, message: { senderId: sara.id, body: 'الو' } });
  await settle();
  assert.equal(posted[0].body, notLinkedText(sara.email));
  assert.equal(posted[0].meta.template, undefined);
});

test('the workspace being down is an error message, never silence', async () => {
  const { chat, posted } = fakeChat();
  const link = createAgentLink({ chat, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, log: { warn() {} } });
  await link.onAssistantMessage({ user: sara, conversation: { id: 'c1' }, message: { senderId: sara.id, body: 'الو' } });
  await settle();
  assert.equal(posted[0].meta.template, 'ai_error');
});

function call(route, { headers = {}, body }) {
  const rawBody = body;
  const req = { rawBody, body: JSON.parse(rawBody), get: (name) => Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] };
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { resolve({ status: this.statusCode, value }); } };
    route[1](req, res);
  });
}

test('a check-in message is posted only when the workspace signed it, and only to that person', async () => {
  const { chat, posted } = fakeChat();
  const link = createAgentLink({ chat, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, log: { warn() {} } });
  const good = await signBridgeRequest(SECRET, { audience: CHAT_BRIDGE_AUDIENCE, email: sara.email, payload: { body: 'صباح الخير يا سارة', meta: { checkin: 'morning', day: '2026-12-08' } } });
  const ok = await call(link.deliveryRoute, { headers: good.headers, body: good.body });
  assert.equal(ok.status, 200);
  assert.deepEqual([posted[0].to, posted[0].conversationId, posted[0].body, posted[0].meta.checkin], [sara.id, 'assistant-acc-1', 'صباح الخير يا سارة', 'morning']);

  const wrongAudience = await signBridgeRequest(SECRET, { audience: AGENT_BRIDGE_AUDIENCE, email: sara.email, payload: { body: 'x' } });
  assert.equal((await call(link.deliveryRoute, { headers: wrongAudience.headers, body: wrongAudience.body })).status, 401);
  assert.equal((await call(link.deliveryRoute, { headers: good.headers, body: JSON.stringify({ body: 'something else' }) })).status, 401, 'other text than was signed');
  const stranger = await signBridgeRequest(SECRET, { audience: CHAT_BRIDGE_AUDIENCE, email: 'nobody@engosoft.test', payload: { body: 'x' } });
  assert.equal((await call(link.deliveryRoute, { headers: stranger.headers, body: stranger.body })).status, 404);
  assert.equal(posted.length, 1);
});

test('the standalone chat names the conversation, passes the answer\'s blocks on, and transcribes through the workspace', async () => {
  const { chat, posted } = fakeChat();
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, email: await verifyBridgeRequest(SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: init.headers.Authorization, rawBody: init.body }), body });
    if (url.endsWith('/transcribe')) return Response.json({ text: 'كام ليد النهارده؟' });
    return Response.json({ text: 'جالنا 40 ليد.', pendingAction: true, blocks: [{ type: 'stats', items: [{ label: 'الليدز', value: '40' }] }, { type: 'evil', html: '<script>' }] });
  };
  const link = createAgentLink({ chat, config: { hub: 'https://qodo.example', secret: SECRET, enabled: true }, fetchImpl, log: { warn() {} } });
  await link.onAssistantMessage({ user: sara, conversation: { id: 'conv-7' }, message: { senderId: sara.id, body: 'كام ليد؟' } });
  await settle();
  assert.equal(calls[0].body.conversationId, 'conv-7', 'each conversation keeps its own memory in the workspace');
  assert.deepEqual(posted[0].meta.blocks, [{ type: 'stats', items: [{ label: 'الليدز', value: '40' }] }], 'only valid blocks pass');

  const heard = await link.transcribe(sara, Buffer.from('audio-bytes'), 'audio/webm');
  assert.deepEqual(heard, { text: 'كام ليد النهارده؟' });
  const transcribe = calls.find((call) => call.url === 'https://qodo.example/api/agent-bridge/transcribe');
  assert.equal(transcribe.email, sara.email);
  assert.equal(Buffer.from(transcribe.body.audio, 'base64').toString(), 'audio-bytes');
});
