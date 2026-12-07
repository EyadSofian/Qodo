/*
 * Qodo Chat (standalone) — phone and desktop push.
 *
 * The server sends `{ title: {ar,en}, body: {ar,en}, link, tag }`. Messages
 * from one conversation share a tag, so a burst replaces itself instead of
 * stacking ten notifications. Clicking focuses an open chat tab or opens one.
 */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const lang = (self.navigator.language || 'ar').toLowerCase().startsWith('en') ? 'en' : 'ar';
  const pick = (value) => (value && typeof value === 'object' ? value[lang] || value.ar || value.en : value) || '';
  event.waitUntil(
    self.registration.showNotification(pick(data.title) || 'Qodo Chat', {
      body: pick(data.body),
      tag: data.tag || undefined,
      renotify: Boolean(data.tag),
      icon: '/chat-icon-192.png',
      badge: '/chat-icon-192.png',
      data: { link: data.link || '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = new URL(event.notification.data?.link || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (new URL(client.url).origin === self.location.origin) {
          client.navigate(link);
          return client.focus();
        }
      }
      return self.clients.openWindow(link);
    })
  );
});
