import { Router } from 'express';
import { find, findOne, getStore } from '../store.js';
import {
  clearSession,
  googleClientId,
  hashPassword,
  issueSession,
  issueSsoToken,
  logActivity,
  requireAuth,
  verifyGoogleCredential,
  verifyPassword,
  verifySsoToken,
} from '../auth.js';
import { can, canOpenApp, isActiveUser, publicUser } from '../../shared/permissions.js';
import { getSession, liveSessionsOf, publicSession, revokeSession } from '../sessions.js';
import { visiblePeople } from '../taskAccess.js';
import { organizationOf } from '../../shared/organization.js';
import { completePasswordReset, emailPasswordReset } from '../passwordRecovery.js';
import { mailConfigured } from '../mail.js';

const router = Router();

/** Public bootstrap for Google Identity Services. No secret is returned. */
router.get('/google/config', (_req, res) => {
  res.json({ enabled: Boolean(googleClientId()), clientId: googleClientId() || null });
});

/**
 * Failed logins are throttled per email+IP. Small in-memory window — enough to
 * stop credential stuffing against a workspace this size without dragging in
 * Redis. Restarting clears it, which is acceptable.
 */
const attempts = new Map();
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 10 * 60 * 1000;

function throttleKey(req, email) {
  return `${req.ip}|${email}`;
}

function tooManyAttempts(key) {
  const entry = attempts.get(key);
  if (!entry) return false;
  if (Date.now() - entry.first > WINDOW_MS) {
    attempts.delete(key);
    return false;
  }
  return entry.count >= MAX_ATTEMPTS;
}

function recordFailure(key) {
  const entry = attempts.get(key);
  if (!entry || Date.now() - entry.first > WINDOW_MS) {
    attempts.set(key, { count: 1, first: Date.now() });
  } else {
    entry.count += 1;
  }
}

router.post('/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) {
    return res.status(400).json({ error: 'missing_credentials' });
  }

  const key = throttleKey(req, email);
  if (tooManyAttempts(key)) {
    return res.status(429).json({ error: 'too_many_attempts' });
  }

  const user = await findOne('users', (u) => u.email === email);
  const ok = user && (await verifyPassword(password, user.passwordHash));

  // Same response for "no such user" and "wrong password" — don't leak which.
  if (!ok) {
    recordFailure(key);
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  // The password was right, so saying which kind of "not yet" this is leaks
  // nothing they don't already know — and "waiting for approval" is the one
  // message that stops them from filing a ticket about a broken login.
  if (user.status === 'pending') {
    return res.status(403).json({ error: 'account_pending' });
  }
  if (!isActiveUser(user)) {
    return res.status(403).json({ error: 'account_disabled' });
  }

  attempts.delete(key);
  const store = await getStore();
  const fresh = await store.update('users', user.id, { lastLoginAt: new Date().toISOString() }, user)
    ?? await store.get('users', user.id);
  if (!isActiveUser(fresh) || fresh.passwordHash !== user.passwordHash) {
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  await issueSession(res, fresh, req);
  await logActivity({ actorId: user.id, action: 'login', subject: 'session', subjectId: user.id });

  res.json({ user: publicUser(fresh) });
});

router.post('/google', async (req, res) => {
  if (!googleClientId()) return res.status(503).json({ error: 'google_not_configured' });

  let identity;
  try {
    identity = await verifyGoogleCredential(req.body?.credential);
  } catch (error) {
    const code = ['google_email_unverified', 'google_not_configured'].includes(error?.code)
      ? error.code
      : 'google_token_invalid';
    return res.status(code === 'google_not_configured' ? 503 : 401).json({ error: code });
  }

  // Exact pre-provisioning is the admission policy. Owning any Gmail account
  // proves identity; it does not make that person an Engosoft employee.
  const user = await findOne('users', (candidate) => candidate.email === identity.email);
  if (!user) return res.status(403).json({ error: 'google_account_not_invited' });
  if (user.googleSub && user.googleSub !== identity.sub) {
    return res.status(403).json({ error: 'google_account_mismatch' });
  }
  if (user.status === 'pending') return res.status(403).json({ error: 'account_pending' });
  if (!isActiveUser(user)) return res.status(403).json({ error: 'account_disabled' });

  const store = await getStore();
  await store.update('users', user.id, {
    googleSub: user.googleSub || identity.sub,
    googleLinkedAt: user.googleLinkedAt || new Date().toISOString(),
    lastLoginAt: new Date().toISOString(),
  });
  const fresh = await findOne('users', (candidate) => candidate.id === user.id);
  await issueSession(res, fresh, req);
  await logActivity({
    actorId: fresh.id,
    action: 'login.google',
    subject: 'session',
    subjectId: fresh.id,
  });
  res.json({ user: publicUser(fresh) });
});

