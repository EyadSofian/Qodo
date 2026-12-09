/**
 * The workspace's side of Mosaed in the background: reading one group
 * message for work, leave today, and who wants which message.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-group-watch-'));
delete process.env.DATABASE_URL;

const { create } = await import('./store.js');
const { cleanFinding, detectTask, leaveToday, parseJson, chatWatchHost, allowedEmails } = await import('./agent/groupWatch.js');
const { setNotificationPrefs } = await import('./notificationPrefs.js');

const omar = await create('users', { id: 'u-omar', name: 'Omar', email: 'omar@test.local', status: 'active', role: 'member', organizationId: 'org' });
const hana = await create('users', { id: 'u-hana', name: 'Hana', email: 'hana@test.local', status: 'active', role: 'member', organizationId: 'org' });

test('the model’s answer is trusted only as far as the room: known ids, a real date, a title', () => {
  assert.deepEqual(parseJson('sure: {"task": true, "title": "x"} done'), { task: true, title: 'x' });
  assert.equal(parseJson('no json'), null);
  assert.equal(cleanFinding({ task: false, title: 'x' }, ['a']), null);
  assert.equal(cleanFinding({ task: true, title: '  ' }, ['a']), null);
  assert.deepEqual(cleanFinding({ task: true, title: 'التقرير', assigneeIds: ['a', 'ghost', 'a'], dueDate: 'Thursday', priority: 'asap', why: 'ميعاد' }, ['a']), {
    task: true, title: 'التقرير', assigneeIds: ['a'], dueDate: null, priority: 'normal', why: 'ميعاد',
  });
});

test('detectTask sends the message, the room and its members, and reads the JSON back', async () => {
  let seen = null;
  const model = { invoke: async (messages) => { seen = JSON.parse(messages[1].content); return { content: '{"task":true,"title":"تقرير المبيعات","assigneeIds":["m1"],"dueDate":"2026-12-10","priority":"high","why":"فيها ميعاد"}' }; } };
  const found = await detectTask({ today: '2026-12-09', room: 'Sales', sender: { name: 'Sara' }, text: 'يا عمر التقرير قبل بكرة', recent: [], members: [{ id: 'm1', name: 'Omar' }] }, { model });
  assert.equal(seen.message, 'يا عمر التقرير قبل بكرة');
  assert.deepEqual(seen.members, [{ id: 'm1', name: 'Omar' }]);
  assert.deepEqual(found, { task: true, title: 'تقرير المبيعات', assigneeIds: ['m1'], dueDate: '2026-12-10', priority: 'high', why: 'فيها ميعاد' });
});

test('leave today: approved leave only — not a remote day — with its last day and half days said', async () => {
  const leave = (onLeaveToday) => ({ myLeave: async () => ({ today: '2026-12-09', onLeaveToday }) });
  assert.deepEqual(await leaveToday(hana, { deps: leave({ to: '2026-12-12', away: false }) }), { until: '2026-12-12', half: false });
  assert.deepEqual(await leaveToday(hana, { deps: leave({ to: '2026-12-09', away: false, half: true }) }), { until: null, half: true });
  assert.equal(await leaveToday(hana, { deps: leave({ to: '2026-12-12', away: true }) }), null);
  assert.equal(await leaveToday(hana, { deps: leave(null) }), null);
});

test('the notice and the alerts follow each person’s switches', async () => {
  const host = chatWatchHost({ deps: { myLeave: async () => ({ today: '2026-12-09', onLeaveToday: { to: '2026-12-10', away: false } }) } });
  assert.deepEqual(await host.awayOf(omar, { id: hana.id }), { until: '2026-12-10', half: false });
  await setNotificationPrefs(omar, { assistant: { awayNotice: false, groupAlerts: false } });
  assert.equal(await host.awayOf(omar, { id: hana.id }), null, 'Omar turned the notice off');
  assert.deepEqual([...(await host.allowed(hana, [{ id: omar.id }, { id: hana.id }], 'groupAlerts'))], [hana.id]);
  assert.deepEqual(await allowedEmails(['OMAR@test.local', 'hana@test.local', 'stranger@test.local'], 'groupAlerts'), ['hana@test.local', 'stranger@test.local']);
});

test('the standalone app reaches the same answers over the signed bridge, by e-mail; an unsigned call is refused', async () => {
  const express = (await import('express')).default;
  const { createAgentBridgeRouter } = await import('./routes/agentBridge.js');
  const { createAgentLink } = await import('./chat/agentLink.js');
  process.env.SSO_SECRET = 'a-shared-secret-of-enough-length';
  process.env.AGENT_API_KEY = 'test-key';
  const app = express();
  app.use('/api/agent-bridge', createAgentBridgeRouter({
    turn: async () => ({}), reset: async () => {}, transcribe: null,
    watch: {
      detectTask: async (input) => ({ task: true, title: `من ${input.sender.name}`, assigneeIds: [], dueDate: null, priority: 'normal', why: '' }),
      awayByEmail: async (asker, peer) => (asker === 'hana@test.local' && peer === 'omar@test.local' ? { until: null, half: true } : null),
    },
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const hub = `http://127.0.0.1:${server.address().port}`;
    const link = createAgentLink({ chat: {}, config: { hub, secret: process.env.SSO_SECRET, enabled: true } });
    const found = await link.watchHost.detectTask({ email: 'omar@test.local' }, { sender: { name: 'Omar' }, text: 'x' });
    assert.equal(found.title, 'من Omar');
    assert.deepEqual(await link.watchHost.awayOf({ email: 'hana@test.local' }, { email: 'omar@test.local' }), { until: null, half: true });
    const allowed = await link.watchHost.allowed({ email: 'hana@test.local' }, [{ id: 'c-omar', email: 'omar@test.local' }, { id: 'c-hana', email: 'hana@test.local' }], 'groupAlerts');
    assert.deepEqual([...allowed], ['c-hana'], 'Omar turned group alerts off in the workspace');
    const unsigned = await fetch(`${hub}/api/agent-bridge/away`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"peerEmail":"omar@test.local"}' });
    assert.equal(unsigned.status, 401);
  } finally {
    server.close();
    delete process.env.AGENT_API_KEY;
  }
});
