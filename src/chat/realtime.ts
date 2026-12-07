/**
 * Qodo Chat — one live connection per tab.
 *
 * Several parts of the page want chat events: the chat itself, the workspace
 * header's unread badge, the toast that appears on other pages. They all share
 * this one EventSource rather than each opening their own, which would count
 * the same person online three times and triple the server's connections.
 * It opens on the first subscriber and closes after the last one leaves.
 *
 * EventSource reconnects on its own. After any reconnect the `ready` event
 * fires again, and subscribers resynchronise from the API — events missed while
 * the connection was down are not replayed, the API is the source of truth.
 */

import { CHAT_API } from './api';

type Handler = (name: string, data: unknown) => void;

const handlers = new Set<Handler>();
let source: EventSource | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let status: 'idle' | 'connecting' | 'open' | 'down' = 'idle';
const statusListeners = new Set<(value: typeof status) => void>();

const EVENTS = [
  'ready',
  'message.created',
  'message.updated',
  'conversation.updated',
  'conversation.removed',
  'receipt',
  'typing',
  'presence',
  'notify',
  'settings.updated',
  'task.updated',
];

function setStatus(next: typeof status) {
  status = next;
  statusListeners.forEach((listener) => listener(next));
}

// Reconnect delay after the browser gives up: grows on each failure, with
// jitter, so a deploy doesn't bring every open tab back in the same second.
let retryMs = 3000;

function open() {
  if (source) return;
  setStatus('connecting');
  source = new EventSource(`${CHAT_API}/stream`, { withCredentials: true });
  for (const name of EVENTS) {
    source.addEventListener(name, (event) => {
      let data: unknown = null;
      try {
        data = JSON.parse((event as MessageEvent).data || 'null');
      } catch {
        data = null;
      }
      if (name === 'ready') {
        setStatus('open');
        retryMs = 3000;
      }
      handlers.forEach((handler) => handler(name, data));
    });
  }
  source.onerror = () => {
    // CLOSED means the browser gave up (e.g. a 401/503); retry ourselves a
    // little later. Otherwise it is already reconnecting.
    if (source?.readyState === EventSource.CLOSED) {
      source = null;
      setStatus('down');
      const wait = retryMs + Math.random() * retryMs;
      retryMs = Math.min(60_000, retryMs * 2);
      setTimeout(() => {
        if (handlers.size > 0) open();
      }, wait);
    } else {
      setStatus('down');
    }
  };
}

export function subscribeChat(handler: Handler) {
  handlers.add(handler);
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  open();
  if (status === 'open') {
    // A late subscriber still wants its first resync.
    queueMicrotask(() => handler('ready', null));
  }
  return () => {
    handlers.delete(handler);
    if (handlers.size === 0) {
      // Route changes unmount and remount within a tick; do not drop presence for that.
      closeTimer = setTimeout(() => {
        source?.close();
        source = null;
        setStatus('idle');
      }, 3000);
    }
  };
}

export function chatConnectionStatus() {
  return status;
}

export function onChatConnectionStatus(listener: (value: typeof status) => void) {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}
