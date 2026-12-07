/* Engosoft Workspace — service worker.
 *
 * Deliberately minimal: it exists to receive push notifications, not to cache
 * the app. An offline cache here would serve a stale bundle after every deploy
 * and is not worth the failure mode for an internal tool that is always online.
 *
 * One rule decides where an alert shows: if a workspace tab is in front, the
 * tab shows it (its own pop-up, see src/lib/notificationCenter.ts) and the
 * phone/desktop notification is skipped — otherwise the same item arrived
 * twice. Each push carries its notification id, used as the tag, so a retry or
 * a second device never stacks a copy and two different items never replace
 * each other.
 */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const sameOrigin = (client) => {
  try {
    return new URL(client.url).origin === self.location.origin;
  } catch {
    return false;
  }
};

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }

  // Titles arrive as {ar, en} — the sender can't know which language this
  // device runs in, so the choice happens here.
  const lang = (self.navigator.language || 'ar').toLowerCase().startsWith('en') ? 'en' : 'ar';
  const title =
    typeof payload.title === 'string'
      ? payload.title
      : payload.title?.[lang] || payload.title?.ar || 'إنجوسوفت';
  const body =
    typeof payload.body === 'string'
      ? payload.body
      : payload.body?.[lang] || payload.body?.ar || '';
  // Management summaries are intentionally Arabic even on a phone whose
  // system language is English. Detect the actual copy so punctuation and
  // numbers render right-to-left instead of inheriting the device direction.
  const displayLang = /[؀-ۿ]/.test(`${title} ${body}`) ? 'ar' : lang;

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const inFront = clients.filter(sameOrigin).find((client) => client.focused && client.visibilityState === 'visible');
      if (inFront && !payload.always) {
        // The tab in front shows its own pop-up; just make sure it looks now.
        inFront.postMessage({ type: 'notification-push', id: payload.id || null });
        return;
      }
      await self.registration.showNotification(title, {
        body,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        dir: displayLang === 'en' ? 'ltr' : 'rtl',
        lang: displayLang,
        data: { link: payload.link || '/', id: payload.id || null },
        tag: payload.tag || payload.id || payload.link || 'engosoft',
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { link = '/', id = null } = event.notification.data || {};

  event.waitUntil(
    (async () => {
      // Resolve before navigating. Some WebKit versions treat a relative URL
      // as the app root; an external destination fails closed to the workspace.
      let target = new URL('/', self.location.origin);
      try {
        const candidate = new URL(link, self.location.origin);
        if (candidate.origin === self.location.origin) target = candidate;
      } catch {
        /* keep the workspace root */
      }
      const clients = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(sameOrigin);
      // An open tab: focus it and let the app route there itself — no page
      // reload, no replayed pop-up, and the bell row is marked read.
      const client = clients.find((c) => c.focused) || clients[0];
      if (client) {
        await client.focus();
        client.postMessage({ type: 'notification-open', id, link: target.pathname + target.search + target.hash });
        return;
      }
      // No tab: open one on the link, naming the card so it shows once.
      if (id) target.searchParams.set('notice', id);
      await self.clients.openWindow(target.href);
    })()
  );
});