router.post('/logout', async (req, res) => {
  await clearSession(res, req);
  res.json({ ok: true });
});

/* ── Devices: where this account is signed in ───────────────────── */

router.get('/sessions', requireAuth, async (req, res) => {
  const sessions = await liveSessionsOf(req.user.id);
  res.json({ sessions: sessions.map((session) => publicSession(session, req.sessionId)) });
});

/** Signs one device out. Only the account's own devices; this one is a logout. */
router.post('/sessions/:id/revoke', requireAuth, async (req, res) => {
  const session = await getSession(req.params.id);
  if (!session || session.userId !== req.user.id) return res.status(404).json({ error: 'session_not_found' });
  if (session.id === req.sessionId) {
    await clearSession(res, req);
    return res.json({ ok: true, signedOut: true });
  }
  if (!session.revokedAt) await revokeSession(session.id, req.user.id);
  await logActivity({
    actorId: req.user.id,
    action: 'session.revoke',
    subject: 'session',
    subjectId: session.id,
    meta: { os: session.os, browser: session.browser },
  });
  res.json({ ok: true, signedOut: false });
});

/** Every device but this one. */
router.post('/sessions/revoke-others', requireAuth, async (req, res) => {
  const others = (await liveSessionsOf(req.user.id)).filter((session) => session.id !== req.sessionId);
  for (const session of others) await revokeSession(session.id, req.user.id);
  await logActivity({
    actorId: req.user.id,
    action: 'session.revoke_others',
    subject: 'session',
    subjectId: req.user.id,
    meta: { count: others.length },
  });
  res.json({ ok: true, revoked: others.length });
});

router.get('/me', (req, res) => {
  res.json({ user: publicUser(req.user) });
});

const recoveryRequests = new Map();
const RECOVERY_WINDOW_MS = 15 * 60_000;

function recoveryLimited(key, limit) {
  const now = Date.now();
  const entry = recoveryRequests.get(key);
  if (!entry || now - entry.first >= RECOVERY_WINDOW_MS) {
    recoveryRequests.set(key, { first: now, count: 1 });
    return false;
  }
  if (entry.count >= limit) return true;
  entry.count += 1;
  return false;
}

function passwordResetOrigin() {
  const value = process.env.PUBLIC_URL || process.env.APP_URL
    || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '');
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

router.post('/password/request', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'invalid_email' });
  }
  const origin = passwordResetOrigin();
  if (!origin || !mailConfigured()) return res.status(503).json({ error: 'password_reset_unavailable' });
  if (recoveryLimited(`ip:${req.ip}`, 30) || recoveryLimited(`email:${email}`, 3)) {
    return res.status(429).json({ error: 'too_many_attempts' });
  }

  // Give the same response for an unknown, pending, or active account. Sending
  // after the response also avoids exposing account existence through SMTP time.
  res.status(202).json({ ok: true });
  setImmediate(() => {
    emailPasswordReset(email, origin).catch((error) => {
      console.warn('[auth] password recovery request failed:', error?.code || error?.message);
    });
  });
});

