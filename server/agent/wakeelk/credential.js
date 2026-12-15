/**
 * The per-employee tool credential Mosaed hands to Wakeelk (ADR-107).
 *
 * When Mosaed's brain runs on Wakeelk, every tool still runs here, in Qodo, as
 * the employee who asked: Wakeelk calls /api/agent-tools with this token in a
 * header, and the token says who. The model never sees it — Wakeelk keeps it
 * beside the end user and adds it to each tool request itself.
 *
 * It is the same kind of token as the bridge between the workspace and the
 * standalone «مساعد» app (server/chat/bridge.js): HS256, signed with the secret
 * Qodo already has (MOSAED_TOOLS_SECRET, else SSO_SECRET — nothing new to
 * rotate), naming the person by e-mail. Its audience is its own, so a bridge or
 * sign-in token is never accepted for tools, nor this one anywhere else.
 *
 * Three limits make a leaked token close to worthless:
 *   - it lives at most 15 minutes (a turn has a 2-minute budget);
 *   - it is good only while its own turn runs: this process remembers the
 *     tokens it minted (by `jti`) and forgets each when the turn ends, so a
 *     token replayed after the turn is refused even inside its 15 minutes;
 *   - it carries the turn's tool scope — the lite tool set, or read-only for a
 *     scheduled report — and /api/agent-tools enforces it.
 */

import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

export const TOOLS_AUDIENCE = 'qodo-agent-tools';
const ISSUER = 'qodo-mosaed';
const MAX_SECONDS = 15 * 60;

/** The header Wakeelk forwards the credential in (configured on the Wakeelk tool, never shown to the model). */
export const CREDENTIAL_HEADER = 'x-qodo-user-token';

const secret = () => process.env.MOSAED_TOOLS_SECRET || process.env.SSO_SECRET || '';
const keyOf = (value) => (value && String(value).length >= 16 ? new TextEncoder().encode(String(value)) : null);

/** Turns in flight: jti → expiry (ms). */
const live = new Map();

function sweep(now = Date.now()) {
  for (const [jti, until] of live) if (until <= now) live.delete(jti);
}

export function credentialsConfigured() {
  return Boolean(keyOf(secret()));
}

/**
 * A token for one turn of `user`. `scope`: 'full' (every tool the person has),
 * 'lite' (the lite path's tools) or 'read' (no writes — a scheduled report).
 * Returns `{ token, jti, release }`; call `release()` when the turn ends.
 */
export async function mintToolCredential(user, { conversationId = null, scope = 'full', seconds = 10 * 60 } = {}) {
  const key = keyOf(secret());
  if (!key) throw Object.assign(new Error('tools_credential_not_configured'), { code: 'tools_credential_not_configured' });
  if (!['full', 'lite', 'read'].includes(scope)) throw new Error(`unknown scope ${scope}`);
  const ttl = Math.max(30, Math.min(MAX_SECONDS, Math.round(seconds)));
  const jti = crypto.randomBytes(16).toString('base64url');
  const token = await new SignJWT({ uid: String(user.id), scope, ...(conversationId ? { cid: String(conversationId).slice(0, 120) } : {}) })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setAudience(TOOLS_AUDIENCE)
    .setSubject(String(user.email || '').toLowerCase())
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(key);
  sweep();
  live.set(jti, Date.now() + ttl * 1000);
  return { token, jti, release: () => live.delete(jti) };
}

/**
 * The person and scope a token speaks for, or null. Refused: a bad signature,
 * another audience, expired, or a turn that has already ended.
 */
export async function verifyToolCredential(token) {
  const key = keyOf(secret());
  const value = String(token || '').replace(/^Bearer\s+/i, '').trim();
  if (!key || !value) return null;
  try {
    const { payload } = await jwtVerify(value, key, { issuer: ISSUER, audience: TOOLS_AUDIENCE, algorithms: ['HS256'], maxTokenAge: `${MAX_SECONDS}s`, clockTolerance: 30 });
    if (!payload.sub || !payload.jti || !payload.uid) return null;
    sweep();
    if (!live.has(payload.jti)) return null;
    const scope = ['full', 'lite', 'read'].includes(payload.scope) ? payload.scope : 'read';
    return { email: String(payload.sub).toLowerCase(), userId: String(payload.uid), scope, conversationId: payload.cid ?? null, jti: payload.jti };
  } catch {
    return null;
  }
}

/** Tests only. */
export function _forgetAllCredentials() {
  live.clear();
}
