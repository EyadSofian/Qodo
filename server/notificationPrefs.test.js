/**
 * Each person chooses, per kind of notification, everything / the bell only /
 * nothing — and deliverNotification follows it for every module.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-notify-prefs-'));
delete process.env.DATABASE_URL;

const { create, find } = await import('./store.js');
const { kindOf, getNotificationPrefs, setNotificationPrefs, notificationSettings, assistantAllows } = await import('./notificationPrefs.js');
const { deliverNotification } = await import('./notify.js');

const sara = await create('users', { id: 'u-sara', name: 'Sara', email: 'sara@test.local', status: 'active', role: 'member', organizationId: 'org' });

test('types fall into kinds; account and system notices belong to none and are always delivered', () => {
  assert.equal(kindOf('task.assigned'), 'tasks');
  assert.equal(kindOf('project.task.overdue'), 'tasks');
  assert.equal(kindOf('calendar.reminder'), 'meetings');
  assert.equal(kindOf('recruitment.approved'), 'hr');
  assert.equal(kindOf('insights.leads_summary'), 'reports');
  assert.equal(kindOf('chat.mention'), 'messages');
  assert.equal(kindOf('account.approved'), null);
  assert.equal(kindOf('system.push_test'), null);
});

test('everything is on until the person changes it; unknown values are ignored', async () => {
  const fresh = await getNotificationPrefs('nobody');
  assert.ok(Object.values(fresh.levels).every((level) => level === 'all'));
  assert.ok(Object.values(fresh.assistant).every(Boolean));
  const next = await setNotificationPrefs(sara, { levels: { reports: 'off', tasks: 'bell', bogus: 'off', meetings: 'loud' }, assistant: { groupAlerts: false } });
  assert.equal(next.levels.reports, 'off');
  assert.equal(next.levels.tasks, 'bell');
  assert.equal(next.levels.meetings, 'all');
  assert.equal('bogus' in next.levels, false);
  assert.equal(await assistantAllows(sara.id, 'groupAlerts'), false);
  assert.equal(await assistantAllows(sara.id, 'morning'), true);
  // A second change keeps the first.
  const again = await setNotificationPrefs(sara, { levels: { reports: 'all' } });
  assert.equal(again.levels.tasks, 'bell');
  const form = await notificationSettings(sara);
  assert.deepEqual(form.kinds.find((kind) => kind.id === 'tasks'), { id: 'tasks', ar: 'المهام والمشاريع', en: 'Tasks and projects', level: 'bell' });
});

test('deliverNotification: off drops it, bell keeps it quiet, the test button always gets through', async () => {
  await setNotificationPrefs(sara, { levels: { reports: 'off', tasks: 'bell', meetings: 'all' } });
  assert.equal(await deliverNotification({ userId: sara.id, type: 'insights.leads_summary', title: 'Leads' }), null);
  const quiet = await deliverNotification({ userId: sara.id, type: 'task.assigned', title: 'A task' });
  assert.equal(quiet.quiet, true);
  const loud = await deliverNotification({ userId: sara.id, type: 'calendar.reminder', title: 'Meeting' });
  assert.equal(loud.quiet, undefined);
  const always = await deliverNotification({ userId: sara.id, type: 'insights.leads_summary', title: 'Test', pushAlways: true });
  assert.ok(always);
  const stored = await find('notifications', (row) => row.userId === sara.id);
  assert.deepEqual(stored.map((row) => row.title).sort(), ['A task', 'Meeting', 'Test']);
});
