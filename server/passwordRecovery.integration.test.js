import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { test } from 'node:test';
import express from 'express';
import cookieParser from 'cookie-parser';

test('a user can request and redeem an emailed reset link without revealing account existence', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'qodo-recovery-'));
  const messages = [];
  const sockets = new Set();
  const smtp = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write('220 test-smtp ESMTP\r\n');
    let buffer = '', body = '', receiving = false;
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n');
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (receiving) {
          if (line === '.') {
            messages.push(body);
            body = '';
            receiving = false;
            socket.write('250 2.0.0 accepted\r\n');
          } else body += line + '\r\n';
        } else if (/^(EHLO|HELO)/.test(line)) socket.write('250-test-smtp\r\n250-AUTH PLAIN\r\n250 SIZE 10000000\r\n');
        else if (line.startsWith('AUTH')) socket.write('235 2.7.0 authenticated\r\n');
        else if (/^(MAIL FROM|RCPT TO|RSET)/.test(line)) socket.write('250 OK\r\n');
        else if (line === 'DATA') { receiving = true; socket.write('354 End data with .\r\n'); }
        else if (line === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => smtp.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });

  Object.assign(process.env, {
    DATA_DIR: dataDir,
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.address().port),
    SMTP_USER: 'sender@example.test',
    SMTP_PASS: 'fixture-only',
    PUBLIC_URL: 'https://qodo.example.test',
  });
  delete process.env.DATABASE_URL;
  const { getStore } = await import('./store.js');
  const { attachUser, hashPassword } = await import('./auth.js');
  const { default: authRoutes } = await import('./routes/auth.js');
  const store = await getStore();
  await store.insert('users', {
    id: 'employee', name: 'Employee', email: 'employee@example.test', role: 'member', status: 'active',
    passwordHash: await hashPassword('old-password'),
  });
  const app = express();
  app.use(express.json(), cookieParser(), attachUser);
  app.use('/api/auth', authRoutes);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = async (route, body) => {
    const response = await fetch(`${origin}/api/auth/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  const unknown = await post('password/request', { email: 'unknown@example.test' });
  const known = await post('password/request', { email: 'employee@example.test' });
  assert.deepEqual(unknown, known);
  assert.equal(known.status, 202);
  for (let i = 0; i < 100 && messages.length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(messages.length, 1);
  const message = Buffer.from(messages[0].split('\r\n\r\n').at(-1).replace(/\s/g, ''), 'base64').toString('utf8');
  const token = /token=(employee\.[A-Za-z0-9_-]{43})/.exec(message)?.[1];
  assert.ok(token, 'email includes a reset token');
  assert.match(message, /https:\/\/qodo\.example\.test\/reset-password/);
  assert.equal((await post('password/reset', { token, password: 'new-password' })).status, 200);
  assert.equal((await post('password/reset', { token, password: 'another-password' })).status, 400);
  assert.equal((await post('login', { email: 'employee@example.test', password: 'new-password' })).status, 200);
});
