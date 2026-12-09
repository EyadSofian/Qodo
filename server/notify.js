/**
 * The one way the workspace tells somebody something.
 *
 * Every module — tasks, projects, calendar, booking, mail, HR, management, the
 * scheduler and the chat adapter — delivers through `deliverNotification`, so
 * there is exactly one place that decides what a notification is and how it
 * travels. Before this there were nine copy-pasted versions of "write a row,
 * signal the tab, push the phone", and none of them could learn about dedupe,
 * quiet alerts or a notification id in the push.
 *
 * Three channels, one row:
 *   1. the stored row — the bell, and the source of truth every tab reads;
 *   2. the live signal — tells open tabs to fetch now (carries the id only);
 *   3. web push — the phone and the desktop when no workspace tab is focused
 *      (the service worker decides that, using the id to collapse repeats).
 *
 * A `quiet` notification goes to the bell only: no live pop-up, no sound, no
 * push. It is for things worth finding later but not worth interrupting for.
 */

import { create, createIfAbsent, findOne } from './store.js';
import { isActiveUser } from '../shared/permissions.js';
import { organizationOf } from '../shared/organization.js';
import { publishNotification } from './notificationStream.js';
import { notifyUser } from './push.js';
import { notificationDecision } from './notificationPrefs.js';

/**
 * Deliver one notification to one person.
 *
 * - `id`: a deterministic id makes the delivery idempotent — a second call with
 *   the same id (a scheduler tick on another instance, a retry) writes nothing
 *   and pushes nothing. Returns null in that case.
 * - `push: false` keeps the phone out of it (the chat already decided about
 *   the phone); `quiet: true` keeps it to the bell alone.
 * - `pushLink` / `tag`: where a push tap should land, and a tag to group pushes
 *   (defaults to the notification id, so two different items never replace
 *   each other on the lock screen).
 * - `pushAlways`: show the system notification even while a workspace tab is
 *   in front (the "test notifications" button — its whole point is the phone).
 *
 * Silently does nothing for a missing or disabled account: a notification is a
 * side effect, and failing the business change because somebody left the
 * company last week would be the wrong trade.
 */
export async function deliverNotification({
  userId,
  actorId = null,
  type,
  title,
  body = '',
  link = '/',
  context,
  id,
  quiet = false,
  push = true,
  pushLink,
  tag,
  pushAlways = false,
}) {
  if (!userId) return null;
  const target = await findOne('users', (user) => user.id === userId);
  if (!target || !isActiveUser(target)) return null;
  // The person's own choice for this kind (server/notificationPrefs.js): off, the bell only, or everything.
  if (!pushAlways) {
    const choice = await notificationDecision(userId, type).catch(() => ({ deliver: true, quiet: false }));
    if (!choice.deliver) return null;
    if (choice.quiet) quiet = true;
  }

  const row = {
    ...(id ? { id } : {}),
    organizationId: organizationOf(target),
    userId,
    actorId: actorId ?? null,
    type,
    title,
    body,
    link,
    ...(context ? { context } : {}),
    ...(quiet ? { quiet: true } : {}),
    read: false,
  };

  let notification;
  if (id) {
    const result = await createIfAbsent('notifications', row);
    if (!result.created) return null;
    notification = result.doc;
  } else {
    notification = await create('notifications', row);
  }

  publishNotification(userId, notification.id, { quiet });
  if (push && !quiet) {
    await notifyUser(userId, { id: notification.id, title, body, link: pushLink ?? link, tag, always: pushAlways });
  }
  return notification;
}

/** Tell one person something. Kept for the many callers written against it. */
export async function notify(userId, actorId, { type, title, body, link, id, quiet, context }) {
  return deliverNotification({ userId, actorId, type, title, body, link, id, quiet, context });
}

/**
 * Tell several people, never the person who caused it.
 *
 * Named because five copies of "if it is not me" were five chances to forget
 * the second recipient exists.
 */
export async function notifyEach(userIds, actorId, payload) {
  const seen = new Set();
  for (const userId of userIds ?? []) {
    if (!userId || userId === actorId || seen.has(userId)) continue;
    seen.add(userId);
    await notify(userId, actorId, payload);
  }
}