router.post('/password/reset', async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const key = 'password-reset|' + req.ip;
  if (tooManyAttempts(key)) return res.status(429).json({ error: 'too_many_attempts' });
  const { password, token } = req.body ?? {};
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'weak_password', minLength: 8 });
  }
  if (Buffer.byteLength(password) > 72) return res.status(400).json({ error: 'password_too_long' });

  recordFailure(key);
  try {
    if (!(await completePasswordReset(token, password))) {
      return res.status(400).json({ error: 'password_reset_invalid' });
    }
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

router.post('/password', requireAuth, async (req, res) => {
  const current = String(req.body?.currentPassword || '');
  const next = String(req.body?.newPassword || '');
  if (next.length < 8) {
    return res.status(400).json({ error: 'weak_password', minLength: 8 });
  }
  if (!(await verifyPassword(current, req.user.passwordHash))) {
    return res.status(403).json({ error: 'wrong_password' });
  }
  const store = await getStore();
  await store.update('users', req.user.id, { passwordHash: await hashPassword(next) });
  await logActivity({
    actorId: req.user.id,
    action: 'password.change',
    subject: 'user',
    subjectId: req.user.id,
  });
  res.json({ ok: true });
});

/**
 * SSO — the hub hands a short-lived, audience-scoped token to a sibling app.
 *
 * The token is returned in the response body, never in a URL: query strings end
 * up in browser history, proxy logs and Referer headers. Callers pass it in an
 * Authorization header or a postMessage handshake. See docs/SSO.md.
 */
router.post('/sso/token', requireAuth, async (req, res) => {
  const appId = String(req.body?.appId || '');
  if (['insights', 'data-analysis'].includes(appId) && organizationOf(req.user) !== 'engosoft') {
    return res.status(403).json({ error: 'app_not_allowed' });
  }
  const app = await findOne('apps', (a) => a.id === appId);
  if (!app) return res.status(404).json({ error: 'unknown_app' });
  if (!canOpenApp(req.user, app.id)) return res.status(403).json({ error: 'app_not_allowed' });

  const token = await issueSsoToken(req.user, app.id);
  res.json({ token, expiresIn: 300, audience: app.id });
});

/**
 * Where each app that takes a form handoff receives it. Configured, never taken
 * from the request: the browser posts the token only to this address, so the
 * handoff page cannot be pointed at someone else. Add an app by giving it an
 * env var here and a form endpoint on its side.
 */
function handoffTarget(appId) {
  if (appId === 'insights' && process.env.INSIGHTS_SSO_SECRET?.trim()) {
    return 'https://engosoft-insights-hub-production.up.railway.app/api/auth/sso';
  }
  if (appId === 'data-analysis' && process.env.DATA_ANALYSIS_SSO_SECRET?.trim()) {
    return 'https://data-analysis-production-2b3070ad.up.railway.app/api/auth/sso';
  }
  if (appId === 'chat' && process.env.CHAT_STANDALONE_URL) {
    try {
      return new URL('/api/chat/auth/sso/form', process.env.CHAT_STANDALONE_URL).href;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * SSO by top-level form post (`/sso/:appId` in the browser): the token and the
 * one address it may be posted to. Used where the app lives on another site
 * and a cross-site fetch could not set its cookie.
 */
router.post('/sso/handoff', requireAuth, async (req, res) => {
  const appId = String(req.body?.appId || '');
  if (['insights', 'data-analysis'].includes(appId) && organizationOf(req.user) !== 'engosoft') {
    return res.status(403).json({ error: 'app_not_allowed' });
  }
  const action = handoffTarget(appId);
  if (!action) return res.status(404).json({ error: 'no_handoff' });
  const app = await findOne('apps', (a) => a.id === appId);
  if (!app) return res.status(404).json({ error: 'unknown_app' });
  if (!canOpenApp(req.user, app.id)) return res.status(403).json({ error: 'app_not_allowed' });
  if (app.requires && !can(req.user, app.requires)) return res.status(403).json({ error: 'app_not_allowed' });
  res.set('Cache-Control', 'no-store').json({ token: await issueSsoToken(req.user, app.id), action, expiresIn: 300 });
});

/** Sibling apps that would rather not carry the JWT library call this. */
router.post('/sso/verify', async (req, res) => {
  const token = String(req.body?.token || '');
  const audience = String(req.body?.audience || '').trim();
  if (!audience) return res.status(400).json({ valid: false, error: 'audience_required' });
  try {
    const payload = await verifySsoToken(token, audience);
    res.json({ valid: true, user: payload });
  } catch (err) {
    res.status(401).json({ valid: false, error: err.code || 'invalid_token' });
  }
});

/** Who else is in the workspace — used by task assignment pickers. */
router.get('/directory', requireAuth, async (req, res) => {
  const users = visiblePeople(req.user, await find('users', isActiveUser));
  res.json({
    users: users
      .map((u) => ({
        id: u.id,
        organizationId: organizationOf(u),
        name: u.name,
        email: u.email,
        title: u.title ?? null,
        avatarColor: u.avatarColor ?? '#1D6FB8',
        department: u.department ?? 'general',
        subteam: u.subteam ?? null,
        jobRole: u.jobRole ?? null,
        role: u.role,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ar')),
  });
});

export default router;
