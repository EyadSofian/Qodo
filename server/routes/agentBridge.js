/**
 * POST /api/agent-bridge/turn — the standalone Qodo Chat asking the Qodo agent
 * to answer someone who wrote to Qodo Assistant there (see server/chat/bridge.js).
 *
 * Authenticated by a one-minute token signed with the shared SSO secret, for
 * this purpose only, naming the person by e-mail and bound to the body. The
 * agent then runs as the workspace user with that e-mail — their permissions,
 * their day thread, their check-in — exactly as in the chat inside Qodo.
 *
 *   body   { text }
 *   200    { text, pendingAction, template? }
 *   401    bad or missing token · 404 unknown_user (no active workspace
 *   account with that e-mail) · 403 no agent for this account · 503 agent off
 */

import express, { Router } from 'express';
import { findOne } from '../store.js';
import { canUseVoiceAI, hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { AGENT_BRIDGE_AUDIENCE, keepRawBody, verifyBridgeRequest } from '../chat/bridge.js';
import { agentConfig } from '../agent/model.js';
import { allowedEmails, awayByEmail, detectTask } from '../agent/groupWatch.js';

export function createAgentBridgeRouter({ turn, reset, transcribe, watch = {}, log = console }) {
  const router = Router();
  router.post('/turn', express.json({ limit: '64kb', verify: keepRawBody }), async (req, res) => {
    const email = await verifyBridgeRequest(process.env.SSO_SECRET, {
      audience: AGENT_BRIDGE_AUDIENCE,
      authorization: req.get('authorization'),
      rawBody: req.rawBody,
    });
    if (!email) return res.status(401).json({ error: 'unauthorized' });
    if (!agentConfig().enabled) return res.status(503).json({ error: 'agent_not_configured' });
    const user = await findOne('users', (candidate) => String(candidate.email || '').toLowerCase() === email);
    if (!user || !isActiveUser(user)) return res.status(404).json({ error: 'unknown_user' });
    if (hrWorkspaceOnly(user)) return res.status(403).json({ error: 'forbidden' });
    const text = String(req.body?.text ?? '').trim().slice(0, 8000);
    try {
      // The standalone chat names the conversation, so each keeps its own memory.
      const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId.slice(0, 64) : undefined;
      res.json(await turn(user, text, { conversationId }));
    } catch (error) {
      log.warn('[agent] bridge turn failed —', error?.message);
      res.status(502).json({ error: 'agent_failed' });
    }
  });
  router.post('/reset', express.json({ limit: '4kb', verify: keepRawBody }), async (req, res) => {
    const email = await verifyBridgeRequest(process.env.SSO_SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: req.get('authorization'), rawBody: req.rawBody });
    if (!email) return res.status(401).json({ error: 'unauthorized' });
    const user = await findOne('users', (candidate) => String(candidate.email || '').toLowerCase() === email);
    if (!user || !isActiveUser(user)) return res.status(404).json({ error: 'unknown_user' });
    await reset(user);
    res.json({ ok: true });
  });
  // A voice message from the standalone chat: transcribed here, where the OpenAI key is.
  router.post('/transcribe', express.json({ limit: '15mb', verify: keepRawBody }), async (req, res) => {
    const email = await verifyBridgeRequest(process.env.SSO_SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: req.get('authorization'), rawBody: req.rawBody });
    if (!email) return res.status(401).json({ error: 'unauthorized' });
    const user = await findOne('users', (candidate) => String(candidate.email || '').toLowerCase() === email);
    if (!user || !isActiveUser(user)) return res.status(404).json({ error: 'unknown_user' });
    if (hrWorkspaceOnly(user)) return res.status(403).json({ error: 'forbidden' });
    // Talking to Mosaed by voice is for management only; a voice note's
    // transcript in a chat ('note') is for everyone. An older app that names
    // no purpose is treated as talking to Mosaed.
    if (req.body?.purpose !== 'note' && !canUseVoiceAI(user)) return res.status(403).json({ error: 'voice_admin_only' });
    if (!transcribe) return res.status(503).json({ error: 'voice_not_configured' });
    const audio = Buffer.from(String(req.body?.audio ?? ''), 'base64');
    try {
      res.json(await transcribe(audio, String(req.body?.mimeType ?? '')));
    } catch (error) {
      log.warn('[agent] bridge transcription failed —', error?.message);
      const code = ['empty_recording', 'recording_too_long', 'nothing_heard', 'voice_not_configured'].includes(error?.code) ? error.code : 'transcription_failed';
      res.status(code === 'transcription_failed' ? 502 : code === 'voice_not_configured' ? 503 : 400).json({ error: code });
    }
  });
  /*
   * Mosaed in the background of the standalone app's chats (server/chat/watcher.js):
   *   /detect   { input }              → { found }     one group message read by the small model
   *   /away     { peerEmail }          → { away }      the colleague's approved leave today, if the asker wants the notice
   *   /allowed  { emails, switchId }   → { emails }    who wants this kind of Mosaed message
   * Each signed by the person the chat acts for (the sender, or the asker).
   */
  const signed = (path, limit, work) =>
    router.post(path, express.json({ limit, verify: keepRawBody }), async (req, res) => {
      const email = await verifyBridgeRequest(process.env.SSO_SECRET, { audience: AGENT_BRIDGE_AUDIENCE, authorization: req.get('authorization'), rawBody: req.rawBody });
      if (!email) return res.status(401).json({ error: 'unauthorized' });
      try {
        res.json(await work(email, req.body && typeof req.body === 'object' ? req.body : {}));
      } catch (error) {
        log.warn(`[agent] bridge ${path} failed —`, error?.message);
        res.status(502).json({ error: 'watch_failed' });
      }
    });
  // May this person talk to Mosaed by voice? (management only — canUseVoiceAI)
  signed('/voice-access', '4kb', async (email) => {
    const user = await findOne('users', (candidate) => String(candidate.email || '').toLowerCase() === email);
    return { allowed: Boolean(user && canUseVoiceAI(user)) };
  });
  signed('/detect', '64kb', async (_email, body) => ({ found: agentConfig().enabled ? await (watch.detectTask ?? detectTask)(body.input ?? {}) : null }));
  signed('/away', '4kb', async (email, body) => ({ away: await (watch.awayByEmail ?? awayByEmail)(email, String(body.peerEmail || '')) }));
  signed('/allowed', '32kb', async (_email, body) => ({
    emails: await allowedEmails((Array.isArray(body.emails) ? body.emails : []).map(String).slice(0, 200), String(body.switchId || '')),
  }));
  return router;
}
