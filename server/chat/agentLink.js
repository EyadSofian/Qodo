/**
 * Qodo Assistant in the standalone chat, answered by the Qodo agent.
 *
 * The standalone chat has its own accounts and database, so it cannot run the
 * workspace's agent. When it trusts a workspace for sign-in (CHAT_SSO_HUB_ORIGIN
 * and CHAT_SSO_SECRET), it also links Qodo Assistant to that workspace:
 *
 * - someone writes to Qodo Assistant here → the message goes to the workspace
 *   (POST /api/agent-bridge/turn, signed, naming them by e-mail) → the agent
 *   answers as the workspace user with that e-mail, with their permissions →
 *   the answer is posted here as Qodo Assistant;
 * - the workspace's daily check-in posts its morning and evening messages here
 *   (POST /api/chat/bridge/assistant, signed), so people see them in the app
 *   they actually use.
 *
 * Someone whose e-mail here has no workspace account is told so plainly,
 * instead of the "AI is not enabled" note.
 */

import { cleanBlocks } from '../../shared/chat/blocks.js';
import express from 'express';
import { ASSISTANT_ID, plainText } from '../../shared/chat/protocol.js';
import { AGENT_BRIDGE_AUDIENCE, CHAT_BRIDGE_AUDIENCE, OVERSIGHT_BRIDGE_AUDIENCE, keepRawBody, signBridgeRequest, verifyBridgeRequest } from './bridge.js';

const S = 'qodo_chat';

export function agentLinkConfig(env = process.env) {
  let hub = null;
  try {
    hub = env.CHAT_AGENT_URL || env.CHAT_SSO_HUB_ORIGIN ? new URL(env.CHAT_AGENT_URL || env.CHAT_SSO_HUB_ORIGIN).origin : null;
  } catch {
    hub = null;
  }
  const secret = env.CHAT_SSO_SECRET && env.CHAT_SSO_SECRET.length >= 16 ? env.CHAT_SSO_SECRET : null;
  return { hub, secret, enabled: Boolean(hub && secret) };
}

export function notLinkedText(email) {
  return (
    `حسابك هنا (${email}) مش لاقيله حساب في Qodo بنفس الإيميل، فمش هقدر أساعدك من هنا لسه.\n` +
    'اطلب من الأدمن يضيف الإيميل ده لحسابك في Qodo، أو اخرج وادخل تاني بزرار «الدخول بحساب Qodo».'
  );
}

const WIRE_TYPES = new Set(['image/png', 'application/pdf']);

