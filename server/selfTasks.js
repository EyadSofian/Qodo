/**
 * The Tasks tab of the Qodo Chat app: the person's own work from Task
 * Management, and the two moves an assignee makes on it — start, and hand in.
 *
 * Reads go straight to the store (only tasks assigned to this person); the
 * moves go through Task Management's own endpoints over loopback, as the
 * person, so every rule the board enforces (who may start or hand in, the
 * evidence a hand-in needs, the review that follows) applies unchanged.
 *
 * No language model is involved: the tab costs no AI tokens.
 */

import { find, findOne } from './store.js';
import { internalHeaders, selfOrigin } from './internalCaller.js';
import { organizationOf } from '../shared/organization.js';
import { DEFAULT_DEPARTMENT, isSettledStage, stageLabel, stageType } from '../shared/departments.js';
import { canStart, canSubmit, isAssignee, taskState } from '../shared/workflow.js';
import { localDay } from '../shared/recruitment/sla.js';

const DONE_WINDOW_DAYS = 14;

const shiftDay = (day, count) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};

function shape(task, user, names, today) {
  const department = task.department ?? DEFAULT_DEPARTMENT;
  const settled = isSettledStage(department, task.stage);
  return {
    id: task.id,
    number: task.number ?? null,
    title: task.title,
    description: String(task.description || '').slice(0, 600),
    dueDate: task.dueDate ?? null,
    priority: task.priority ?? 'normal',
    state: taskState(task),
    progress: stageType(department, task.stage),
    stage: stageLabel(department, task.stage, 'ar'),
    overdue: Boolean(!settled && task.dueDate && task.dueDate < today),
    dueToday: !settled && task.dueDate === today,
    createdBy: names.get(task.createdBy) ?? null,
    canStart: canStart(user, task),
    canSubmit: canSubmit(user, task),
    returned: (task.reworkCount ?? 0) > 0 && !settled,
    completedAt: task.completedAt ?? null,
  };
}

/** Open work (most pressing first) and what was finished in the last two weeks. */
export async function myTasks(user) {
  const today = localDay();
  const since = shiftDay(today, -DONE_WINDOW_DAYS);
  const mine = await find(
    'tasks',
    (task) => organizationOf(task) === organizationOf(user) && isAssignee(user, task) && !task.deletedAt && !task.archivedAt
  );
  const settled = (task) => isSettledStage(task.department ?? DEFAULT_DEPARTMENT, task.stage);
  const creators = new Set(mine.map((task) => task.createdBy).filter(Boolean));
  const people = creators.size ? await find('users', (person) => creators.has(person.id)) : [];
  const names = new Map(people.map((person) => [person.id, person.name]));
  const rank = (task) => (!task.dueDate ? 3 : task.dueDate < today ? 0 : task.dueDate === today ? 1 : 2);
  const open = mine
    .filter((task) => !settled(task))
    .sort((a, b) => rank(a) - rank(b) || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')))
    .map((task) => shape(task, user, names, today));
  const done = mine
    .filter((task) => settled(task) && String(task.completedAt || task.updatedAt || '').slice(0, 10) >= since)
    .sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')))
    .slice(0, 20)
    .map((task) => shape(task, user, names, today));
  return {
    today,
    open,
    done,
    counts: {
      open: open.length,
      overdue: open.filter((task) => task.overdue).length,
      dueToday: open.filter((task) => task.dueToday).length,
      inReview: open.filter((task) => task.state === 'submitted').length,
    },
  };
}

/** Start or hand in one of the person's tasks, through Task Management itself. */
export async function taskAction(user, { id, action, note } = {}, { fetchImpl = globalThis.fetch } = {}) {
  const taskId = String(id ?? '').slice(0, 80);
  if (!['start', 'submit'].includes(action)) return { status: 400, body: { error: 'invalid_action' } };
  const task = await findOne('tasks', (candidate) => candidate.id === taskId);
  if (!task || organizationOf(task) !== organizationOf(user) || !isAssignee(user, task)) return { status: 404, body: { error: 'task_not_found' } };
  const response = await fetchImpl(`${selfOrigin()}/api/tasks/${encodeURIComponent(taskId)}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', accept: 'application/json', ...internalHeaders(user) },
    body: JSON.stringify(action === 'submit' ? { note: String(note ?? '').slice(0, 2000) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) return { status: response.status, body: { error: body.error || 'task_action_failed' } };
  const updated = await findOne('tasks', (candidate) => candidate.id === taskId);
  return { status: 200, body: { task: updated ? shape(updated, user, new Map(), localDay()) : null } };
}
