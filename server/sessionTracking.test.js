/**
 * «مساعد» signs people out on the iPhone (2026-12-14): every sign-in, every
 * refused session (and why), every sign-out and every "the app dropped me"
 * report is written down; a session check that fails is a 503, not a 401;
 * and «Sign in with Engosoft» from the Home Screen app is paired with the
 * app instead of landing in the sheet iOS opens.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import { SignJWT } from 'jose';
import { createSessionEvents, deviceOf } from './chat/sessionEvents.js';
import { createStandaloneAdapter } from './chat/adapters/standalone.js';
import { createAppLink } from './chat/appLink.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
const req = (ua, display) => ({ headers: { 'user-agent': ua, ...(display ? { 'x-qc-display': display } : {}) } });
const quiet = { info() {}, warn() {}, log() {} };

test('the device is told apart: iPhone Home Screen app, iPhone Safari, Android, desktop', () => {
  assert.equal(deviceOf(req(IPHONE, 'standalone')), 'iphone-app');
  assert.equal(deviceOf(req(IPHONE, 'browser')), 'iphone-browser');
  assert.equal(deviceOf(req(IPHONE)), 'iphone');
  assert.equal(deviceOf(req(ANDROID, 'twa')), 'android-app');
  assert.equal(deviceOf(req(ANDROID, 'browser')), 'android-browser');
  assert.equal(deviceOf(req('Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)')), 'desktop');
});

test('a burst of refusals for one account is written once, a sign-in every time', async () => {
  const written = [];
  let clock = 0;
  const events = createSessionEvents({ db: { query: async (_sql, params) => written.push(params) }, log: quiet, now: () => clock });
  for (let i = 0; i < 5; i += 1) await events.record('refused', { accountId: 'a1', reason: 'no_cookie', req: req(IPHONE, 'standalone') });
  await events.record('sign_in', { accountId: 'a1', reason: 'password', req: req(IPHONE, 'standalone') });
  await events.record('sign_in', { accountId: 'a1', reason: 'password', req: req(IPHONE, 'standalone') });
  assert.equal(written.filter((row) => row[1] === 'refused').length, 1);
  assert.equal(written.filter((row) => row[1] === 'sign_in').length, 2);
  clock += 11 * 60_000;
  await events.record('refused', { accountId: 'a1', reason: 'no_cookie', req: req(IPHONE, 'standalone') });
  assert.equal(written.filter((row) => row[1] === 'refused').length, 2, 'again after ten minutes');
  assert.deepEqual(written[0].slice(0, 4), ['a1', 'refused', 'no_cookie', 'iphone-app']);
});

test('tracking never breaks a sign-in when the table cannot be written', async () => {
  const events = createSessionEvents({ db: { query: async () => { throw new Error('down'); } }, log: quiet });
  assert.equal(await events.record('sign_in', { accountId: 'a1', reason: 'password' }), false);
});

/* ── the standalone adapter, on a stand-in database ───────────────── */

