/**
 * The workspace's notification center — one per browser, not one per tab.
 *
 * What it replaced: every tab ran its own copy of everything — its own live
 * stream, a 10-second poll, its own "seen" list in memory — so three open tabs
 * meant three connections, three pop-ups and three chimes for one task, items
 * re-popped after a reload, and the phone buzzed on top while the tab was open.
 *
 * How it works now:
 * - **One leader tab per browser** (Web Locks). Only the leader opens the
 *   stream, fetches the list and reconciles with a slow poll; it shares every
 *   snapshot with the other tabs over a BroadcastChannel. When the leader tab
 *   closes, the browser hands the lock to the next tab automatically.
 * - **Live vs backlog.** A pop-up is only for something that arrived while the
 *   workspace was open: the leader marks an id "live" when the stream names it
 *   or a reconciliation finds a brand-new row. A reload or a new tab never
 *   replays old items (the seen list is shared and kept in localStorage).
 * - **Where it shows.** The pop-up appears in tabs that are visible; the chime
 *   plays once per item, in the focused tab only (claimed in localStorage, so
 *   two windows side by side never both ring).
 * - **Read state** changes are broadcast, and a read the server has not yet
 *   confirmed survives a reconciliation that lands in between.
 * - **Quiet** notifications (`quiet: true`) refresh the bell and nothing else.
 *
 * The stored list (`GET /api/notifications`) stays the single source of truth;
 * the stream and the channel only say "look now".
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import type { ActorMap, Notification } from './types';

interface Snapshot {
  notifications: Notification[];
  actors: ActorMap;
  unread: number;
}

type Message =
  | { kind: 'snapshot'; snapshot: Snapshot; live: string[] }
  | { kind: 'hello' }
  | { kind: 'read'; id: string }
  | { kind: 'read-all' }
  | { kind: 'dismiss'; id: string };

/** Reconciliation while the stream is up: catches anything a reconnect missed. */
const RECONCILE_MS = 120_000;
/** Poll while the stream is down: starts here and doubles up to the cap. */
const FALLBACK_MIN_MS = 15_000;
const FALLBACK_MAX_MS = 300_000;
/** A row newer than this, never seen before, counts as live on reconciliation. */
const LIVE_WINDOW_MS = 10 * 60_000;
/** How many live alerts may stack before the rest wait in the bell alone. */
const MAX_LIVE_ALERTS = 8;
const SEEN_LIMIT = 400;

const seenKey = (userId: string) => `qodo.notify.seen.${userId}`;
const CHIME_KEY = 'qodo.notify.chimed';

function readSeen(userId: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(seenKey(userId)) || '[]');
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function writeSeen(userId: string, seen: Set<string>) {
  try {
    localStorage.setItem(seenKey(userId), JSON.stringify([...seen].slice(-SEEN_LIMIT)));
  } catch {
    /* storage full or private mode: the in-memory set still works this session */
  }
}

/**
 * Claim the right to ring for an id, once per browser. localStorage is shared
 * by every tab of the origin, so the first focused tab to claim wins.
 */
export function claimChime(id: string): boolean {
  try {
    const now = Date.now();
    const claims: Record<string, number> = JSON.parse(localStorage.getItem(CHIME_KEY) || '{}');
    if (claims[id]) return false;
    for (const key of Object.keys(claims)) if (now - claims[key] > 86_400_000) delete claims[key];
    claims[id] = now;
    localStorage.setItem(CHIME_KEY, JSON.stringify(claims));
    return true;
  } catch {
    return true;
  }
}

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

