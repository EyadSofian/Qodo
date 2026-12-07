/**
 * Qodo Chat — turning conversation into work.
 *
 * Three ways in, one path:
 *
 *   • "Convert to task" on any message — the card lands in that conversation.
 *   • "Assign task" — a manager dispatches work to one or more people; each
 *     gets their own task and the card arrives in a direct chat with them.
 *   • As the assistant — an administrator dispatches through Qodo Assistant,
 *     and the card arrives in each person's assistant thread, saying who it
 *     came from. Later the AI will fill in the same form from a sentence; it
 *     will still go through here, so it can never do anything a person could
 *     not have done with the form.
 *
 * Each assignee gets a separate task: a task with one owner is one somebody
 * can actually be accountable for. Inside the Qodo workspace the task itself
 * is created in Task Management through its own API, as the acting user, so
 * every rule Task Management enforces (who may assign whom, which department)
 * still applies. Standalone, the chat's own tasks table is the task.
 */

import crypto from 'node:crypto';
import { CHAT_LIMITS, TASK_PRIORITIES, TASK_STATUSES } from '../../shared/chat/protocol.js';
import { canPost, canSpeakAsAssistant, fail } from './policy.js';
import { publicTask } from './serialize.js';
import { cleanText, isUuid } from './service.js';

const S = 'qodo_chat';

