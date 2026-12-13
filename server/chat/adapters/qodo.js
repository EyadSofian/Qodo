/**
 * Qodo Chat inside the Qodo workspace.
 *
 * The one file in `server/chat/` that knows the workspace exists. It answers
 * the chat's questions — who is this, who works here, how do I reach them,
 * how do I raise a task — with the workspace's own answers:
 *
 *   • identity: the workspace session (`req.user`, set by `attachUser`)
 *   • people: active workspace accounts in the same organisation
 *   • alerts: workspace web push, and the notification bell for mentions
 *   • tasks: Task Management, through its own HTTP API as the acting user,
 *     so its assignment rules apply to a task raised from chat exactly as they
 *     do to one raised from the board
 */

import { deliverNotification } from '../../notify.js';
import { find, findOne } from '../../store.js';
import { can, hrWorkspaceOnly, isActiveUser, PERMISSIONS } from '../../../shared/permissions.js';
import { organizationOf } from '../../../shared/organization.js';
import { getDepartment, getStage, isSettledStage } from '../../../shared/departments.js';
import { notifyUser, pushConfigured, publicKey } from '../../push.js';
import { create } from '../../store.js';
import { internalHeaders, selfOrigin } from '../../internalCaller.js';

const DIRECTORY_TTL_MS = 15_000;

function departmentName(id) {
  const department = getDepartment(id);
  return department?.id === id ? department.ar ?? department.nameAr ?? department.name ?? id : id;
}

export function chatUser(user) {
  return {
    id: user.id,
    orgId: organizationOf(user),
    name: user.name,
    email: user.email ?? null,
    title: user.title ?? '',
    // The workspace stores a department id; people want to read its name.
    department: user.department ? departmentName(user.department) : '',
    departmentId: user.department ?? null,
    avatarColor: user.avatarColor ?? null,
    avatarUrl: user.picture ?? user.avatarUrl ?? null,
    isAdmin: user.role === 'admin',
    canCreateTasks: can(user, PERMISSIONS.TASKS_CREATE),
  };
}

/** Task Management's error codes, in the chat's words. */
const TASK_ERRORS = {
  forbidden: 'task_forbidden',
  forbidden_team: 'task_other_department',
  assignee_team_mismatch: 'task_assignee_not_allowed',
  unknown_assignee: 'unknown_person',
  title_required: 'task_title_required',
  invalid_due_date: 'invalid_due_date',
};

/**
 * A task in Task Management, raised by `actor` (a workspace user) for
 * `assignee` ({ id, department }), through its own HTTP API as the actor — so
 * every rule the board enforces applies. Used by the chat inside Qodo and, over
 * the app bridge, by the «مساعد» app (op task.create).
 */
export async function createWorkspaceTask(actor, assignee, { title, details, dueDate, priority }) {
  const response = await fetch(`${selfOrigin()}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders(actor) },
    body: JSON.stringify({
      title,
      description: details || '',
      dueDate: dueDate || null,
      priority,
      assigneeIds: [assignee.id],
      // A task belongs to the assignee's department; Task Management then
      // decides whether this actor may staff it.
      department: assignee.department || undefined,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const upstream = typeof payload?.error === 'string' ? payload.error : 'task_failed';
    throw Object.assign(new Error(upstream), {
      code: TASK_ERRORS[upstream] ?? 'task_failed',
      status: response.status >= 500 ? 502 : response.status,
      details: { upstream },
    });
  }
  const task = payload.task;
  return {
    externalId: task.id,
    externalRef: task.reference ?? null,
    externalUrl: `/tasks?task=${task.id}`,
    // Task Management already rang the assignee (bell + phone).
    notifiesAssignee: true,
  };
}

export function createQodoAdapter() {
  const cache = new Map();

  async function directory(orgId) {
    const cached = cache.get(orgId);
    if (cached && Date.now() - cached.at < DIRECTORY_TTL_MS) return cached.people;
    const users = await find(
      'users',
      (user) => organizationOf(user) === orgId && isActiveUser(user) && !hrWorkspaceOnly(user)
    );
    const people = users.map(chatUser).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    cache.set(orgId, { at: Date.now(), people });
    return people;
  }

  return {
    mode: 'qodo',
    chatPath: '/chat',
    taskSystemName: 'qodo-tasks',

    async authenticate(req) {
      const user = req.user;
      if (!user || !isActiveUser(user) || hrWorkspaceOnly(user)) return null;
      return chatUser(user);
    },

    directory,

    pushInfo: () => ({ configured: pushConfigured(), publicKey: publicKey(), managedByHost: true }),

    async push(target, { title, body, link, tag }) {
      await notifyUser(target.id, { title, body, link, tag });
    },

    /**
     * A row in the workspace bell, written directly rather than through
     * `notify()`, because `notify()` also pushes the phone and the chat has
     * already decided about the phone.
     */
    async inbox(target, { type, actorId, title, body, link }) {
      await deliverNotification({ userId: target.id, actorId, type, title, body, link, push: false });
    },

    async createTask(actor, { title, details, dueDate, priority, assignee }) {
      const qodoActor = await findOne('users', (user) => user.id === actor.id);
      if (!qodoActor) throw Object.assign(new Error('task_forbidden'), { code: 'task_forbidden', status: 403 });
      return createWorkspaceTask(qodoActor, { id: assignee.id, department: assignee.departmentId }, { title, details, dueDate, priority });
    },

    /** Live stage of tasks raised from chat, for the chat's task list. */
    async describeTasks(actor, ids) {
      const wanted = new Set(ids);
      const rows = await find('tasks', (task) => wanted.has(task.id) && organizationOf(task) === actor.orgId);
      return new Map(
        rows.map((task) => {
          const stage = getStage(task.department, task.stage);
          const status = task.archivedAt ? 'cancelled' : isSettledStage(task.department, task.stage) ? 'done' : 'open';
          return [task.id, { status, label: stage ? { ar: stage.ar ?? stage.name ?? stage.id, en: stage.en ?? stage.name ?? stage.id } : null }];
        })
      );
    },
  };
}
