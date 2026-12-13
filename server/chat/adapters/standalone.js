/**
 * Qodo Chat on its own.
 *
 * When the chat is deployed without the workspace it has to answer the
 * identity questions itself: its own accounts (in `qodo_chat.accounts`), its
 * own signed session cookie, its own phone push, and tasks that live in the
 * chat's own table. Two optional bridges back to the workspace:
 *
 *   • Single sign-on — with CHAT_SSO_SECRET set to the workspace's SSO_SECRET,
 *     the workspace can hand a signed-in employee straight in (audience
 *     `chat`, the same five-minute token every Engosoft app accepts), and the
 *     account is created on first arrival.
 *   • A first administrator from CHAT_ADMIN_EMAIL / CHAT_ADMIN_PASSWORD, created
 *     only when the accounts table is empty.
 */

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { rateLimiter } from '../service.js';
import { fail } from '../policy.js';

const S = 'qodo_chat';
const COOKIE = 'qodo_chat_session';
/*
 * The app lives on people's phones, so a session stays while it is used: it
 * lasts CHAT_SESSION_DAYS (30 by default) and is renewed at most once an hour
 * by any request. A fixed 12 hours sent everyone back to the login screen
 * every day, often mid-use. Disabling an account or resetting its password
 * still ends every session at once (session_epoch, checked on each request).
 */
const RENEW_AFTER_SECONDS = 3600;
const PALETTE = ['#1F3A5F', '#2F4B6E', '#3D5A80', '#40566B', '#4A5D73', '#5B6B7F', '#33506B', '#475569'];

function secretFrom(value, name, env) {
  if (value && value.length >= 16) return new TextEncoder().encode(value);
  if (env.NODE_ENV === 'production') throw new Error(`${name} must be set (16+ characters) in production`);
  console.warn(`[chat] ${name} not set — using a random key; sessions end on restart`);
  return new Uint8Array(crypto.randomBytes(32));
}

function account(row) {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    email: row.email,
    title: row.title ?? '',
    department: row.department ?? '',
    avatarColor: row.avatar_color ?? null,
    avatarUrl: null,
    isAdmin: row.role === 'admin',
    canCreateTasks: true,
  };
}

function adminView(row) {
  return {
    ...account(row),
    role: row.role,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
  };
}