export function useNotificationCenter(userId: string | null, onArrival: () => void) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ notifications: [], actors: {}, unread: 0 });
  const [incoming, setIncoming] = useState<Notification[]>([]);
  const channel = useRef<BroadcastChannel | null>(null);
  const isLeader = useRef(false);
  const seen = useRef<Set<string>>(new Set());
  const pendingReads = useRef<Set<string>>(new Set());
  const allReadAt = useRef<number>(0);
  const dismissed = useRef<Set<string>>(new Set());
  const inflight = useRef<Promise<void> | null>(null);
  // False until this tab's first fetch as leader: that one is the backlog.
  const primed = useRef(false);
  // The leader's latest raw snapshot, handed to a tab that just opened.
  const lastShared = useRef<Snapshot | null>(null);
  const onArrivalRef = useRef(onArrival);
  onArrivalRef.current = onArrival;

  /** Overlay reads the server has not confirmed yet on top of a snapshot. */
  const settle = useCallback((next: Snapshot): Snapshot => {
    let unread = next.unread;
    const notifications = next.notifications.map((n) => {
      if (n.read) {
        pendingReads.current.delete(n.id);
        return n;
      }
      const readLocally = pendingReads.current.has(n.id) || Date.parse(n.createdAt) <= allReadAt.current;
      if (!readLocally) return n;
      unread = Math.max(0, unread - 1);
      return { ...n, read: true };
    });
    return { ...next, notifications, unread };
  }, []);

  /** Apply a snapshot in this tab and pop the live ones that belong here. */
  const apply = useCallback(
    (next: Snapshot, live: string[]) => {
      const settled = settle(next);
      setSnapshot(settled);
      if (live.length === 0) return;
      const liveSet = new Set(live);
      const fresh = settled.notifications.filter(
        (n) => liveSet.has(n.id) && !n.read && !n.quiet && !dismissed.current.has(n.id)
      );
      if (fresh.length) onArrivalRef.current();
      // A hidden tab keeps the bell current but never queues a pop-up the
      // person would only meet, stale, when they come back to it.
      if (!fresh.length || !visible()) return;
      const freshIds = new Set(fresh.map((n) => n.id));
      setIncoming((queue) => [...fresh, ...queue.filter((n) => !freshIds.has(n.id))].slice(0, MAX_LIVE_ALERTS));
    },
    [settle]
  );

  /** Leader only: fetch the list, decide what is live, share it. */
  const fetchAndShare = useCallback(
    (namedLive: string[] = []): Promise<void> => {
      if (!userId) return Promise.resolve();
      if (inflight.current) return inflight.current;
      const run = (async () => {
        // The first fetch of a leadership (page load, a tab taking over) is the
        // backlog: nothing in it pops unless the stream named it.
        const reconcile = primed.current;
        primed.current = true;
        const data = await api.get<Snapshot>('/notifications');
        const now = Date.now();
        const live = new Set(namedLive);
        // Reconciliation: a row the browser has never seen, created recently,
        // arrived while nobody was listening (stream reconnect, other instance).
        if (reconcile) {
          for (const n of data.notifications) {
            const created = Date.parse(n.createdAt);
            if (!seen.current.has(n.id) && !n.read && Number.isFinite(created) && now - created <= LIVE_WINDOW_MS) live.add(n.id);
          }
        }
        for (const n of data.notifications) seen.current.add(n.id);
        writeSeen(userId, seen.current);
        const liveIds = [...live].filter((id) => data.notifications.some((n) => n.id === id));
        lastShared.current = data;
        apply(data, liveIds);
        channel.current?.postMessage({ kind: 'snapshot', snapshot: data, live: liveIds } satisfies Message);
      })();
      inflight.current = run;
      const clear = () => {
        if (inflight.current === run) inflight.current = null;
      };
      void run.then(clear, clear);
      return run;
    },
    [userId, apply]
  );

  /** Any tab: ask for fresh data (the leader fetches; a follower asks it to). */
  const reload = useCallback((): Promise<void> => {
    if (isLeader.current) return fetchAndShare();
    channel.current?.postMessage({ kind: 'hello' } satisfies Message);
    return Promise.resolve();
  }, [fetchAndShare]);

  useEffect(() => {
    if (!userId) {
      setSnapshot({ notifications: [], actors: {}, unread: 0 });
      setIncoming([]);
      return;
    }
    let stopped = false;
    seen.current = readSeen(userId);
    pendingReads.current = new Set();
    dismissed.current = new Set();

    const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`qodo-notify:${userId}`) : null;
    channel.current = bc;
    bc?.addEventListener('message', (event: MessageEvent<Message>) => {
      const message = event.data;
      if (message.kind === 'snapshot') {
        for (const n of message.snapshot.notifications) seen.current.add(n.id);
        apply(message.snapshot, message.live);
      } else if (message.kind === 'hello') {
        // A tab just opened: hand it what we already have; no new request.
        if (!isLeader.current) return;
        if (lastShared.current) bc?.postMessage({ kind: 'snapshot', snapshot: lastShared.current, live: [] } satisfies Message);
        else void fetchAndShare().catch(() => {});
      } else if (message.kind === 'read') {
        pendingReads.current.add(message.id);
        setSnapshot((current) => settle(current));
        setIncoming((queue) => queue.filter((n) => n.id !== message.id));
      } else if (message.kind === 'read-all') {
        allReadAt.current = Date.now();
        setSnapshot((current) => settle(current));
        setIncoming([]);
      } else if (message.kind === 'dismiss') {
        dismissed.current.add(message.id);
        setIncoming((queue) => queue.filter((n) => n.id !== message.id));
      }
    });

    // ── leadership ───────────────────────────────────────────────────
    let releaseLeadership: (() => void) | null = null;
    const lead = () => {
      if (stopped) return;
      isLeader.current = true;
      primed.current = false;
      let stream: EventSource | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let backoff = FALLBACK_MIN_MS;
      let streamUp = false;

      const schedule = () => {
        if (timer) clearTimeout(timer);
        const wait = streamUp ? RECONCILE_MS : backoff;
        timer = setTimeout(async () => {
          try {
            await fetchAndShare();
            backoff = FALLBACK_MIN_MS;
          } catch {
            backoff = Math.min(FALLBACK_MAX_MS, backoff * 2);
          }
          schedule();
        }, wait);
      };

      const open = () => {
        if (typeof EventSource === 'undefined') return;
        stream = new EventSource('/api/notifications/stream');
        stream.addEventListener('ready', () => {
          streamUp = true;
          backoff = FALLBACK_MIN_MS;
          void fetchAndShare().catch(() => {});
          schedule();
        });
        stream.addEventListener('notification', (event) => {
          let id = '';
          let quiet = false;
          try {
            ({ id, quiet = false } = JSON.parse((event as MessageEvent).data || '{}'));
          } catch {
            /* a malformed signal still means "look now" */
          }
          void fetchAndShare(id && !quiet ? [id] : []).catch(() => {});
        });
        stream.addEventListener('error', () => {
          streamUp = false;
          // A closed stream (signed out, server gone) does not reconnect by
          // itself; reopen it with the same backoff as the poll.
          if (stream && stream.readyState === EventSource.CLOSED) {
            stream.close();
            stream = null;
            setTimeout(() => !stopped && isLeader.current && open(), backoff);
          }
          schedule();
        });
      };

      void fetchAndShare().catch(() => {});
      open();
      schedule();

      return () => {
        isLeader.current = false;
        if (timer) clearTimeout(timer);
        stream?.close();
      };
    };

    let cleanupLeader: (() => void) | null = null;
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      void navigator.locks.request(`qodo-notify-leader:${userId}`, () => {
        if (stopped) return Promise.resolve();
        cleanupLeader = lead() ?? null;
        // Held until this tab goes away or the user signs out.
        return new Promise<void>((resolve) => {
          releaseLeadership = resolve;
        });
      });
      // Followers ask the leader for its current snapshot straight away.
      bc?.postMessage({ kind: 'hello' } satisfies Message);
    } else {
      // No Web Locks (very old browsers): every tab leads, as before, but the
      // shared seen list and chime claims still keep it to one alert.
      cleanupLeader = lead() ?? null;
    }

    const onVisible = () => {
      if (visible()) void reload().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      cleanupLeader?.();
      releaseLeadership?.();
      bc?.close();
      channel.current = null;
      isLeader.current = false;
    };
  }, [userId, apply, settle, fetchAndShare, reload]);

  // A push tapped while no workspace tab was open lands on `/?notice=<id>`:
  // show exactly that card once, then drop the parameter so a reload doesn't.
  useEffect(() => {
    if (!userId) return;
    const params = new URLSearchParams(window.location.search);
    const notice = params.get('notice');
    if (!notice) return;
    params.delete('notice');
    const rest = params.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
    api
      .get<Snapshot>(`/notifications?notice=${encodeURIComponent(notice)}`)
      .then((data) => {
        const row = data.notifications.find((n) => n.id === notice);
        if (row && !row.read) {
          seen.current.add(row.id);
          claimChime(row.id);
          setIncoming((queue) => [row, ...queue.filter((n) => n.id !== row.id)].slice(0, MAX_LIVE_ALERTS));
        }
      })
      .catch(() => {});
  }, [userId]);

  const markRead = useCallback(async (id: string) => {
    pendingReads.current.add(id);
    setSnapshot((current) => settle(current));
    setIncoming((queue) => queue.filter((n) => n.id !== id));
    channel.current?.postMessage({ kind: 'read', id } satisfies Message);
    await api.post(`/notifications/${id}/read`).catch(() => {});
  }, [settle]);

  const markAllRead = useCallback(async () => {
    allReadAt.current = Date.now();
    setSnapshot((current) => settle(current));
    setIncoming([]);
    channel.current?.postMessage({ kind: 'read-all' } satisfies Message);
    await api.post('/notifications/read-all').catch(() => {});
  }, [settle]);

  const dismiss = useCallback((id: string) => {
    dismissed.current.add(id);
    setIncoming((queue) => queue.filter((n) => n.id !== id));
    channel.current?.postMessage({ kind: 'dismiss', id } satisfies Message);
  }, []);

  /** Show one row now (the test button, a push the person tapped). */
  const show = useCallback((notification: Notification) => {
    seen.current.add(notification.id);
    if (userId) writeSeen(userId, seen.current);
    claimChime(notification.id);
    setIncoming((queue) => [notification, ...queue.filter((n) => n.id !== notification.id)].slice(0, MAX_LIVE_ALERTS));
  }, [userId]);

  return useMemo(
    () => ({
      notifications: snapshot.notifications,
      actors: snapshot.actors,
      unread: snapshot.unread,
      incoming,
      reload,
      markRead,
      markAllRead,
      dismiss,
      show,
    }),
    [snapshot, incoming, reload, markRead, markAllRead, dismiss, show]
  );
}
