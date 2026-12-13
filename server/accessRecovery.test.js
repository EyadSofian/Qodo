import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import { serveWebApp } from './webApp.js';

async function withServer(app, run) {
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('HTML routes revalidate by navigation and missing assets never return the app HTML', async (t) => {
  const dist = await mkdtemp(path.join(tmpdir(), 'qodo-access-web-'));
  t.after(() => rm(dist, { recursive: true, force: true }));
  await mkdir(path.join(dist, 'assets'));
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>Qodo</title>');
  await writeFile(path.join(dist, 'assets', 'app-current.js'), '');
  const app = express();
  serveWebApp(app, dist, 'unavailable');

  await withServer(app, async (origin) => {
    for (const route of ['/', '/index.html', '/sso/chat?_qodo_retry=1']) {
      const response = await fetch(origin + route);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.match(await response.text(), /<title>Qodo<\/title>/);
    }
    const missing = await fetch(origin + '/assets/app-old.js');
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
    assert.match(missing.headers.get('content-type'), /^text\/plain/);
    assert.match((await fetch(origin + '/assets/app-current.js')).headers.get('cache-control'), /immutable/);
  });
});

test('a password recovery link can only be redeemed once, and ends earlier workspace sessions', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'qodo-access-store-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  process.env.DATA_DIR = dataDir;
  delete process.env.DATABASE_URL;
  const { getStore } = await import('./store.js');
  const { attachUser, hashPassword } = await import('./auth.js');
  const { default: authRoutes } = await import('./routes/auth.js');
  const email = 'employee@example.test';
  const previousPassword = 'previous-password';
  const nextPassword = 'some-new-password';
  const secret = randomBytes(32).toString('base64url');
  const passwordHash = await hashPassword(previousPassword);
  const digest = createHash('sha256').update(JSON.stringify([secret, email, passwordHash])).digest('hex');
  const store = await getStore();
  await store.insert('users', {
    id: 'employee',
    name: 'Employee',
    email,
    role: 'member',
    status: 'active',
    passwordHash,
    passwordRecovery: { digest, expiresAt: Date.now() + 60_000 },
  });

  const app = express();
  app.use(express.json(), cookieParser(), attachUser);
  app.use('/api/auth', authRoutes);
  await withServer(app, async (origin) => {
    const post = (route, body) => fetch(origin + '/api/auth/' + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const before = await post('login', { email, password: previousPassword });
    assert.equal(before.status, 200);
    const cookie = before.headers.get('set-cookie').split(';')[0];
    const { user } = await before.json();
    assert.equal('passwordRecovery' in user, false);

    const reset = () => post('password/reset', { token: 'employee.' + secret, password: nextPassword });
    const attempts = await Promise.all([reset(), reset()]);
    assert.deepEqual(attempts.map((response) => response.status).sort(), [200, 400]);
    const me = await fetch(origin + '/api/auth/me', { headers: { cookie } });
    assert.deepEqual(await me.json(), { user: null });
    assert.equal((await post('login', { email, password: previousPassword })).status, 401);

    const after = await post('login', { email, password: nextPassword });
    assert.equal(after.status, 200);
    assert.equal('passwordResetVersion' in (await after.json()).user, false);
  });
});