export function createStandaloneAdapter(env = process.env) {
  const orgId = env.CHAT_ORG_ID || 'default';
  const orgName = env.CHAT_ORG_NAME || 'Qodo Chat';
  const sessionKey = secretFrom(env.CHAT_SESSION_SECRET, 'CHAT_SESSION_SECRET', env);
  const ssoKey = env.CHAT_SSO_SECRET ? new TextEncoder().encode(env.CHAT_SSO_SECRET) : null;
  // The workspace this chat trusts for single sign-on, as an origin
  // (https://host). Its /sso/chat page is where "Sign in with Engosoft" goes,
  // and the only origin allowed to post a token to /auth/sso/form.
  const ssoHub = (() => {
    try {
      return env.CHAT_SSO_HUB_ORIGIN ? new URL(env.CHAT_SSO_HUB_ORIGIN).origin : null;
    } catch {
      return null;
    }
  })();
  const ssoLimiter = rateLimiter({ limit: 30, windowMs: 15 * 60_000 });

  /**
   * Turn a workspace SSO token into this chat's account: verify it (issuer,
   * audience, five-minute expiry), find the account by email, or create it
   * unless provisioning is off. Returns the account row or an error code.
   */
  async function accountFromSso(token) {
    let payload;
    try {
      ({ payload } = await jwtVerify(String(token || ''), ssoKey, {
        issuer: 'engosoft-workspace',
        audience: env.CHAT_SSO_AUDIENCE || 'chat',
      }));
    } catch {
      return { error: 'invalid_token', status: 401 };
    }
    const email = String(payload.email || '').toLowerCase();
    if (!email) return { error: 'invalid_token', status: 401 };
    let row = await db.row(`SELECT * FROM ${S}.accounts WHERE org_id = $1 AND lower(email) = $2`, [orgId, email]);
    if (!row) {
      if (env.CHAT_SSO_PROVISION === 'false') return { error: 'no_account', status: 403 };
      row = await createAccount({
        email,
        name: payload.name || email,
        role: payload.role === 'admin' ? 'admin' : 'member',
        department: payload.department || '',
      });
    }
    if (row.status !== 'active') return { error: 'account_disabled', status: 403 };
    return { row };
  }
  const secure = env.NODE_ENV === 'production';
  const loginLimiter = rateLimiter({ limit: 10, windowMs: 15 * 60_000 });
  let db = null;
  let webpush = null;
  let directoryCache = null;
  let dummyHash = null;
  const sessionCache = new Map();

  const invalidate = () => {
    directoryCache = null;
    sessionCache.clear();
  };

  const sessionDays = Math.min(Math.max(Number(env.CHAT_SESSION_DAYS) || 30, 1), 90);

  async function setSessionCookie(res, row) {
    const token = await new SignJWT({ org: row.org_id, ep: row.session_epoch })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(row.id)
      .setIssuer('qodo-chat')
      .setIssuedAt()
      .setExpirationTime(`${sessionDays}d`)
      .sign(sessionKey);
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      maxAge: sessionDays * 86_400_000,
      path: '/',
    });
  }

  async function issue(res, row) {
    await setSessionCookie(res, row);
    await db.query(`UPDATE ${S}.accounts SET last_login_at = now() WHERE id = $1`, [row.id]);
  }

  async function authenticate(req, res) {
    const token = req.cookies?.[COOKIE];
    if (!token) return null;
    let payload;
    try {
      ({ payload } = await jwtVerify(token, sessionKey, { issuer: 'qodo-chat' }));
    } catch {
      return null;
    }
    const cached = sessionCache.get(payload.sub);
    let row = cached && Date.now() - cached.at < 5000 ? cached.row : null;
    if (!row) {
      row = await db.row(`SELECT * FROM ${S}.accounts WHERE id = $1`, [payload.sub]);
      sessionCache.set(payload.sub, { at: Date.now(), row });
    }
    // Disabling an account, or resetting its password, ends sessions already out.
    if (!row || row.status !== 'active' || row.session_epoch !== payload.ep) return null;
    // Still in use: push the end out again (at most once an hour).
    if (res && !res.headersSent && typeof payload.iat === 'number' && Date.now() / 1000 - payload.iat > RENEW_AFTER_SECONDS) {
      await setSessionCookie(res, row).catch(() => {});
    }
    return account(row);
  }

  async function createAccount({ email, name, password, role = 'member', title = '', department = '' }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) fail('invalid_email');
    const cleanName = String(name || '').trim().slice(0, 120);
    if (!cleanName) fail('name_required');
    if (password !== undefined && password !== null && String(password).length < 8) fail('weak_password');
    const id = crypto.randomUUID();
    try {
      const row = await db.row(
        `INSERT INTO ${S}.accounts (id, org_id, email, name, password_hash, role, title, department, avatar_color)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [
          id,
          orgId,
          cleanEmail,
          cleanName,
          password ? await bcrypt.hash(String(password), 10) : null,
          role === 'admin' ? 'admin' : 'member',
          String(title || '').slice(0, 120),
          String(department || '').slice(0, 120),
          PALETTE[crypto.randomInt(PALETTE.length)],
        ]
      );
      invalidate();
      return row;
    } catch (error) {
      if (error.code === '23505') fail('email_taken', 409);
      throw error;
    }
  }

  return {
    mode: 'standalone',
    chatPath: '/',
    taskSystemName: 'chat',
    orgId,

    async init(database) {
      db = database;
      const count = await db.row(`SELECT count(*) AS n FROM ${S}.accounts WHERE org_id = $1`, [orgId]);
      if (count.n === 0 && env.CHAT_ADMIN_EMAIL && env.CHAT_ADMIN_PASSWORD) {
        await createAccount({
          email: env.CHAT_ADMIN_EMAIL,
          name: env.CHAT_ADMIN_NAME || 'Administrator',
          password: env.CHAT_ADMIN_PASSWORD,
          role: 'admin',
        });
        console.log(`[chat] created the first administrator (${env.CHAT_ADMIN_EMAIL})`);
      }
      const publicKey = env.CHAT_VAPID_PUBLIC_KEY || env.VAPID_PUBLIC_KEY;
      const privateKey = env.CHAT_VAPID_PRIVATE_KEY || env.VAPID_PRIVATE_KEY;
      if (publicKey && privateKey) {
        const module = await import('web-push');
        webpush = module.default ?? module;
        webpush.setVapidDetails(env.CHAT_VAPID_SUBJECT || env.VAPID_SUBJECT || 'mailto:admin@example.com', publicKey, privateKey);
      }
    },

    authenticate,

    async directory(requestedOrg) {
      if (requestedOrg !== orgId) return [];
      if (directoryCache && Date.now() - directoryCache.at < 15_000) return directoryCache.people;
      const rows = await db.rows(`SELECT * FROM ${S}.accounts WHERE org_id = $1 AND status = 'active' ORDER BY name`, [orgId]);
      const people = rows.map(account);
      directoryCache = { at: Date.now(), people };
      return people;
    },

    pushInfo: () => ({
      configured: Boolean(webpush),
      publicKey: env.CHAT_VAPID_PUBLIC_KEY || env.VAPID_PUBLIC_KEY || null,
      managedByHost: false,
    }),

    async savePushSubscription(user, subscription) {
      if (!subscription?.endpoint) fail('invalid_subscription');
      await db.query(
        `INSERT INTO ${S}.push_subscriptions (endpoint, org_id, user_id, keys) VALUES ($1, $2, $3, $4)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, keys = EXCLUDED.keys`,
        [String(subscription.endpoint), user.orgId, user.id, subscription.keys ?? null]
      );
    },

    async removePushSubscription(user, endpoint) {
      await db.query(`DELETE FROM ${S}.push_subscriptions WHERE endpoint = $1 AND user_id = $2`, [String(endpoint || ''), user.id]);
    },

    async push(target, { title, body, link, tag }) {
      if (!webpush) return;
      const rows = await db.rows(`SELECT * FROM ${S}.push_subscriptions WHERE org_id = $1 AND user_id = $2`, [target.orgId, target.id]);
      const payload = JSON.stringify({ title: { ar: title, en: title }, body: { ar: body, en: body }, link, tag });
      await Promise.all(
        rows.map(async (row) => {
          try {
            await webpush.sendNotification({ endpoint: row.endpoint, keys: row.keys }, payload, { TTL: 86_400 });
          } catch (error) {
            if (error?.statusCode === 404 || error?.statusCode === 410) {
              await db.query(`DELETE FROM ${S}.push_subscriptions WHERE endpoint = $1`, [row.endpoint]);
            }
          }
        })
      );
    },

    // Standalone there is no separate notification centre: the chat's own
    // unread counters and the phone push are the whole story.
    inbox: null,
    createTask: async () => null,

    /** Sign-in routes. Mounted before the router's authentication guard. */
    mountPublicRoutes(router) {
      router.get('/auth/config', (_req, res) => {
        res.json({ mode: 'standalone', orgName, sso: Boolean(ssoKey), ssoUrl: ssoKey && ssoHub ? `${ssoHub}/sso/chat` : null });
      });

      router.post('/auth/login', async (req, res) => {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const key = `${email}|${req.ip}`;
        if (!loginLimiter(key)) return res.status(429).json({ error: 'rate_limited' });
        const row = email ? await db.row(`SELECT * FROM ${S}.accounts WHERE org_id = $1 AND lower(email) = $2`, [orgId, email]) : null;
        // Same answer, and roughly the same time, for "no such account" and
        // "wrong password", so the form cannot be used to list who works here.
        dummyHash ??= await bcrypt.hash(crypto.randomBytes(12).toString('hex'), 10);
        const ok = await bcrypt.compare(String(req.body?.password || ''), row?.password_hash || dummyHash);
        if (!row || !ok || row.status !== 'active') return res.status(401).json({ error: 'invalid_credentials' });
        await issue(res, row);
        res.json({ ok: true });
      });

      router.post('/auth/sso', async (req, res) => {
        if (!ssoKey) return res.status(404).json({ error: 'not_found' });
        if (!ssoLimiter(req.ip)) return res.status(429).json({ error: 'rate_limited' });
        const result = await accountFromSso(req.body?.token);
        if (result.error) return res.status(result.status).json({ error: result.error });
        await issue(res, result.row);
        res.json({ ok: true });
      });

      // The workspace's /sso/chat page posts the token here as a top-level
      // form, so this site sets its own first-party cookie (a cross-site fetch
      // could not). Only the configured workspace origin may post; the server
      // lets this one path through its cross-origin guard for that origin.
      router.post('/auth/sso/form', express.urlencoded({ extended: false, limit: '8kb' }), async (req, res) => {
        if (!ssoKey || !ssoHub) return res.status(404).json({ error: 'not_found' });
        if (req.get('origin') !== ssoHub) return res.status(403).json({ error: 'cross_origin' });
        if (!ssoLimiter(req.ip)) return res.redirect(303, '/?sso=rate_limited');
        const result = await accountFromSso(req.body?.token);
        if (result.error) return res.redirect(303, `/?sso=${result.error}`);
        await issue(res, result.row);
        res.redirect(303, '/');
      });

      router.post('/auth/logout', (_req, res) => {
        res.clearCookie(COOKIE, { path: '/' });
        res.json({ ok: true });
      });
    },

    /** Account administration and password change, behind the guard. */
    mountPrivateRoutes(router, handle) {
      router.post('/auth/password', handle(async (req) => {
        const row = await db.row(`SELECT * FROM ${S}.accounts WHERE id = $1`, [req.chatUser.id]);
        if (!(await bcrypt.compare(String(req.body?.current || ''), row.password_hash || ''))) fail('invalid_credentials', 401);
        const next = String(req.body?.next || '');
        if (next.length < 8) fail('weak_password');
        await db.query(`UPDATE ${S}.accounts SET password_hash = $2, session_epoch = session_epoch + 1 WHERE id = $1`, [
          row.id,
          await bcrypt.hash(next, 10),
        ]);
        invalidate();
        return { ok: true, signedOut: true };
      }));

      const adminOnly = (req) => {
        if (!req.chatUser.isAdmin) fail('forbidden', 403);
      };

      router.get('/admin/accounts', handle(async (req) => {
        adminOnly(req);
        const rows = await db.rows(`SELECT * FROM ${S}.accounts WHERE org_id = $1 ORDER BY name`, [orgId]);
        return { accounts: rows.map(adminView) };
      }));

      router.post('/admin/accounts', handle(async (req, res) => {
        adminOnly(req);
        const row = await createAccount(req.body ?? {});
        res.status(201);
        return { account: adminView(row) };
      }));

      router.patch('/admin/accounts/:id', handle(async (req) => {
        adminOnly(req);
        const row = await db.row(`SELECT * FROM ${S}.accounts WHERE id = $1 AND org_id = $2`, [req.params.id, orgId]);
        if (!row) fail('not_found', 404);
        if (row.id === req.chatUser.id && (req.body?.role === 'member' || req.body?.status === 'disabled')) {
          fail('cannot_demote_self');
        }
        const changes = {};
        if (req.body?.name !== undefined) changes.name = String(req.body.name).trim().slice(0, 120) || row.name;
        if (req.body?.title !== undefined) changes.title = String(req.body.title).slice(0, 120);
        if (req.body?.department !== undefined) changes.department = String(req.body.department).slice(0, 120);
        if (req.body?.role !== undefined) changes.role = req.body.role === 'admin' ? 'admin' : 'member';
        if (req.body?.status !== undefined) changes.status = req.body.status === 'disabled' ? 'disabled' : 'active';
        if (req.body?.password) {
          if (String(req.body.password).length < 8) fail('weak_password');
          changes.password_hash = await bcrypt.hash(String(req.body.password), 10);
        }
        const keys = Object.keys(changes);
        if (keys.length === 0) return { account: adminView(row) };
        const revoke = changes.status === 'disabled' || changes.password_hash;
        const updated = await db.row(
          `UPDATE ${S}.accounts SET ${keys.map((key, index) => `${key} = $${index + 2}`).join(', ')}
             ${revoke ? ', session_epoch = session_epoch + 1' : ''}
           WHERE id = $1 RETURNING *`,
          [row.id, ...keys.map((key) => changes[key])]
        );
        invalidate();
        return { account: adminView(updated) };
      }));
    },
  };
}