function fakeDatabase() {
  const accounts = new Map([['acc-1', { id: 'acc-1', org_id: 'default', email: 'sara@engosoft.test', name: 'Sara', role: 'member', status: 'active', session_epoch: 0, password_hash: null }]]);
  const events = [];
  const db = {
    accounts,
    events,
    async query(sql, params = []) {
      if (sql.includes('session_events')) {
        if (sql.startsWith('INSERT')) events.push({ accountId: params[0], kind: params[1], reason: params[2], device: params[3], detail: params[4] });
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    },
    async row(sql, params = []) {
      if (sql.includes('count(*)')) return { n: accounts.size };
      if (sql.includes('lower(email)')) return [...accounts.values()].find((row) => row.email === params[1]) ?? null;
      if (sql.includes('WHERE id = $1')) return accounts.get(params[0]) ?? null;
      return null;
    },
    async rows() {
      return [];
    },
  };
  return db;
}

const ENV = { CHAT_SESSION_SECRET: 'session-secret-0123456789abcdef', CHAT_SSO_SECRET: 'sso-secret-0123456789abcdef', CHAT_SSO_HUB_ORIGIN: 'https://qodo.example' };

async function standaloneServer() {
  const db = fakeDatabase();
  const adapter = createStandaloneAdapter(ENV);
  await adapter.init(db);
  const app = express();
  app.use(cookieParser());
  const router = express.Router();
  router.use(express.json());
  adapter.mountPublicRoutes(router);
  router.get('/me', async (request, response) => {
    const user = await adapter.authenticate(request, response);
    response.status(user ? 200 : 401).json(user ?? { error: 'unauthenticated' });
  });
  app.use('/api/chat', router);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/chat`;
  return { db, adapter, base, close: () => server.close() };
}

const ssoToken = (email) =>
  new SignJWT({ email, name: 'Sara' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('engosoft-workspace')
    .setAudience('chat')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(ENV.CHAT_SSO_SECRET));

test('a refused session says why: no cookie, a broken one, a reset password', async () => {
  const { db, base, close } = await standaloneServer();
  try {
    const headers = { 'user-agent': IPHONE, 'x-qc-display': 'standalone' };
    assert.equal((await fetch(`${base}/me`, { headers })).status, 401);
    assert.equal((await fetch(`${base}/me`, { headers: { ...headers, cookie: 'qodo_chat_session=nonsense' } })).status, 401);
    const stale = await new SignJWT({ org: 'default', ep: 0 }).setProtectedHeader({ alg: 'HS256' }).setSubject('acc-1').setIssuer('qodo-chat').setIssuedAt().setExpirationTime('1d').sign(new TextEncoder().encode(ENV.CHAT_SESSION_SECRET));
    db.accounts.get('acc-1').session_epoch = 1;
    assert.equal((await fetch(`${base}/me`, { headers: { ...headers, cookie: `qodo_chat_session=${stale}` } })).status, 401);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(db.events.map((event) => [event.kind, event.reason, event.device]), [
      ['refused', 'no_cookie', 'iphone-app'],
      ['refused', 'bad_token', 'iphone-app'],
      ['refused', 'password_changed', 'iphone-app'],
    ]);
    assert.equal(db.events[2].accountId, 'acc-1');
  } finally {
    close();
  }
});

test('«Sign in with Engosoft» from the Home Screen app: the sheet signs in, the app claims its own session', async () => {
  const { db, base, close } = await standaloneServer();
  try {
    const start = await (await fetch(`${base}/auth/sso/start`, { method: 'POST' })).json();
    assert.match(start.url, /^https:\/\/qodo\.example\/sso\/chat\?state=/);
    // Not signed in yet: the app keeps waiting.
    const waiting = await fetch(`${base}/auth/sso/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: start.state, claim: start.claim }) });
    assert.deepEqual(await waiting.json(), { ready: false });

    // The sheet: the workspace posts the token with the state; no session is set there.
    const form = new URLSearchParams({ token: await ssoToken('sara@engosoft.test'), state: start.state });
    const sheet = await fetch(`${base}/auth/sso/form`, { method: 'POST', headers: { origin: 'https://qodo.example', 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, redirect: 'manual' });
    assert.equal(sheet.status, 303);
    assert.equal(sheet.headers.get('location'), '/?sso=paired');
    assert.equal(sheet.headers.get('set-cookie'), null, 'the sheet gets no session');

    // A wrong claim gets nothing.
    const thief = await fetch(`${base}/auth/sso/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: start.state, claim: 'guess' }) });
    assert.equal(thief.status, 404);

    // The app claims, once.
    const claimed = await fetch(`${base}/auth/sso/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: start.state, claim: start.claim }) });
    assert.deepEqual(await claimed.json(), { ready: true });
    const cookie = claimed.headers.get('set-cookie');
    assert.match(cookie, /qodo_chat_session=/);
    const me = await fetch(`${base}/me`, { headers: { cookie: cookie.split(';')[0] } });
    assert.equal((await me.json()).email, 'sara@engosoft.test');
    const again = await fetch(`${base}/auth/sso/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: start.state, claim: start.claim }) });
    assert.equal(again.status, 404, 'one use');
    assert.deepEqual(db.events.filter((event) => event.kind === 'sign_in').map((event) => event.reason), ['sso_sheet', 'sso_app']);
  } finally {
    close();
  }
});

test('a phone that lost its session reports it, with the account it last used', async () => {
  const { db, base, close } = await standaloneServer();
  try {
    const response = await fetch(`${base}/auth/dropped`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'user-agent': IPHONE, 'x-qc-display': 'standalone' },
      body: JSON.stringify({ account: 'acc-1', path: '/unread', sinceMs: 3 * 60_000, reason: 'opened_signed_out' }),
    });
    assert.equal(response.status, 200);
    const [event] = db.events;
    assert.equal(event.kind, 'dropped');
    assert.equal(event.accountId, 'acc-1');
    assert.equal(event.reason, 'opened_signed_out');
    assert.equal(event.device, 'iphone-app');
    assert.match(event.detail, /last_ok=3m_ago/);
    assert.match(event.detail, /cookie=missing/);
    // An account that does not exist is not written as one.
    await fetch(`${base}/auth/dropped`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account: 'nobody' }) });
    assert.equal(db.events[1].accountId, null);
  } finally {
    close();
  }
});

test('an app tab whose session could not be checked answers 503, not "signed out"', async () => {
  const chat = { adapter: { authenticate: async () => { throw new Error('connection terminated'); } } };
  const link = createAppLink({ chat, config: { hub: 'https://qodo.example', secret: 'x'.repeat(32), enabled: true }, fetchImpl: async () => Response.json({}), log: quiet });
  const app = express();
  app.use('/api/chat/app', link.router);
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/chat/app/attendance`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 503);
  } finally {
    server.close();
  }
});
