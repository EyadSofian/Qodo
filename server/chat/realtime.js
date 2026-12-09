/**
 * Qodo Chat — live events and presence.
 *
 * Server-Sent Events down, ordinary HTTPS requests up. A chat needs the server
 * to push and the client to send, and SSE plus POST does both through every
 * proxy and load balancer that already carries the rest of the app, with
 * automatic reconnects built into the browser. Everything published here has
 * already been written to the database: an event is a courtesy that saves a
 * refetch, and a client that missed one catches up from the API on reconnect.
 *
 * PostgreSQL fan-out is on by default whenever a database is configured:
 * every instance LISTENs on one channel and NOTIFY carries each event to
 * whichever instance holds the recipient's connection — no Redis to run, and
 * one idle LISTEN connection costs nothing when there is only one instance.
 * `CHAT_REALTIME_FANOUT=local` turns it off (e.g. a database that cannot run
 * LISTEN/NOTIFY). A payload too big for NOTIFY (8 KB) travels as a reference
 * that the receiving instance resolves from the database.
 *
 * Presence is derived from open streams, never declared by the client:
 * somebody is online exactly while a tab of theirs holds a stream open. Across
 * instances each one announces its own people, with a heartbeat so a crashed
 * instance's people go offline instead of staying green forever.
 */

import crypto from 'node:crypto';

const CHANNEL = 'qodo_chat_events';
const NOTIFY_LIMIT = 7600;
const HEARTBEAT_MS = 25_000;
const REMOTE_TTL_MS = 70_000;

