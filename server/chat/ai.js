/**
 * Qodo Chat — the AI seam.
 *
 * Off by default, and the chat is complete without it. Everything the AI
 * will do later already exists as a plain, permission-checked action today:
 * summarising is reading messages the person can read, task detection
 * produces suggestions the person confirms, and the assistant's "tell Eyad
 * he has X tomorrow" is the same dispatch an administrator can do from the
 * Assign-task form. The model only ever *proposes*; a human click executes.
 *
 * Turning it on is configuration, not code:
 *
 *   CHAT_AI_BASE_URL=https://api.openai.com/v1     (any OpenAI-compatible server,
 *   CHAT_AI_API_KEY=…                               including a self-hosted model)
 *   CHAT_AI_MODEL=gpt-4o-mini
 *
 * Swapping the provider means replacing `createProvider` below; nothing else
 * in the module talks to a model.
 */

import { ASSISTANT_ID, plainText } from '../../shared/chat/protocol.js';
import { fail } from './policy.js';
import { rateLimiter } from './service.js';

const S = 'qodo_chat';
const CONTEXT_MESSAGES = 80;
const CONTEXT_CHARS = 30_000;

export function createProvider(env = process.env, { fetchImpl = globalThis.fetch } = {}) {
  const baseUrl = String(env.CHAT_AI_BASE_URL || '').replace(/\/+$/, '');
  const apiKey = String(env.CHAT_AI_API_KEY || '');
  const model = String(env.CHAT_AI_MODEL || '');
  if (!baseUrl || !model) return null;
  return {
    name: 'openai-compatible',
    model,
    async complete(messages, { json = false, maxTokens = 900 } = {}) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45_000);
      try {
        const response = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
          body: JSON.stringify({ model, messages, temperature: 0.2, max_tokens: maxTokens }),
        });
        if (!response.ok) throw Object.assign(new Error(`ai_http_${response.status}`), { code: 'ai_failed', status: 502 });
        const payload = await response.json();
        const text = String(payload?.choices?.[0]?.message?.content ?? '').trim();
        return json ? parseJson(text) : text;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Models wrap JSON in prose or fences more often than not. Take the object out. */
