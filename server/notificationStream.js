/**
 * Tiny same-process notification signal bus.
 *
 * The durable notification is written to the store first; this channel only
 * tells the browser to fetch it now. One browser holds one stream however many
 * tabs it has open (the leader tab, see src/lib/notificationCenter.ts). If
 * Railway ever runs more than one instance, a browser on another instance
 * catches up through the leader's reconciliation poll.
 */

const listeners = new Map();

export function subscribeToNotifications(userId, response) {
  const mine = listeners.get(userId) ?? new Set();
  mine.add(response);
  listeners.set(userId, mine);

  return () => {
    mine.delete(response);
    if (mine.size === 0) listeners.delete(userId);
  };
}

export function publishNotification(userId, notificationId, { quiet = false } = {}) {
  const mine = listeners.get(userId);
  if (!mine?.size) return;

  // `quiet` tells the tab to refresh the bell without a pop-up or a sound.
  const event = `event: notification\ndata: ${JSON.stringify({ id: notificationId, quiet })}\n\n`;
  for (const response of mine) {
    if (response.writableEnded || response.destroyed) {
      mine.delete(response);
      continue;
    }
    try {
      response.write(event);
    } catch {
      mine.delete(response);
    }
  }
  if (mine.size === 0) listeners.delete(userId);
}
