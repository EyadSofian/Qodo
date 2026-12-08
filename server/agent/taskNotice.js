/**
 * When the agent creates a task for someone else, that person hears it in Qodo
 * Chat: Qodo Assistant writes in *their* assistant conversation — who asked,
 * what, by when — next to the task already on their board and the workspace
 * notification. Before, the task reached the board and the bell but nothing
 * arrived in the chat unless the asker also said "and tell him".
 *
 * Best effort: a chat that is down never undoes the task.
 */

import { findOne } from '../store.js';
import { chatUser } from '../chat/adapters/qodo.js';

const PRIORITY = { urgent: 'عاجلة', high: 'عالية', normal: 'عادية', low: 'منخفضة' };

function dayName(date) {
  if (!date) return null;
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Cairo' }).format(new Date(`${date}T12:00:00Z`));
  } catch {
    return date;
  }
}

/** The message the assignee reads. */
export function taskNoticeText(task, actor) {
  const lines = [`**مهمة جديدة من ${actor.name}**`, `«${task.title}»`];
  if (task.description) lines.push(String(task.description).slice(0, 400));
  const facts = [];
  if (task.dueDate) facts.push(`• التسليم: **${dayName(task.dueDate)}**`);
  if (task.priority && task.priority !== 'normal') facts.push(`• الأولوية: ${PRIORITY[task.priority] ?? task.priority}`);
  if (task.reference) facts.push(`• الرقم: ${task.reference}`);
  if (facts.length) lines.push(facts.join('\n'));
  lines.push('هتلاقيها في «المهام» — اقبلها أو اقترح موعد تاني من هناك، أو اسألني عنها هنا.');
  return lines.join('\n\n');
}

/** Wraps create_task so a task for someone else is announced in their Qodo Assistant chat. */
export function withAssigneeNotice(definitions, { chat, user, log = console }) {
  if (!chat?.service) return definitions;
  return definitions.map((definition) => {
    if (definition.name !== 'create_task') return definition;
    return {
      ...definition,
      run: async (args, ctx) => {
        const result = await definition.run(args, ctx);
        if (!result?.created || !result.task?.id) return result;
        try {
          const task = await findOne('tasks', (candidate) => candidate.id === result.task.id);
          const actor = ctx?.user ?? user;
          for (const assigneeId of task?.assigneeIds ?? []) {
            if (assigneeId === actor.id) continue;
            const assignee = await findOne('users', (candidate) => candidate.id === assigneeId);
            if (!assignee) continue;
            const identity = chatUser(assignee);
            const conversationId = await chat.service.ensureAssistantConversation(identity);
            await chat.service.sendMessage(identity, conversationId, { body: taskNoticeText(task, actor) }, {
              asAssistant: true,
              internal: true,
              // The workspace already pushed «مهمة جديدة»; this one should not ring twice.
              meta: { onBehalfOf: actor.id, workspaceTaskId: task.id, silentPush: true, agent: true },
            });
          }
          return { ...result, assigneeToldInChat: true };
        } catch (error) {
          log.warn('[agent] task chat notice failed —', error?.message);
          return result;
        }
      },
    };
  });
}