export function createTaskService({ db, adapter, service, realtime, log = console }) {
  function parseInput(input) {
    const title = cleanText(input?.title, CHAT_LIMITS.taskTitleLength);
    if (!title) fail('task_title_required');
    const details = cleanText(input?.details, CHAT_LIMITS.taskDetailsLength);
    const note = cleanText(input?.note, 1000);
    const priority = input?.priority ?? 'normal';
    if (!TASK_PRIORITIES.includes(priority)) fail('invalid_priority');
    let dueDate = null;
    if (input?.dueDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.dueDate))) fail('invalid_due_date');
      const parsed = new Date(`${input.dueDate}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== input.dueDate) fail('invalid_due_date');
      dueDate = input.dueDate;
    }
    const assigneeIds = [...new Set((Array.isArray(input?.assigneeIds) ? input.assigneeIds : []).map(String))];
    if (assigneeIds.length === 0) fail('assignees_required');
    if (assigneeIds.length > CHAT_LIMITS.dispatchRecipients) fail('too_many_assignees');
    return { title, details, note, priority, dueDate, assigneeIds };
  }

  /** Where the card for one assignee is posted, and as whom. */
  async function destinationFor(user, assigneeId, { conversationId, asAssistant }) {
    if (asAssistant) return { conversationId: await service.assistantConversationOf(user, assigneeId), asAssistant: true };
    if (conversationId) return { conversationId, asAssistant: false };
    const direct = await service.openDirect(user, assigneeId);
    return { conversationId: direct.id, asAssistant: false };
  }

  async function create(user, input) {
    const parsed = parseInput(input);
    const asAssistant = Boolean(input?.asAssistant);
    if (asAssistant && !canSpeakAsAssistant(user)) fail('forbidden', 403);
    if (user.canCreateTasks === false) fail('forbidden', 403);

    const directory = await service.people(user.orgId);
    for (const id of parsed.assigneeIds) if (!directory.has(id)) fail('unknown_person', 400, { id });

    // Converting a message: the caller must be able to read it, and the card
    // goes back into that conversation if they can post there.
    let source = null;
    let conversationId = null;
    if (input?.conversationId) {
      const { conversation, member } = await service.readable(user, String(input.conversationId));
      if (input?.sourceMessageId) {
        if (!isUuid(input.sourceMessageId)) fail('not_found', 404);
        source = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2 AND deleted_at IS NULL`, [
          input.sourceMessageId,
          conversation.id,
        ]);
        if (!source) fail('not_found', 404);
      }
      if (canPost(conversation, member) && conversation.kind !== 'assistant') conversationId = conversation.id;
    }

    const results = [];
    for (const assigneeId of parsed.assigneeIds) {
      const assignee = directory.get(assigneeId);
      try {
        const external = await adapter.createTask?.(user, {
          title: parsed.title,
          details: parsed.details,
          dueDate: parsed.dueDate,
          priority: parsed.priority,
          assignee,
        });
        const taskId = crypto.randomUUID();
        const row = await db.row(
          `INSERT INTO ${S}.tasks (id, org_id, conversation_id, source_message_id, created_by, assignee_id, title, details,
                                   due_date, priority, via_assistant, external_id, external_ref, external_url)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
          [
            taskId,
            user.orgId,
            conversationId,
            source?.id ?? null,
            user.id,
            assigneeId,
            parsed.title,
            parsed.details,
            parsed.dueDate,
            parsed.priority,
            asAssistant,
            external?.externalId ?? null,
            external?.externalRef ?? null,
            external?.externalUrl ?? null,
          ]
        );
        const destination = await destinationFor(user, assigneeId, { conversationId, asAssistant });
        const card = await service.sendMessage(
          user,
          destination.conversationId,
          { body: parsed.note, replyToId: !asAssistant && destination.conversationId === source?.conversation_id ? source?.id : undefined },
          {
            asAssistant: destination.asAssistant,
            onBehalfOf: destination.asAssistant ? user.id : null,
            kind: 'task',
            internal: true,
            meta: { taskId, assigneeId, ...(external?.notifiesAssignee ? { silentPush: true } : {}) },
          }
        );
        await db.query(`UPDATE ${S}.tasks SET card_message_id = $2, conversation_id = $3 WHERE id = $1`, [
          taskId,
          card.id,
          destination.conversationId,
        ]);
        await service.audit(user, asAssistant ? 'task.dispatch_as_assistant' : 'task.create', {
          conversationId: destination.conversationId,
          targetId: assigneeId,
          meta: { taskId, external: Boolean(external?.externalId) },
        });
        results.push({ assigneeId, ok: true, task: publicTask({ ...row, card_message_id: card.id }), conversationId: destination.conversationId });
      } catch (error) {
        if (!error.status) log.error('[chat] task creation failed —', error);
        results.push({ assigneeId, ok: false, error: error.code ?? 'task_failed' });
      }
    }
    return { results };
  }

  async function list(user, { scope = 'assigned', status } = {}) {
    const column = scope === 'created' ? 'created_by' : 'assignee_id';
    const rows = await db.rows(
      `SELECT * FROM ${S}.tasks WHERE org_id = $1 AND ${column} = $2 AND ($3::text IS NULL OR status = $3)
        ORDER BY (status = 'open') DESC, due_date NULLS LAST, created_at DESC LIMIT 200`,
      [user.orgId, user.id, TASK_STATUSES.includes(status) ? status : null]
    );
    const externalIds = rows.map((entry) => entry.external_id).filter(Boolean);
    let live = new Map();
    if (externalIds.length && adapter.describeTasks) {
      live = await adapter.describeTasks(user, externalIds).catch(() => new Map());
    }
    return { tasks: rows.map((entry) => publicTask(entry, live.get(entry.external_id))) };
  }

  /**
   * Status changes. A task that lives in an external task system is moved
   * there — through its own review gates — not from a chat card.
   */
  async function setStatus(user, taskId, status) {
    if (!isUuid(taskId)) fail('not_found', 404);
    if (!TASK_STATUSES.includes(status)) fail('invalid_status');
    const row = await db.row(`SELECT * FROM ${S}.tasks WHERE id = $1 AND org_id = $2`, [taskId, user.orgId]);
    if (!row || (row.assignee_id !== user.id && row.created_by !== user.id)) fail('not_found', 404);
    if (row.external_id) fail('managed_externally', 409, { url: row.external_url });
    if (status === 'cancelled' && row.created_by !== user.id) fail('forbidden', 403);
    const updated = await db.row(
      `UPDATE ${S}.tasks SET status = $2, updated_at = now(),
              completed_at = CASE WHEN $2 = 'done' THEN now() ELSE NULL END
        WHERE id = $1 RETURNING *`,
      [row.id, status]
    );
    if (updated.card_message_id) {
      const message = await service.messageById(updated.card_message_id, user);
      if (message) {
        const members = await service.activeMemberIds(message.conversationId);
        realtime.publish(members, 'message.updated', { conversationId: message.conversationId, message }, {
          ref: { messageId: message.id },
        });
      }
    }
    realtime.publish([updated.assignee_id, updated.created_by], 'task.updated', { task: publicTask(updated) });
    return { task: publicTask(updated) };
  }

  /**
   * "Tell these people this." The plain-message half of dispatch: one message
   * per recipient, in a direct chat or — as the assistant — in their assistant
   * thread, signed with who it came from.
   */
  async function dispatchMessage(user, input) {
    const body = String(input?.body ?? '').trim();
    if (!body) fail('empty_message');
    if (body.length > CHAT_LIMITS.messageLength) fail('message_too_long');
    const asAssistant = Boolean(input?.asAssistant);
    if (asAssistant && !canSpeakAsAssistant(user)) fail('forbidden', 403);
    const recipientIds = [...new Set((Array.isArray(input?.recipientIds) ? input.recipientIds : []).map(String))];
    if (recipientIds.length === 0) fail('recipients_required');
    if (recipientIds.length > CHAT_LIMITS.dispatchRecipients) fail('too_many_recipients');
    const directory = await service.people(user.orgId);
    for (const id of recipientIds) if (!directory.has(id)) fail('unknown_person', 400, { id });
    const results = [];
    for (const recipientId of recipientIds) {
      try {
        const destination = await destinationFor(user, recipientId, { conversationId: null, asAssistant });
        const message = await service.sendMessage(
          user,
          destination.conversationId,
          { body },
          { asAssistant, onBehalfOf: asAssistant ? user.id : null, internal: true }
        );
        results.push({ recipientId, ok: true, conversationId: destination.conversationId, messageId: message.id });
      } catch (error) {
        results.push({ recipientId, ok: false, error: error.code ?? 'failed' });
      }
    }
    if (asAssistant) {
      await service.audit(user, 'message.dispatch_as_assistant', { meta: { recipients: recipientIds.length } });
    }
    return { results };
  }

  return { create, list, setStatus, dispatchMessage };
}
