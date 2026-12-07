/**
 * Personal MCP keys: one per person or agent, each with its own scope, expiry
 * and a revoke switch.
 *
 * Only a SHA-256 hash of the key is stored; the key itself is shown once, when
 * it is created. Revoking or expiring a key stops it on the next request. The
 * NOD_MCP_TOKEN variable still works as the full-access master key, so
 * existing connections keep running until they are moved to a personal key.
 */
import crypto from 'node:crypto';
import { create, find, findOne, getStore, now } from './store.js';
import { cleanScopes, FULL_ACCESS } from './mcpScopes.js';

const PREFIX = 'qmk_';
const SEEN_EVERY_MS = 60_000;

const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

export function bearerOf(req) {
  return String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
}

/** Public view of a key: never the hash. */
export function publicKey(key) {
  return {
    id: key.id,
    name: key.name,
    hint: key.hint,
    scopes: key.scopes,
    expiresAt: key.expiresAt ?? null,
    revokedAt: key.revokedAt ?? null,
    createdAt: key.createdAt,
    createdBy: key.createdBy ?? null,
    userId: key.userId ?? null,
    lastUsedAt: key.lastUsedAt ?? null,
    lastUsedIp: key.lastUsedIp ?? null,
    status: key.revokedAt ? 'revoked' : key.expiresAt && Date.parse(key.expiresAt) <= Date.now() ? 'expired' : 'active',
  };
}

export async function createKey({ name, scopes, expiresAt, createdBy, organizationId, userId = null }) {
  const token = PREFIX + crypto.randomBytes(32).toString('base64url');
  const doc = await create('mcpKeys', {
    organizationId,
    name: String(name).trim().slice(0, 80),
    hint: `${token.slice(0, 8)}…${token.slice(-4)}`,
    tokenHash: hash(token),
    scopes: cleanScopes(scopes),
    expiresAt: expiresAt || null,
    revokedAt: null,
    createdBy,
    userId: userId || null,
    lastUsedAt: null,
  });
  return { key: publicKey(doc), token };
}

export async function listKeys(organizationId) {
  return (await find('mcpKeys', (key) => (key.organizationId ?? 'engosoft') === organizationId))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map(publicKey);
}

export async function revokeKey(id, organizationId, revokedBy) {
  const key = await findOne('mcpKeys', (k) => k.id === id && (k.organizationId ?? 'engosoft') === organizationId);
  if (!key) return null;
  if (key.revokedAt) return publicKey(key);
  const store = await getStore();
  return publicKey(await store.update('mcpKeys', key.id, { revokedAt: now(), revokedBy }));
}

/**
 * Whose key it is. A key is only the person's when an admin linked it to their
 * Qodo account (never guessed from its name): the agent then gives that person
 * exactly the dashboards this key allows. `userId: null` unlinks.
 */
export async function linkKey(id, organizationId, userId, linkedBy) {
  const key = await findOne('mcpKeys', (k) => k.id === id && (k.organizationId ?? 'engosoft') === organizationId);
  if (!key) return null;
  const store = await getStore();
  return publicKey(await store.update('mcpKeys', key.id, { userId: userId || null, linkedBy, linkedAt: now() }));
}

/**
 * What this person may read of the dashboards behind the gateway through the
 * agent: the union of their live (not revoked, not expired) linked keys, or
 * null when they have none. Admins do not use this (they have everything).
 */
export async function scopesForUser(user) {
  const organizationId = user.organizationId ?? 'engosoft';
  const live = await find(
    'mcpKeys',
    (k) => k.userId === user.id && (k.organizationId ?? 'engosoft') === organizationId && !k.revokedAt && !(k.expiresAt && Date.parse(k.expiresAt) <= Date.now())
  );
  if (!live.length) return null;
  const merged = { actions: false };
  for (const key of live) {
    const scopes = cleanScopes(key.scopes);
    merged.actions = merged.actions || scopes.actions === true;
    for (const app of ['qodo', 'insights', 'pulse', 'bibo']) {
      if (scopes[app] === undefined) continue;
      if (scopes[app] === null || merged[app] === null) merged[app] = null;
      else merged[app] = [...new Set([...(merged[app] ?? []), ...scopes[app]])];
    }
  }
  return merged;
}

const digest = (value) => crypto.createHash('sha256').update(value).digest();

/**
 * Who is calling: the master key, a live personal key, or nobody.
 * Returns `{ id, name, scopes, master }` or null.
 */
export async function authenticateKey(req) {
  const supplied = bearerOf(req);
  if (!supplied) return null;
  const master = String(process.env.NOD_MCP_TOKEN || '').trim();
  if (master && crypto.timingSafeEqual(digest(supplied), digest(master))) {
    return { id: 'master', name: 'NOD_MCP_TOKEN', scopes: FULL_ACCESS, master: true };
  }
  if (!supplied.startsWith(PREFIX)) return null;
  const wanted = hash(supplied);
  const key = await findOne('mcpKeys', (k) => k.tokenHash === wanted);
  if (!key || key.revokedAt) return null;
  if (key.expiresAt && Date.parse(key.expiresAt) <= Date.now()) return null;
  if (Date.now() - Date.parse(key.lastUsedAt || 0) > SEEN_EVERY_MS) {
    const store = await getStore();
    await store.update('mcpKeys', key.id, { lastUsedAt: now(), lastUsedIp: req.ip ?? null }).catch(() => {});
  }
  return { id: key.id, name: key.name, scopes: cleanScopes(key.scopes), master: false, organizationId: key.organizationId };
}

/** True when the endpoint can answer at all: a master key or at least one personal key exists. */
export async function anyKeyConfigured() {
  if (String(process.env.NOD_MCP_TOKEN || '').trim()) return true;
  return (await find('mcpKeys', (key) => !key.revokedAt)).length > 0;
}
