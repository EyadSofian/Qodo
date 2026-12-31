/**
 * The bridge between the workspace and the standalone Qodo Chat.
 *
 * The standalone chat is its own service with its own database and accounts,
 * so its "Qodo Assistant" cannot run the Qodo agent itself. Two signed calls
 * connect them, both keyed with the secret they already share for single
 * sign-on (SSO_SECRET in the workspace = CHAT_SSO_SECRET in the chat):
 *
 *   chat → workspace   POST /api/agent/bridge          audience qodo-agent-bridge
 *     "this account (e-mail) wrote this to Qodo Assistant" → the agent's reply,
 *     run as the workspace user with that e-mail, with their permissions.
 *   workspace → chat   POST /api/chat/bridge/assistant audience qodo-chat-bridge
 *     "post this as Qodo Assistant to this e-mail" (the daily check-in).
 *
 * A token is good for one minute, names the person (sub = e-mail), and carries
 * a hash of the exact request body, so it cannot be replayed with other text.
 * The audiences differ from the sign-in token's ("chat"), so a sign-in token is
 * never accepted here, nor a bridge token for sign-in.
 */

import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

export const AGENT_BRIDGE_AUDIENCE = 'qodo-agent-bridge';
export const CHAT_BRIDGE_AUDIENCE = 'qodo-chat-bridge';
/** chat app → workspace: the app's own tabs (leave, attendance, tasks, reminders) for the signed-in person. */
export const APP_BRIDGE_AUDIENCE = 'qodo-app-bridge';
/** workspace → chat app: an administrator reading conversations with Mosaed (oversight.js). */
export const OVERSIGHT_BRIDGE_AUDIENCE = 'qodo-oversight-bridge';
const ISSUER = 'qodo-bridge';

const keyOf = (secret) => (secret && String(secret).length >= 16 ? new TextEncoder().encode(String(secret)) : null);
const digest = (body) => crypto.createHash('sha256').update(body).digest('base64url');

/** The request body (a string) and its Authorization header. */
export async function signBridgeRequest(secret, { audience, email, payload }) {
  const key = keyOf(secret);
  if (!key) throw Object.assign(new Error('bridge_not_configured'), { code: 'bridge_not_configured' });
  const body = JSON.stringify(payload ?? {});
  const token = await new SignJWT({ h: digest(body) })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setAudience(audience)
    .setSubject(String(email).toLowerCase())
    .setIssuedAt()
    .setExpirationTime('60s')
    .sign(key);
  return { body, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } };
}

/**
 * The e-mail a bridge request speaks for, or null. `rawBody` must be the exact
 * bytes received (express.json's `verify` keeps them).
 */
export async function verifyBridgeRequest(secret, { audience, authorization, rawBody }) {
  const key = keyOf(secret);
  const token = String(authorization || '').replace(/^Bearer\s+/i, '');
  if (!key || !token) return null;
  try {
    // Two servers sign and check these, and their clocks never agree to the
    // second: without a tolerance a token issued a moment "in the future" by
    // the other clock is refused (jose: iat should be in the past), which
    // showed up as random 401s — Mosaed not answering, tabs signing people out.
    const { payload } = await jwtVerify(token, key, { issuer: ISSUER, audience, algorithms: ['HS256'], maxTokenAge: '90s', clockTolerance: 30 });
    if (!payload.sub || payload.h !== digest(rawBody ?? '')) return null;
    return String(payload.sub).toLowerCase();
  } catch {
    return null;
  }
}

/** express.json that keeps the raw body for verifyBridgeRequest. */
export const keepRawBody = (req, _res, buffer) => {
  req.rawBody = buffer.toString('utf8');
};
