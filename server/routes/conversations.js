/**
 * «محادثات مساعد» over HTTP, administrators only (server/agent/conversations.js):
 *   GET /api/assistant-conversations/day?day=&department=
 *   GET /api/assistant-conversations/people/:userId?day=&days=1|7|30
 */

import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { createConversations } from '../agent/conversations.js';

export function createConversationsRouter({ chat, conversations = createConversations({ chat }), log = console }) {
  const router = Router();
  router.use(requireAuth);
  // A person at a screen only: this server calling itself for an agent or an MCP key never reads these.
  router.use((req, res, next) => (req.internalCaller || req.user.role !== 'admin' ? res.status(403).json({ error: 'forbidden' }) : next()));
  const handle = (work) => async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await work(req));
    } catch (error) {
      if (error?.status && error?.code) return res.status(error.status).json({ error: error.code });
      log.warn('[conversations] failed —', error?.message);
      res.status(500).json({ error: 'conversations_failed' });
    }
  };
  router.get('/day', handle((req) => conversations.day(req.user, { day: req.query.day, department: req.query.department })));
  router.get('/people/:userId', handle((req) => conversations.thread(req.user, req.params.userId, { day: req.query.day, days: req.query.days })));
  return router;
}