export function parseJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function createAi({ db, service, provider = createProvider(), log = console }) {
  const limiter = rateLimiter({ limit: 20, windowMs: 10 * 60_000 });
  const helpCooldown = new Map();

  const status = () =>
    provider
      ? { enabled: true, provider: provider.name, model: provider.model, features: ['summary', 'tasks', 'assistant'] }
      : { enabled: false, features: [] };

  function requireProvider(user) {
    if (!provider) fail('ai_not_configured', 503);
    if (!limiter(user.id)) fail('rate_limited', 429);
  }

  /** The transcript a model sees: only what this person can read, newest last, bounded. */
  async function transcript(user, conversationId, limit = CONTEXT_MESSAGES) {
    const { member } = await service.readable(user, conversationId);
    const rows = (
      await db.rows(
        `SELECT * FROM ${S}.messages WHERE conversation_id = $1 AND seq > $2 AND deleted_at IS NULL AND kind <> 'system'
          ORDER BY seq DESC LIMIT $3`,
        [conversationId, member.cleared_seq, Math.min(limit, CONTEXT_MESSAGES)]
      )
    ).reverse();
    const directory = await service.people(user.orgId);
    const nameOf = (id) => (id === ASSISTANT_ID ? 'Qodo Assistant' : directory.get(id)?.name ?? 'Unknown');
    let lines = rows.map(
      (row) => `[${new Date(row.created_at).toISOString().slice(0, 16)}] ${nameOf(row.sender_id)}: ${plainText(row.body, nameOf)}`
    );
    while (lines.join('\n').length > CONTEXT_CHARS && lines.length > 1) lines = lines.slice(1);
    return { text: lines.join('\n'), count: lines.length, directory };
  }

  async function summarize(user, conversationId, { language = 'ar' } = {}) {
    requireProvider(user);
    const { text, count } = await transcript(user, conversationId);
    if (count === 0) return { summary: '', decisions: [], openQuestions: [], analysed: 0 };
    const result = await provider.complete(
      [
        {
          role: 'system',
          content:
            'You summarise workplace chat for the people in it. Be factual, never invent. ' +
            `Answer in ${language === 'ar' ? 'Arabic' : 'English'}. Return JSON: ` +
            '{"summary": string, "decisions": string[], "openQuestions": string[]}',
        },
        { role: 'user', content: text },
      ],
      { json: true }
    );
    return {
      summary: String(result?.summary ?? ''),
      decisions: (result?.decisions ?? []).map(String).slice(0, 10),
      openQuestions: (result?.openQuestions ?? []).map(String).slice(0, 10),
      analysed: count,
    };
  }

  /** Suggested tasks. Nothing is created until a person confirms one. */
  async function suggestTasks(user, conversationId, { language = 'ar' } = {}) {
    requireProvider(user);
    const { text, count, directory } = await transcript(user, conversationId, 40);
    if (count === 0) return { suggestions: [] };
    const people = [...directory.values()].map((person) => `${person.id}: ${person.name}`).join('\n');
    const result = await provider.complete(
      [
        {
          role: 'system',
          content:
            'Find explicit work requests in this chat: someone asked someone to do something. ' +
            `Write titles in ${language === 'ar' ? 'Arabic' : 'English'}. Use only ids from the people list. ` +
            'Return JSON {"suggestions":[{"title":string,"details":string,"assigneeId":string|null,"dueDate":"YYYY-MM-DD"|null}]}. ' +
            `Today is ${new Date().toISOString().slice(0, 10)}.\nPeople:\n${people}`,
        },
        { role: 'user', content: text },
      ],
      { json: true }
    );
    const suggestions = (result?.suggestions ?? [])
      .slice(0, 10)
      .map((entry) => ({
        title: String(entry?.title ?? '').slice(0, 200),
        details: String(entry?.details ?? '').slice(0, 1000),
        assigneeId: directory.has(entry?.assigneeId) ? entry.assigneeId : null,
        dueDate: /^\d{4}-\d{2}-\d{2}$/.test(entry?.dueDate ?? '') ? entry.dueDate : null,
      }))
      .filter((entry) => entry.title);
    return { suggestions };
  }

  async function reply(user, conversationId, body, meta = {}) {
    return service.sendMessage(
      user,
      conversationId,
      { body },
      { asAssistant: true, internal: true, meta: { ...meta, assistantReply: true } }
    );
  }

  /**
   * Somebody wrote to Qodo Assistant. Without a model it explains itself —
   * once every ten minutes, not after every line. With one, an administrator's
   * instruction becomes a *proposal* card (who, what, when) that they confirm;
   * anyone else gets an answer.
   */
  async function onAssistantMessage({ user, conversation, message }) {
    if (message.senderId === ASSISTANT_ID) return;
    if (!provider) {
      const last = helpCooldown.get(user.id) ?? 0;
      if (Date.now() - last < 10 * 60_000) return;
      helpCooldown.set(user.id, Date.now());
      await reply(user, conversation.id, '', { template: user.isAdmin ? 'ai_off_admin' : 'ai_off' });
      return;
    }
    if (!limiter(user.id)) {
      await reply(user, conversation.id, '', { template: 'rate_limited' });
      return;
    }
    try {
      const directory = await service.people(user.orgId);
      const nameOf = (id) => directory.get(id)?.name ?? id;
      const text = plainText(message.body, nameOf);
      if (user.isAdmin) {
        const people = [...directory.values()].map((person) => `${person.id}: ${person.name}`).join('\n');
        const plan = await provider.complete(
          [
            {
              role: 'system',
              content:
                'You are Qodo Assistant inside a company chat. An administrator writes to you. If they ask you to ' +
                'give someone a task or tell someone something, return JSON ' +
                '{"action":"task"|"message","assigneeIds":string[],"title":string,"details":string,"dueDate":"YYYY-MM-DD"|null,' +
                '"priority":"low"|"normal"|"high"|"urgent","note":string}. Otherwise return {"action":"answer","answer":string}. ' +
                `Use only ids from this list. Today is ${new Date().toISOString().slice(0, 10)}.\nPeople:\n${people}`,
            },
            { role: 'user', content: text },
          ],
          { json: true }
        );
        if (plan?.action === 'task' || plan?.action === 'message') {
          const assigneeIds = (plan.assigneeIds ?? []).filter((id) => directory.has(id)).slice(0, 50);
          if (assigneeIds.length) {
            await reply(user, conversation.id, '', {
              template: 'proposal',
              proposal: {
                action: plan.action,
                assigneeIds,
                title: String(plan.title ?? '').slice(0, 200),
                details: String(plan.details ?? '').slice(0, 2000),
                dueDate: /^\d{4}-\d{2}-\d{2}$/.test(plan.dueDate ?? '') ? plan.dueDate : null,
                priority: ['low', 'normal', 'high', 'urgent'].includes(plan.priority) ? plan.priority : 'normal',
                note: String(plan.note ?? '').slice(0, 1000),
              },
            });
            return;
          }
        }
        await reply(user, conversation.id, String(plan?.answer ?? '').slice(0, 4000) || '…');
        return;
      }
      const answer = await provider.complete([
        { role: 'system', content: 'You are Qodo Assistant, a concise workplace helper inside a company chat.' },
        { role: 'user', content: text },
      ]);
      await reply(user, conversation.id, answer.slice(0, 4000));
    } catch (error) {
      log.warn('[chat] assistant failed —', error.message);
      await reply(user, conversation.id, '', { template: 'ai_error' }).catch(() => {});
    }
  }

  return { status, summarize, suggestTasks, onAssistantMessage, enabled: Boolean(provider) };
}
