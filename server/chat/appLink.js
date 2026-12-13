/**
 * The Qodo Chat app's own tabs — Holidays, Attendance, Absences, Tasks and the
 * reminder settings — served from the workspace the chat signs in with.
 *
 * The chat has its own accounts and database; the leave, fingerprint and task
 * data live in the workspace (and Odoo behind it). So each tab calls
 *
 *   POST /api/chat/app/:op        (here, with the chat session cookie)
 *     → POST <hub>/api/app-bridge  (signed with the shared SSO secret,
 *                                   naming the person by e-mail, op in the body)
 *
 * and gets back exactly what the workspace answered for that person. Someone
 * whose e-mail has no workspace account gets 404 `not_linked`; when no
 * workspace is linked at all the app hides the tabs (GET /api/chat/app).
 */

import express, { Router } from 'express';
import { APP_BRIDGE_AUDIENCE, signBridgeRequest } from './bridge.js';
import { agentLinkConfig } from './agentLink.js';

const OPERATIONS = new Set(['leave', 'leave.request', 'attendance', 'tasks', 'task.action', 'reminders', 'reminders.set', 'notifications', 'notifications.set']);
const WRITES = new Set(['leave.request', 'task.action', 'reminders.set', 'notifications.set']);

export function createAppLink({ chat, config = agentLinkConfig(), fetchImpl = globalThis.fetch, log = console } = {}) {
  const router = Router();
  router.use(express.json({ limit: '32kb' }));

  async function person(req, res) {
    try {
      return await chat.adapter.authenticate(req, res);
    } catch {
      return null;
    }
  }

  router.get('/', async (req, res) => {
    const user = await person(req, res);
    if (!user) return res.status(401).json({ error: 'unauthenticated' });
    res.json({ enabled: config.enabled, operations: config.enabled ? [...OPERATIONS] : [] });
  });

  router.post('/:op', async (req, res) => {
    const user = await person(req, res);
    if (!user) return res.status(401).json({ error: 'unauthenticated' });
    if (!config.enabled) return res.status(503).json({ error: 'workspace_not_linked' });
    const op = String(req.params.op);
    if (!OPERATIONS.has(op)) return res.status(404).json({ error: 'unknown_operation' });
    if (!user.email) return res.status(404).json({ error: 'not_linked' });
    const input = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    try {
      const { body, headers } = await signBridgeRequest(config.secret, { audience: APP_BRIDGE_AUDIENCE, email: user.email, payload: { ...input, op } });
      const response = await fetchImpl(`${config.hub}/api/app-bridge`, { method: 'POST', headers, body, signal: AbortSignal.timeout(WRITES.has(op) ? 60_000 : 30_000) });
      const out = await response.json().catch(() => ({}));
      if (response.status === 404 && out.error === 'unknown_user') return res.status(404).json({ error: 'not_linked' });
      // A 401 here is the workspace refusing this server's signature, not the
      // person's session: passed on as-is, the app took it for "signed out"
      // and dropped them on the login screen.
      if (response.status === 401) {
        log.warn(`[chat] app bridge ${op} refused by the workspace (HTTP 401)`);
        return res.status(502).json({ error: 'workspace_unreachable' });
      }
      res.status(response.status).json(out);
    } catch (error) {
      log.warn(`[chat] app bridge ${op} failed —`, error?.message);
      res.status(502).json({ error: 'workspace_unreachable' });
    }
  });

  return { router, config };
}