export function createAgentLink({ chat, config = agentLinkConfig(), fetchImpl = globalThis.fetch, log = console } = {}) {
  const queues = new Map();

  /** Report files (PNG/PDF) the workspace sent as base64 → stored in this person's Mosaed chat → ids to attach. */
  async function attach(user, conversationId, files) {
    const ids = [];
    for (const file of (Array.isArray(files) ? files : []).slice(0, 3)) {
      if (!WIRE_TYPES.has(file?.mime) || typeof file?.data !== 'string') continue;
      const bytes = Buffer.from(file.data, 'base64');
      if (!bytes.length) continue;
      ids.push((await chat.files.upload(user, conversationId, { bytes, name: String(file.name || 'report').slice(0, 120), type: file.mime })).id);
    }
    return ids;
  }

  function enqueue(userId, work) {
    const previous = queues.get(userId) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(work);
    queues.set(userId, run);
    run.finally(() => {
      if (queues.get(userId) === run) queues.delete(userId);
    }).catch(() => {});
    return run;
  }

  const reply = async (user, conversationId, body, meta = {}, files = []) => {
    const fileIds = await attach(user, conversationId, files);
    return chat.service.sendMessage(user, conversationId, { body, ...(fileIds.length ? { fileIds } : {}) }, { asAssistant: true, internal: true, meta: { ...meta, assistantReply: true, agent: true } });
  };

  async function answer(user, conversationId, text) {
    const typing = setInterval(() => chat.realtime.publish([user.id], 'typing', { conversationId, userId: ASSISTANT_ID }), 3000);
    chat.realtime.publish([user.id], 'typing', { conversationId, userId: ASSISTANT_ID });
    try {
      const { body, headers } = await signBridgeRequest(config.secret, { audience: AGENT_BRIDGE_AUDIENCE, email: user.email, payload: { text, conversationId } });
      const response = await fetchImpl(`${config.hub}/api/agent-bridge/turn`, { method: 'POST', headers, body, signal: AbortSignal.timeout(180_000) });
      if (response.status === 404 || response.status === 403) {
        await reply(user, conversationId, notLinkedText(user.email));
        return;
      }
      if (!response.ok) {
        log.warn(`[chat] agent bridge answered HTTP ${response.status}`);
        await reply(user, conversationId, '', { template: 'ai_error' });
        return;
      }
      const out = await response.json();
      if (out.template) await reply(user, conversationId, '', { template: out.template });
      else {
        const blocks = cleanBlocks(out.blocks);
        await reply(user, conversationId, String(out.text || '…'), { ...(out.pendingAction ? { pendingAction: true } : {}), ...(blocks.length ? { blocks } : {}) }, out.files);
      }
    } catch (error) {
      log.warn('[chat] agent bridge failed —', error?.message);
      await reply(user, conversationId, '', { template: 'ai_error' }).catch(() => {});
    } finally {
      clearInterval(typing);
    }
  }

  /** The chat module's assistant handler (see module.js setAssistantHandler). */
  async function onAssistantMessage({ user, conversation, message }) {
    if (message.senderId === ASSISTANT_ID) return true;
    if (!config.enabled || !user?.email) return false;
    const directory = await chat.service.people(user.orgId);
    const text = plainText(message.body, (id) => directory.get(id)?.name ?? id).trim().slice(0, 8000);
    enqueue(user.id, () => answer(user, conversation.id, text)).catch(() => {});
    return true;
  }

  /**
   * POST /api/chat/bridge/assistant — the workspace posting as Qodo Assistant
   * to one account here (the daily check-in). Mounted before the JSON parser.
   */
  const deliveryRoute = [
    // Up to three report files (PNG/PDF, base64) ride along with a scheduled report.
    express.json({ limit: '45mb', verify: keepRawBody }),
    async (req, res) => {
      const email = await verifyBridgeRequest(config.secret, { audience: CHAT_BRIDGE_AUDIENCE, authorization: req.get('authorization'), rawBody: req.rawBody });
      if (!email) return res.status(401).json({ error: 'unauthorized' });
      const body = String(req.body?.body ?? '').slice(0, 7900);
      if (!body.trim()) return res.status(400).json({ error: 'empty_message' });
      try {
        const row = await chat.db.row(`SELECT id, org_id FROM ${S}.accounts WHERE lower(email) = $1 AND status = 'active' LIMIT 1`, [email]);
        if (!row) return res.status(404).json({ error: 'no_account' });
        const user = (await chat.adapter.directory(row.org_id)).find((person) => person.id === row.id);
        if (!user) return res.status(404).json({ error: 'no_account' });
        const conversationId = await chat.service.ensureAssistantConversation(user);
        const given = req.body?.meta && typeof req.body.meta === 'object' ? req.body.meta : null;
        const blocks = given ? cleanBlocks(given.blocks) : [];
        const meta = given ? { checkin: String(given.checkin || ''), day: String(given.day || ''), ...(blocks.length ? { blocks } : {}) } : {};
        const fileIds = await attach(user, conversationId, req.body?.files);
        const message = await chat.service.sendMessage(user, conversationId, { body, ...(fileIds.length ? { fileIds } : {}) }, { asAssistant: true, internal: true, meta });
        res.json({ conversationId, messageId: message.id });
      } catch (error) {
        log.warn('[chat] bridge delivery failed —', error?.message);
        res.status(500).json({ error: 'delivery_failed' });
      }
    },
  ];

  /**
   * POST /api/chat/bridge/oversight — the workspace reading conversations with
   * Mosaed for one of its administrators (it checks the role and writes the
   * audit log before asking). People are named by e-mail: ids differ here.
   *   { op: 'day', day } · { op: 'thread', email, from, to }
   */
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const oversightRoute = [
    express.json({ limit: '4kb', verify: keepRawBody }),
    async (req, res) => {
      const viewer = await verifyBridgeRequest(config.secret, { audience: OVERSIGHT_BRIDGE_AUDIENCE, authorization: req.get('authorization'), rawBody: req.rawBody });
      if (!viewer) return res.status(401).json({ error: 'unauthorized' });
      try {
        const { op, day, email, from, to } = req.body ?? {};
        const orgId = chat.adapter.orgId;
        const accounts = await chat.db.rows(`SELECT id, email, name FROM ${S}.accounts WHERE org_id = $1`, [orgId]);
        const byId = new Map(accounts.map((row) => [row.id, row]));
        const named = ({ userId, ...rest }) => ({ ...rest, email: byId.get(userId)?.email ?? '', name: byId.get(userId)?.name ?? '' });
        if (op === 'day' && DAY.test(String(day))) {
          const [found, presence] = await Promise.all([
            chat.oversight.messages({ orgId, from: day, to: day, source: 'app', limit: 20_000, textLimit: 200 }),
            chat.oversight.presence({ orgId, day }),
          ]);
          return res.json({ messages: found.messages.map(named), truncated: found.truncated, presence: { since: presence.since, people: presence.people.map(named) } });
        }
        if (op === 'thread' && DAY.test(String(from)) && DAY.test(String(to))) {
          const account = accounts.find((row) => String(row.email).toLowerCase() === String(email || '').toLowerCase());
          if (!account) return res.json({ messages: [], truncated: false });
          const found = await chat.oversight.messages({ orgId, from, to, userId: account.id, source: 'app' });
          return res.json({ messages: found.messages.map(named), truncated: found.truncated });
        }
        res.status(400).json({ error: 'invalid_request' });
      } catch (error) {
        log.warn('[chat] bridge oversight failed —', error?.message);
        res.status(500).json({ error: 'oversight_failed' });
      }
    },
  ];

  /** "New conversation" in the app: the workspace agent starts a fresh thread for this person. */
  onAssistantMessage.reset = async (user) => {
    if (!config.enabled || !user?.email) return;
    try {
      const { body, headers } = await signBridgeRequest(config.secret, { audience: AGENT_BRIDGE_AUDIENCE, email: user.email, payload: { reset: true } });
      await fetchImpl(`${config.hub}/api/agent-bridge/reset`, { method: 'POST', headers, body, signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      log.warn('[chat] agent reset failed —', error?.message);
    }
  };

  /**
   * Voice: the workspace transcribes (it holds the OpenAI key), named by the
   * person's e-mail. `purpose` 'assistant' (talking to Mosaed) is for the
   * workspace's management only, and the workspace checks it again; 'note'
   * (a voice note's transcript in a chat) is for everyone.
   */
  async function transcribe(user, audio, mimeType, purpose = 'assistant') {
    if (!config.enabled || !user?.email) throw Object.assign(new Error('voice_not_configured'), { code: 'voice_not_configured' });
    const { body, headers } = await signBridgeRequest(config.secret, {
      audience: AGENT_BRIDGE_AUDIENCE,
      email: user.email,
      payload: { audio: Buffer.from(audio).toString('base64'), mimeType: String(mimeType || '').slice(0, 80), purpose: purpose === 'note' ? 'note' : 'assistant' },
    });
    const response = await fetchImpl(`${config.hub}/api/agent-bridge/transcribe`, { method: 'POST', headers, body, signal: AbortSignal.timeout(90_000) });
    const out = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(out.error || `HTTP ${response.status}`), { code: out.error || 'transcription_failed' });
    return { text: String(out.text || '') };
  }

  /** Whether the workspace lets this person talk to Mosaed by voice; asked at most every 5 minutes per person. */
  const voiceCache = new Map();
  async function voiceAccess(user) {
    if (!config.enabled || !user?.email) return false;
    const email = String(user.email).toLowerCase();
    const cached = voiceCache.get(email);
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.allowed;
    const { allowed } = await bridgeCall('voice-access', email, {}, 10_000);
    voiceCache.set(email, { at: Date.now(), allowed: Boolean(allowed) });
    return Boolean(allowed);
  }

  /*
   * Mosaed in the background of this app's chats (watcher.js), answered by the
   * workspace: the small model reads group messages there, and leave and each
   * person's choices live there. People are named by e-mail.
   */
  async function bridgeCall(path, email, payload, timeoutMs = 30_000) {
    const { body, headers } = await signBridgeRequest(config.secret, { audience: AGENT_BRIDGE_AUDIENCE, email, payload });
    const response = await fetchImpl(`${config.hub}/api/agent-bridge/${path}`, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
  const watchHost = {
    async detectTask(sender, input) {
      if (!sender?.email) return null;
      return (await bridgeCall('detect', sender.email, { input }, 45_000)).found ?? null;
    },
    async awayOf(asker, peer) {
      if (!asker?.email || !peer?.email) return null;
      return (await bridgeCall('away', asker.email, { peerEmail: peer.email })).away ?? null;
    },
    async allowed(sender, people, switchId) {
      const withEmail = people.filter((person) => person?.email);
      if (!sender?.email || !withEmail.length) return new Set();
      const { emails } = await bridgeCall('allowed', sender.email, { emails: withEmail.map((person) => person.email), switchId });
      const ok = new Set((emails ?? []).map((email) => String(email).toLowerCase()));
      return new Set(withEmail.filter((person) => ok.has(String(person.email).toLowerCase())).map((person) => person.id));
    },
  };

  return { onAssistantMessage, deliveryRoute, oversightRoute, config, transcribe, voiceAccess, watchHost };
}
