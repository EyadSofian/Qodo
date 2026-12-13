/**
 * POST /api/app-bridge — the Qodo Chat app's tabs (Holidays, Attendance,
 * Absences, Tasks, reminder settings) reading and acting for the person
 * signed in there.
 *
 * Signed exactly like the agent bridge (server/chat/bridge.js): a one-minute
 * token keyed with the shared SSO secret, naming the person by e-mail and
 * bound to the exact body. Its own audience, so a token minted for one bridge
 * is never accepted by the other. The body names the operation (`op`); every
 * operation is about the person themself and runs as their workspace account.
 *
 *   op                 body                               answer
 *   leave              —                                  balances, types, requests
 *   leave.request      typeId, from, to, part, hourFrom,  the new Odoo request
 *                      hourTo, note
 *   attendance         month (YYYY-MM)                    the month's days + summary
 *   tasks              —                                  open + recently done
 *   task.action        id, action (start|submit), note    the task after the move
 *   task.create        title, details, dueDate, priority,  the new task (Task Management, as the
 *                      assigneeEmail                       person — its assignment rules apply)
 *   reminders          —                                  { times, weekend }
 *   reminders.set      times[], weekend                   { times, weekend }
 *   notifications      —                                  kinds + assistant switches
 *   notifications.set  levels{}, assistant{}              the same, after the change
 *
 * No operation calls a language model.
 */

import express, { Router } from 'express';
import { findOne } from '../store.js';
import { hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { APP_BRIDGE_AUDIENCE, keepRawBody, verifyBridgeRequest } from '../chat/bridge.js';
import { myAttendance, myLeave, requestLeave } from '../hr/selfService.js';
import { myTasks, taskAction } from '../selfTasks.js';
import { createWorkspaceTask } from '../chat/adapters/qodo.js';
import { getReminderPrefs, setReminderPrefs } from '../agent/taskReminders.js';
import { notificationSettings, setNotificationPrefs } from '../notificationPrefs.js';

const OPERATIONS = {
  leave: (user) => myLeave(user),
  'leave.request': (user, body) => requestLeave(user, body),
  attendance: (user, body) => myAttendance(user, { month: body.month }),
  tasks: (user) => myTasks(user),
  'task.action': async (user, body) => {
    const out = await taskAction(user, body);
    if (out.status !== 200) throw Object.assign(new Error(out.body.error), { status: out.status, code: out.body.error });
    return out.body;
  },
  // A task raised in the «مساعد» app (from a message, or by the person) lands
  // in Task Management like one raised on the board.
  'task.create': async (user, body) => {
    const email = String(body.assigneeEmail || '').toLowerCase();
    const assignee = email ? await findOne('users', (candidate) => String(candidate.email || '').toLowerCase() === email) : null;
    if (!assignee || !isActiveUser(assignee)) throw Object.assign(new Error('assignee_not_linked'), { status: 404, code: 'assignee_not_linked' });
    return createWorkspaceTask(user, assignee, {
      title: String(body.title || '').slice(0, 300),
      details: String(body.details || '').slice(0, 5000),
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(body.dueDate || '')) ? body.dueDate : null,
      priority: ['low', 'normal', 'high', 'urgent'].includes(body.priority) ? body.priority : 'normal',
    });
  },
  reminders: (user) => getReminderPrefs(user.id),
  'reminders.set': (user, body) => setReminderPrefs(user, body),
  notifications: (user) => notificationSettings(user),
  'notifications.set': async (user, body) => {
    await setNotificationPrefs(user, { levels: body.levels, assistant: body.assistant });
    return notificationSettings(user);
  },
};

export const APP_OPERATIONS = Object.keys(OPERATIONS);

export function createAppBridgeRouter({ secret = () => process.env.SSO_SECRET, log = console } = {}) {
  const router = Router();
  router.post('/', express.json({ limit: '32kb', verify: keepRawBody }), async (req, res) => {
    const email = await verifyBridgeRequest(secret(), { audience: APP_BRIDGE_AUDIENCE, authorization: req.get('authorization'), rawBody: req.rawBody });
    if (!email) return res.status(401).json({ error: 'unauthorized' });
    const user = await findOne('users', (candidate) => String(candidate.email || '').toLowerCase() === email);
    if (!user || !isActiveUser(user)) return res.status(404).json({ error: 'unknown_user' });
    if (hrWorkspaceOnly(user)) return res.status(403).json({ error: 'forbidden' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const operation = OPERATIONS[body.op];
    if (!operation) return res.status(400).json({ error: 'unknown_operation' });
    try {
      res.json(await operation(user, body));
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
      if (status >= 500) log.warn(`[app-bridge] ${body.op} failed —`, error?.message);
      res.status(status).json({ error: error?.code || 'app_bridge_failed', ...(error?.details ? { details: error.details } : {}) });
    }
  });
  return router;
}
