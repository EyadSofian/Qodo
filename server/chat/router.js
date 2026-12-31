/**
 * Qodo Chat — the HTTP surface.
 *
 * Thin on purpose: authenticate, call one service function, shape errors.
 * Every rule lives in the services. Mounted at `/api/chat` inside the Qodo
 * workspace and at the same path by the standalone server, so the web client
 * is identical in both.
 */

import express, { Router } from 'express';
import { CHAT_LIMITS } from '../../shared/chat/protocol.js';
import { ChatError } from './policy.js';
import { sendFile } from './files.js';
import { VISIBLE_HEADER } from './oversight.js';
import { rateLimiter } from './service.js';

export function createChatRouter({ adapter, service, files, tasks, ai, realtime, db, log = console, newAssistantConversation, voiceMessage, roomVoice, watcher, oversight }) {
  const router = Router();
  const dispatchLimiter = rateLimiter({ limit: 12, windowMs: 60_000 });
  // Transcription costs money and time: a person talks, they do not stream.
  const voiceLimiter = rateLimiter({ limit: 20, windowMs: 10 * 60_000 });
  const voiceLimiterGuard = (req, res, next) => (voiceLimiter(req.chatUser.id) ? next() : res.status(429).json({ error: 'rate_limited' }));
  const noteLimiter = rateLimiter({ limit: 60, windowMs: 10 * 60_000 });
  const noteLimiterGuard = (req, res, next) => (noteLimiter(req.chatUser.id) ? next() : res.status(429).json({ error: 'rate_limited' }));

  const handle = (fn) => async (req, res) => {
    try {
      const result = await fn(req, res);
      if (result !== undefined && !res.headersSent) res.json(result);
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof ChatError || (error?.code && error?.status)) {
        res.status(error.status).json({ error: error.code, ...(error.details ? { details: error.details } : {}) });
        return;
      }
      log.error('[chat]', error);
      res.status(500).json({ error: 'server_error' });
    }
  };

  router.use(express.json({ limit: '512kb' }));

  // The standalone deployment owns sign-in; inside Qodo the workspace does.
  adapter.mountPublicRoutes?.(router);

  router.use(async (req, res, next) => {
    try {
      req.chatUser = await adapter.authenticate(req, res);
    } catch (error) {
      // The session could not be checked (the database blinked): that is not
      // "signed out". A 401 here sent people to the login screen for a hiccup.
      log.warn('[chat] authenticate failed —', error.message);
      return res.status(503).json({ error: 'chat_storage_unavailable' });
    }
    if (!req.chatUser) return res.status(401).json({ error: 'unauthenticated' });
    if (!db.isAvailable()) return res.status(503).json({ error: 'chat_storage_unavailable' });
    if (req.get(VISIBLE_HEADER) === '1') void oversight?.seen(req.chatUser);
    next();
  });

  adapter.mountPrivateRoutes?.(router, handle);

  const me = (req) => req.chatUser;

  /* ── stream ─────────────────────────────────────────────────────── */

  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    // Ask the browser to retry quickly after a deploy drops the connection.
    res.write(`retry: 10000\nevent: ready\ndata: ${JSON.stringify({ serverTime: new Date().toISOString() })}\n\n`);
    const unsubscribe = realtime.subscribe(me(req), res);
    const heartbeat = setInterval(() => {
      // A named event, not a comment: the page can see it, so a phone back
      // from the background can tell a silently dead connection from a quiet one.
      if (!res.writableEnded && !res.destroyed) res.write('event: ping\ndata: 0\n\n');
    }, 20_000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  /* ── bootstrap, lists ───────────────────────────────────────────── */

  router.get('/bootstrap', handle((req) => service.bootstrap(me(req))));
  router.post('/assistant/new', handle((req) => newAssistantConversation(me(req))));
  // A recording for Qodo Assistant: raw audio in, the transcribed message out.
  router.post(
    '/assistant/voice',
    voiceLimiterGuard,
    express.raw({ type: () => true, limit: 10 * 1024 * 1024 }),
    handle((req) =>
      voiceMessage
        ? voiceMessage(me(req), { audio: req.body, mimeType: req.get('content-type'), seconds: req.get('x-voice-seconds'), clientId: req.get('x-client-id')?.slice(0, 64) })
        : Promise.reject(Object.assign(new Error('voice_not_configured'), { code: 'voice_not_configured', status: 503 }))
    )
  );
  router.get('/assistant/conversations', handle(async (req) => ({ conversations: await service.assistantConversations(me(req)) })));
  router.post('/assistant/conversations/:id/open', handle((req) => service.reopenAssistantConversation(me(req), req.params.id)));
  router.get('/unread', handle((req) => service.unreadSummary(me(req))));
  router.get('/presence', handle((req) => ({ online: realtime.onlineIds(me(req).orgId) })));
  router.get('/people', handle(async (req) => {
    const online = new Set(realtime.onlineIds(me(req).orgId));
    const people = await adapter.directory(me(req).orgId);
    return { people: people.map((person) => ({ id: person.id, name: person.name, title: person.title ?? '', department: person.department ?? '', avatarColor: person.avatarColor ?? null, avatarUrl: person.avatarUrl ?? null, isAdmin: Boolean(person.isAdmin), email: person.email ?? null, online: online.has(person.id) })) };
  }));

  router.get('/conversations', handle(async (req) => ({ conversations: await service.listConversations(me(req)) })));
  router.post('/conversations/direct', handle(async (req) => ({ conversation: await service.openDirect(me(req), req.body?.userId) })));
  router.post('/conversations', handle(async (req, res) => {
    res.status(201);
    return { conversation: await service.createRoom(me(req), req.body) };
  }));
  router.get('/channels', handle((req) => service.browseChannels(me(req), req.query.q).then((channels) => ({ channels }))));
  router.post('/channels/:id/join', handle(async (req) => ({ conversation: await service.joinChannel(me(req), req.params.id) })));

  router.get('/conversations/:id', handle((req) => service.conversationDetail(me(req), req.params.id)));
  router.patch('/conversations/:id', handle(async (req) => ({ conversation: await service.updateConversation(me(req), req.params.id, req.body) })));
  router.patch('/conversations/:id/me', handle(async (req) => ({ conversation: await service.updateMyMembership(me(req), req.params.id, req.body) })));
  router.post('/conversations/:id/members', handle((req) => service.addMembers(me(req), req.params.id, req.body?.userIds)));
  router.delete('/conversations/:id/members/:userId', handle((req) => service.removeMember(me(req), req.params.id, req.params.userId)));
  router.patch('/conversations/:id/members/:userId', handle((req) => service.setRole(me(req), req.params.id, req.params.userId, req.body?.role)));
  router.post('/conversations/:id/leave', handle((req) => service.leave(me(req), req.params.id)));
  router.post('/conversations/:id/read', handle((req) => service.markRead(me(req), req.params.id, req.body?.seq)));
  router.post('/conversations/:id/unread', handle((req) => service.markUnread(me(req), req.params.id, req.body?.seq)));
  router.post('/conversations/:id/typing', handle((req) => service.typing(me(req), req.params.id)));
  router.get('/conversations/:id/files', handle((req) => service.conversationFiles(me(req), req.params.id, { kind: req.query.kind })));

  /* ── messages ───────────────────────────────────────────────────── */

  router.get('/conversations/:id/messages', handle((req) =>
    service.listMessages(me(req), req.params.id, {
      before: req.query.before,
      after: req.query.after,
      around: req.query.around,
      aroundId: req.query.aroundId,
      limit: req.query.limit,
    })
  ));
  router.post('/conversations/:id/messages', handle(async (req, res) => {
    res.status(201);
    return { message: await service.sendMessage(me(req), req.params.id, req.body) };
  }));
  router.patch('/conversations/:id/messages/:messageId', handle(async (req) => ({ message: await service.editMessage(me(req), req.params.id, req.params.messageId, req.body) })));
  router.delete('/conversations/:id/messages/:messageId', handle(async (req) => ({ message: await service.deleteMessage(me(req), req.params.id, req.params.messageId) })));
  router.post('/conversations/:id/messages/:messageId/reactions', handle(async (req) => ({ message: await service.toggleReaction(me(req), req.params.id, req.params.messageId, req.body?.emoji) })));
  router.post('/conversations/:id/messages/:messageId/pin', handle(async (req) => ({ message: await service.setPinned(me(req), req.params.id, req.params.messageId, req.body?.pinned !== false) })));
  router.post('/conversations/:id/messages/:messageId/forward', handle((req) => service.forwardMessage(me(req), req.params.id, req.params.messageId, req.body?.conversationIds)));
  // «اسأل مساعد» on a message: it goes to the asker's own Mosaed chat, which answers there.
  router.post('/conversations/:id/messages/:messageId/ask', handle(async (req) => {
    if (!watcher?.enabled) throw new ChatError('assistant_unavailable', 503);
    const asked = await watcher.ask(me(req), req.params.id, req.params.messageId);
    if (!asked) throw new ChatError('nothing_to_ask', 400);
    return asked;
  }));
  // «اعملها تاسك» on a message: Mosaed fills in the task form (nothing is created until «إنشاء»).
  router.post('/conversations/:id/messages/:messageId/task-draft', handle(async (req) => {
    const drafted = await watcher.draft(me(req), req.params.id, req.params.messageId);
    if (!drafted) throw new ChatError('nothing_to_ask', 400);
    return drafted;
  }));
  router.get('/conversations/:id/messages/:messageId/info', handle((req) => service.messageInfo(me(req), req.params.id, req.params.messageId)));

  /* ── files ──────────────────────────────────────────────────────── */

  router.post(
    '/conversations/:id/files',
    express.raw({ type: () => true, limit: CHAT_LIMITS.fileBytes + 1024 }),
    handle(async (req, res) => {
      res.status(201);
      return {
        file: await files.upload(me(req), req.params.id, {
          bytes: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          name: req.get('x-file-name'),
          type: req.get('x-file-type') || req.get('content-type'),
        }),
      };
    })
  );
  // A voice note in any chat: the recording is the message (see module.js).
  router.post(
    '/conversations/:id/voice',
    noteLimiterGuard,
    express.raw({ type: () => true, limit: CHAT_LIMITS.fileBytes + 1024 }),
    handle(async (req, res) => {
      if (!roomVoice) throw new ChatError('not_found', 404);
      res.status(201);
      return roomVoice(me(req), req.params.id, {
        audio: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        mimeType: req.get('content-type'),
        seconds: req.get('x-voice-seconds'),
        clientId: req.get('x-client-id')?.slice(0, 64),
        replyToId: req.get('x-reply-to') || undefined,
      });
    })
  );
  router.get('/files/:fileId', handle(async (req, res) => {
    const { file, bytes } = await files.download(me(req), req.params.fileId);
    if (!req.get('range') && req.get('if-none-match') === `"${file.sha256}"`) {
      res.status(304).end();
      return undefined;
    }
    sendFile(res, file, bytes, { download: req.query.download === '1', range: req.get('range') });
    return undefined;
  }));
  router.delete('/files/:fileId', handle((req) => files.removeDraft(me(req), req.params.fileId)));

  /* ── search and feeds ───────────────────────────────────────────── */

  router.get('/search', handle((req) => service.search(me(req), { q: req.query.q, conversationId: req.query.conversationId, limit: req.query.limit })));
  router.get('/mentions', handle((req) => service.mentionsFeed(me(req), { before: req.query.before })));

  /* ── tasks and dispatch ─────────────────────────────────────────── */

  router.get('/tasks', handle((req) => tasks.list(me(req), { scope: req.query.scope, status: req.query.status })));
  router.post('/tasks', handle(async (req, res) => {
    if (!dispatchLimiter(me(req).id)) return res.status(429).json({ error: 'rate_limited' });
    res.status(201);
    return tasks.create(me(req), req.body);
  }));
  router.patch('/tasks/:taskId', handle((req) => tasks.setStatus(me(req), req.params.taskId, req.body?.status)));
  router.post('/dispatch/message', handle(async (req, res) => {
    if (!dispatchLimiter(me(req).id)) return res.status(429).json({ error: 'rate_limited' });
    return tasks.dispatchMessage(me(req), req.body);
  }));

  /* ── AI ─────────────────────────────────────────────────────────── */

  router.get('/ai/status', handle(() => ai.status()));
  router.post('/conversations/:id/ai/summary', handle((req) => ai.summarize(me(req), req.params.id, { language: req.body?.language })));
  router.post('/conversations/:id/ai/tasks', handle((req) => ai.suggestTasks(me(req), req.params.id, { language: req.body?.language })));

  /* ── settings and administration ────────────────────────────────── */

  router.patch('/settings', handle(async (req) => ({ settings: await service.updateSettings(me(req), req.body) })));
  router.get('/admin/audit', handle((req) => service.auditLog(me(req), { before: req.query.before, action: req.query.action })));

  if (adapter.savePushSubscription) {
    router.post('/push/subscribe', handle(async (req) => {
      await adapter.savePushSubscription?.(me(req), req.body?.subscription);
      return { ok: true };
    }));
    router.post('/push/unsubscribe', handle(async (req) => {
      await adapter.removePushSubscription?.(me(req), req.body?.endpoint);
      return { ok: true };
    }));
  }

  router.use((req, res) => res.status(404).json({ error: 'not_found' }));

  // Body-parser refusals (a file over the limit) are the user's mistake, not ours.
  // eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity.
  router.use((error, _req, res, _next) => {
    if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'file_too_large' });
    if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    log.error('[chat]', error);
    res.status(500).json({ error: 'server_error' });
  });

  return router;
}