export function createRealtime({ db = null, fanout = 'local', log = console } = {}) {
  const instanceId = crypto.randomUUID();
  /** userId → { orgId, responses:Set } for connections held by this process. */
  const local = new Map();
  /** instanceId → { at, users: Map(userId → orgId) } announced by other processes. */
  const remote = new Map();
  const resolvers = new Map();
  const deliveryHooks = new Set();
  let listener = null;
  let heartbeat = null;
  let usePostgres = fanout === 'postgres' && Boolean(db?.isAvailable?.());

  /* ── writing frames ─────────────────────────────────────────────── */

  function writeTo(entry, frame) {
    let wrote = false;
    for (const response of entry.responses) {
      if (response.writableEnded || response.destroyed) {
        entry.responses.delete(response);
        continue;
      }
      try {
        response.write(frame);
        wrote = true;
      } catch {
        entry.responses.delete(response);
      }
    }
    return wrote;
  }

  function deliverLocal(userIds, name, data) {
    const frame = `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const userId of userIds) {
      const entry = local.get(userId);
      if (!entry?.responses.size) continue;
      if (writeTo(entry, frame)) {
        for (const hook of deliveryHooks) {
          try {
            hook(userId, name, data);
          } catch (error) {
            log.warn('[chat] delivery hook failed —', error.message);
          }
        }
      }
    }
  }

  function deliverLocalOrg(orgId, name, data, exceptUserId) {
    const ids = [];
    for (const [userId, entry] of local) {
      if (entry.orgId === orgId && userId !== exceptUserId) ids.push(userId);
    }
    deliverLocal(ids, name, data);
  }

  /* ── cross-instance fan-out ─────────────────────────────────────── */

  async function notify(payload) {
    if (!usePostgres) return;
    try {
      await db.query('SELECT pg_notify($1, $2)', [CHANNEL, JSON.stringify(payload)]);
    } catch (error) {
      log.warn('[chat] fan-out notify failed —', error.message);
    }
  }

  async function onRemote(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!message || message.i === instanceId) return;

    if (message.t === 'event') {
      let data = message.d;
      if (data === undefined && message.ref) {
        const resolve = resolvers.get(message.e);
        if (!resolve) return;
        data = await resolve(message.ref).catch(() => null);
        if (!data) return;
      }
      if (message.org) deliverLocalOrg(message.org, message.e, data, message.x);
      else deliverLocal(message.u ?? [], message.e, data);
      return;
    }

    if (message.t === 'presence' || message.t === 'heartbeat') {
      const entry = remote.get(message.i) ?? { at: 0, users: new Map() };
      if (message.t === 'heartbeat') {
        if (message.first) entry.users = new Map();
        for (const [userId, orgId] of message.users ?? []) entry.users.set(userId, orgId);
      } else if (message.on) {
        entry.users.set(message.u, message.org);
      } else {
        entry.users.delete(message.u);
      }
      entry.at = Date.now();
      remote.set(message.i, entry);
      // Only the instance where the change happened tells people about it
      // (through the event path above), so nothing is announced twice here.
      return;
    }

    if (message.t === 'hello') sendHeartbeat();
  }

  function sendHeartbeat() {
    if (!usePostgres) return;
    const users = [...local].filter(([, entry]) => entry.responses.size > 0).map(([id, entry]) => [id, entry.orgId]);
    // NOTIFY payloads are capped, so a busy instance announces in chunks.
    const chunk = 120;
    if (users.length === 0) {
      void notify({ t: 'heartbeat', i: instanceId, first: true, users: [] });
      return;
    }
    for (let index = 0; index < users.length; index += chunk) {
      void notify({ t: 'heartbeat', i: instanceId, first: index === 0, users: users.slice(index, index + chunk) });
    }
  }

  function pruneRemote() {
    const cutoff = Date.now() - REMOTE_TTL_MS;
    for (const [id, entry] of remote) if (entry.at < cutoff) remote.delete(id);
  }

  async function start() {
    if (!usePostgres) return;
    try {
      listener = await db.listenClient();
      listener.on('notification', (message) => {
        if (message.channel === CHANNEL) void onRemote(message.payload);
      });
      listener.on('error', (error) => log.warn('[chat] fan-out listener errored —', error.message));
      await listener.query(`LISTEN ${CHANNEL}`);
      heartbeat = setInterval(() => {
        pruneRemote();
        sendHeartbeat();
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
      await notify({ t: 'hello', i: instanceId });
      sendHeartbeat();
      log.log('[chat] realtime fan-out over PostgreSQL is on');
    } catch (error) {
      usePostgres = false;
      log.error('[chat] could not start PostgreSQL fan-out, staying single-instance —', error.message);
    }
  }

  async function stop() {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    if (listener) await listener.end().catch(() => {});
    listener = null;
    for (const entry of local.values()) {
      for (const response of entry.responses) response.end?.();
    }
    local.clear();
  }

  /* ── presence ───────────────────────────────────────────────────── */

  function onlineElsewhere(userId) {
    pruneRemote();
    for (const entry of remote.values()) if (entry.users.has(userId)) return true;
    return false;
  }

  function isOnline(userId) {
    return Boolean(local.get(userId)?.responses.size) || onlineElsewhere(userId);
  }

  function onlineIds(orgId) {
    const ids = new Set();
    for (const [userId, entry] of local) if (entry.orgId === orgId && entry.responses.size) ids.add(userId);
    pruneRemote();
    for (const entry of remote.values()) {
      for (const [userId, org] of entry.users) if (org === orgId) ids.add(userId);
    }
    return [...ids];
  }

  function announcePresence(user, online) {
    if (onlineElsewhere(user.id)) return;
    publishOrg(user.orgId, 'presence', { userId: user.id, online }, user.id);
  }

  /**
   * Hold one SSE response open for a user. Returns the cleanup to run when the
   * request closes.
   */
  function subscribe(user, response) {
    const entry = local.get(user.id) ?? { orgId: user.orgId, responses: new Set() };
    entry.responses.add(response);
    local.set(user.id, entry);
    if (entry.responses.size === 1) {
      void notify({ t: 'presence', i: instanceId, u: user.id, org: user.orgId, on: true });
      announcePresence(user, true);
    }
    return () => {
      entry.responses.delete(response);
      if (entry.responses.size > 0) return;
      // A reconnect can install a new entry before this one is torn down;
      // only the entry that is still the live one may be dropped.
      if (local.get(user.id) !== entry) return;
      local.delete(user.id);
      void notify({ t: 'presence', i: instanceId, u: user.id, org: user.orgId, on: false });
      announcePresence(user, false);
    };
  }

  /* ── publishing ─────────────────────────────────────────────────── */

  /**
   * Send one event to some people. `ref`, when given, is what another
   * instance needs to rebuild `data` if `data` is too big for NOTIFY.
   */
  function publish(userIds, name, data, { ref } = {}) {
    const ids = [...new Set(userIds)].filter(Boolean);
    if (ids.length === 0) return;
    deliverLocal(ids, name, data);
    if (!usePostgres) return;
    const full = { t: 'event', i: instanceId, u: ids, e: name, d: data };
    if (JSON.stringify(full).length <= NOTIFY_LIMIT) {
      void notify(full);
    } else if (ref) {
      // Recipient lists can be long too; chunk them.
      for (let index = 0; index < ids.length; index += 150) {
        void notify({ t: 'event', i: instanceId, u: ids.slice(index, index + 150), e: name, ref });
      }
    } else {
      log.warn(`[chat] ${name} too large for fan-out and has no reference; other instances miss it`);
    }
  }

  function publishOrg(orgId, name, data, exceptUserId) {
    deliverLocalOrg(orgId, name, data, exceptUserId);
    void notify({ t: 'event', i: instanceId, org: orgId, x: exceptUserId ?? null, e: name, d: data });
  }

  return {
    instanceId,
    start,
    stop,
    subscribe,
    publish,
    publishOrg,
    isOnline,
    onlineIds,
    hasLocalConnection: (userId) => Boolean(local.get(userId)?.responses.size),
    /** How another instance rebuilds an event that arrived as a reference. */
    resolver: (name, fn) => resolvers.set(name, fn),
    /** Called each time an event was written to at least one live stream of a user. */
    onDelivered: (fn) => deliveryHooks.add(fn),
    get fanout() {
      return usePostgres ? 'postgres' : 'local';
    },
  };
}
