import { Router } from 'express';
import { find, findOne, getStore } from '../store.js';
import { requireAuth } from '../auth.js';
import { PERMISSIONS, can } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import { subscribeToNotifications } from '../notificationStream.js';
import { notificationSettings, setNotificationPrefs } from '../notificationPrefs.js';
import { canViewTask } from '../taskAccess.js';

const router = Router();
router.use(requireAuth);

/**
 * Live signal for open tabs. The payload only carries an id; the client then
 * reloads the authenticated notification list, so visibility and tenant rules
 * stay in the ordinary API instead of being duplicated in the stream.
 */
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  // Native EventSource otherwise retries almost immediately when a proxy or a
  // deploy closes the stream, which looks like an API request every second in
  // DevTools. The stream stays live; only a failed reconnect backs off.
  res.write('retry: 30000\nevent: ready\ndata: {}\n\n');

  const unsubscribe = subscribeToNotifications(req.user.id, res);
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': keep-alive\n\n');
  }, 25_000);
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

/** The person's choices per kind of notification, and Qodo Assistant's switches. */
router.get('/preferences', async (req, res) => {
  res.json(await notificationSettings(req.user));
});
router.put('/preferences', async (req, res) => {
  await setNotificationPrefs(req.user, req.body ?? {});
  res.json(await notificationSettings(req.user));
});

router.get('/', async (req, res) => {
  const notices = await find(
    'notifications',
    (n) => n.userId === req.user.id && n.type !== 'insights.updated'
  );
  const restricted = await hiddenTrainingTasks(req.user, notices.map(noticeTaskId));
  const allMine = notices.filter((notice) => !restricted.has(noticeTaskId(notice)))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const mine = allMine.slice(0, 50);
  const requestedId = typeof req.query.notice === 'string' ? req.query.notice.slice(0, 220) : '';
  const requested = requestedId ? allMine.find((notification) => notification.id === requestedId) : null;
  if (requested && !mine.some((notification) => notification.id === requested.id)) {
    mine.push(requested);
  }

  // Names for the "who did this" line, resolved once per response.
  const actorIds = [...new Set(mine.map((n) => n.actorId).filter(Boolean))];
  const actors = {};
  for (const id of actorIds) {
    const user = await findOne('users', (u) => u.id === id);
    if (user) actors[id] = { id: user.id, name: user.name, avatarColor: user.avatarColor };
  }

  res.json({
    notifications: mine,
    actors,
    // Every unread row counts, not only the newest fifty on the page.
    unread: allMine.filter((n) => !n.read).length,
  });
});

router.post('/:id/read', async (req, res) => {
  const store = await getStore();
  const item = await findOne('notifications', (n) => n.id === req.params.id);
  if (!item || item.userId !== req.user.id) return res.status(404).json({ error: 'not_found' });
  if ((await hiddenTrainingTasks(req.user, [noticeTaskId(item)])).size) {
    return res.status(404).json({ error: 'not_found' });
  }
  const updated = await store.update('notifications', item.id, { read: true });
  res.json({ notification: updated });
});

router.post('/read-all', async (req, res) => {
  const store = await getStore();
  const unread = await find('notifications', (n) => n.userId === req.user.id && !n.read);
  const restricted = await hiddenTrainingTasks(req.user, unread.map(noticeTaskId));
  const mine = unread.filter((notice) => !restricted.has(noticeTaskId(notice)));
  for (const item of mine) await store.update('notifications', item.id, { read: true });
  res.json({ ok: true, marked: mine.length });
});

/**
 * Workspace-wide activity — who touched what. Managers and admins only.
 *
 * `action` narrows to one family before the cap is applied, and that ordering
 * is the point: sending a message writes an entry, so on any working day the
 * newest hundred of everything are mail traffic and a deletion is buried by
 * the very conversation it happened in. Asking for `mail.message.delete` reads
 * the deletions themselves.
 *
 * The value matches a whole action or a prefix of one, so `mail` answers for
 * the module and `mail.message.delete` for the single question.
 */
router.get('/activity', async (req, res) => {
  if (!can(req.user, PERMISSIONS.USERS_VIEW)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  const prefix =
    typeof req.query.action === 'string' ? req.query.action.trim().replace(/\.+$/, '') : '';
  const matching = await find(
    'activity',
    (entry) =>
      organizationOf(entry) === organizationOf(req.user) &&
      (!prefix || entry.action === prefix || String(entry.action).startsWith(`${prefix}.`))
  );
  const hidden = await hiddenTrainingTasks(req.user, matching.filter((entry) => entry.subject === 'task').map((entry) => entry.subjectId));
  const entries = matching.filter((entry) => entry.subject !== 'task' || !hidden.has(entry.subjectId))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, 100);

  const actorIds = [...new Set(entries.map((e) => e.actorId).filter(Boolean))];
  // An entry has people on both sides — the author of a removed message, the
  // members added to a channel — and the log is unreadable if either side is
  // an opaque id.
  const subjectIds = entries.flatMap((entry) =>
    [entry.meta?.authorId, ...(Array.isArray(entry.meta?.memberIds) ? entry.meta.memberIds : [])]
      .filter((id) => typeof id === 'string')
  );
  const actors = {};
  for (const id of [...new Set([...actorIds, ...subjectIds])]) {
    const user = await findOne('users', (u) => u.id === id);
    if (user) actors[id] = { id: user.id, name: user.name, avatarColor: user.avatarColor };
  }

  res.json({ activity: entries, actors });
});

function noticeTaskId(notice) {
  return String(notice.link ?? '').match(/^\/tasks\?task=([^&]+)/)?.[1];
}

async function hiddenTrainingTasks(user, ids) {
  const wanted = new Set(ids.filter(Boolean));
  if (!wanted.size) return new Set();
  const hidden = await find('tasks', (task) => wanted.has(task.id) &&
    task.department === 'training' && !canViewTask(user, task));
  return new Set(hidden.map((task) => task.id));
}

export default router;
