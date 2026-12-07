/**
 * One chat alert per message per browser.
 *
 * Every open tab receives the same `notify` event from its own chat stream.
 * Without coordination each tab chimed, toasted or raised a desktop
 * notification for the same message. The rule now:
 *
 * - the tab the person is looking at (visible and focused) claims the message
 *   at once and shows the in-app toast and chime;
 * - a background tab waits a moment, and raises the desktop notification only
 *   if no tab claimed it — and only the first background tab to try.
 *
 * Claims live in localStorage, which every tab of the origin shares.
 */

const KEY = 'qodo.chat.alertClaims';
const WAIT_MS = 400;

function claim(id: string): boolean {
  try {
    const now = Date.now();
    const claims: Record<string, number> = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (claims[id]) return false;
    for (const key of Object.keys(claims)) if (now - claims[key] > 3_600_000) delete claims[key];
    claims[id] = now;
    localStorage.setItem(KEY, JSON.stringify(claims));
    return true;
  } catch {
    return true;
  }
}

export const inFront = () => document.visibilityState === 'visible' && document.hasFocus();

/**
 * Route one alert: `front` runs in the tab in front (toast, chime), `back` in
 * at most one background tab when nobody is looking (desktop notification).
 */
export function routeChatAlert(messageId: string, front: () => void, back: () => void) {
  const id = String(messageId || '');
  if (inFront()) {
    if (claim(id)) front();
    return;
  }
  setTimeout(() => {
    if (claim(id)) back();
  }, WAIT_MS);
}
