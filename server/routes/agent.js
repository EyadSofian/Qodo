/**
 * The Qodo agent over HTTP: /api/agent.
 *
 *   GET  /status            is the agent configured, and on which model
 *   POST /chat              { message, threadId?, lang?, context:{path} } → SSE
 *   POST /resume            { threadId, approved } → SSE (after a confirmation card)
 *
 * SSE events (the in-app assistant panel reads them):
 *   thread {threadId} · text {delta} · tool {name,label} · confirmation {actions}
 *   · error {message} · done
 *
 * A thread belongs to one person: its id starts with their user id and is
 * refused for anyone else. History lives in the checkpointer (Postgres when a
 * database is configured), so the browser sends only the new message.
 */

import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { Command, MemorySaver } from '@langchain/langgraph';
import { HumanMessage } from '@langchain/core/messages';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { requireAuth } from '../auth.js';
import { find } from '../store.js';
import { hrWorkspaceOnly } from '../../shared/permissions.js';
import { agentConfig, createChatModel } from '../agent/model.js';
import { bindTools, toolDefinitionsFor } from '../agent/tools.js';
import { buildAgentGraph } from '../agent/graph.js';
import { buildSystemPrompt } from '../agent/prompt.js';

/** One checkpointer per process; Postgres tables are created on first use. */
let checkpointerPromise = null;
export function agentCheckpointer() {
  checkpointerPromise ??= (async () => {
    const url = process.env.AGENT_DATABASE_URL || process.env.DATABASE_URL || process.env.CHAT_DATABASE_URL;
    if (!url) return new MemorySaver();
    try {
      const saver = PostgresSaver.fromConnString(url, { schema: 'qodo_agent' });
      await saver.setup();
      return saver;
    } catch (error) {
      console.warn('[agent] Postgres checkpointer unavailable, using memory:', error?.message);
      return new MemorySaver();
    }
  })();
  return checkpointerPromise;
}

const TOOL_LABELS = {
  search_tasks: { ar: 'بيدوّر في المهام', en: 'Searching tasks' },
  task_summary: { ar: 'بيلخّص المهام', en: 'Summarising tasks' },
  create_task: { ar: 'بينشئ المهمة', en: 'Creating the task' },
  list_team: { ar: 'بيشوف الفريق', en: 'Looking up the team' },
  decision_brief: { ar: 'بيجمع مؤشرات القرار', en: 'Gathering decision signals' },
  qodo_list_endpoints: { ar: 'بيشوف الشاشات المتاحة', en: 'Finding the right screen' },
  qodo_get: { ar: 'بيقرا البيانات', en: 'Reading the data' },
  hr_employee_profile: { ar: 'بيفتح ملف الموظف', en: 'Opening the employee profile' },
  hr_attendance_today: { ar: 'بيشوف الحضور', en: 'Checking attendance' },
  chat_list_conversations: { ar: 'بيشوف المحادثات', en: 'Listing chats' },
  chat_read_conversation: { ar: 'بيقرا المحادثة', en: 'Reading the chat' },
  chat_send_message: { ar: 'بيبعت الرسالة', en: 'Sending the message' },
  insights_metrics: { ar: 'بيجيب أرقام التسويق والمبيعات', en: 'Fetching marketing & sales figures' },
  support_metrics: { ar: 'بيجيب أرقام خدمة العملاء', en: 'Fetching support figures' },
};
const labelFor = (name, lang) => TOOL_LABELS[name]?.[lang] ?? (lang === 'en' ? 'Working…' : 'بيشتغل…');

/** A confirmation card the person can read: who, what, when — not raw JSON. */
async function describeActions(actions, lang) {
  const users = await find('users', () => true);
  const ar = lang !== 'en';
  return actions.map((action) => {
    const args = action.args ?? {};
    if (action.name === 'create_task') {
      const byEmail = (email) => users.find((u) => String(u.email || '').toLowerCase() === String(email).toLowerCase())?.name ?? email;
      const assignees = [args.assigneeEmail ? byEmail(args.assigneeEmail) : null, args.assigneeName].filter(Boolean);
      return {
        name: action.name,
        title: ar ? 'إنشاء مهمة' : 'Create a task',
        details: [
          [ar ? 'المهمة' : 'Task', args.title ?? ''],
          ...(assignees.length ? [[ar ? 'المكلّف' : 'Assignee', assignees[0]]] : []),
          ...(args.dueDate ? [[ar ? 'الاستحقاق' : 'Due', args.dueDate]] : []),
          ...(args.priority ? [[ar ? 'الأولوية' : 'Priority', args.priority]] : []),
          ...(args.department ? [[ar ? 'القسم' : 'Department', args.department]] : []),
        ],
      };
    }
    if (action.name === 'chat_send_message') {
      return {
        name: action.name,
        title: ar ? 'رسالة في Qodo Chat' : 'Qodo Chat message',
        details: [
          [ar ? 'إلى' : 'To', (args.recipients ?? []).map((r) => users.find((u) => String(u.email || '').toLowerCase() === String(r).toLowerCase())?.name ?? r).join('، ')],
          [ar ? 'الرسالة' : 'Message', String(args.body ?? '').slice(0, 600)],
        ],
      };
    }
    return {
      name: action.name,
      title: action.name,
      details: Object.entries(args).slice(0, 8).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
    };
  });
}

/** Text out of a streamed model chunk (string, or Anthropic-style blocks). */
function chunkText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((block) => (block?.type === 'text' ? block.text ?? '' : '')).join('');
  return '';
}

/** Per-person budget: enough for real work, not enough to run up a bill. */
const RATE = { limit: 40, windowMs: 10 * 60_000 };
const hits = new Map();
function allowed(userId) {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((at) => now - at < RATE.windowMs);
  if (recent.length >= RATE.limit) return false;
  recent.push(now);
  hits.set(userId, recent);
  return true;
}

export function createAgentRouter({ chat } = {}) {
  const router = Router();
  router.use(requireAuth);

  router.get('/status', (req, res) => {
    const config = agentConfig();
    res.json({
      available: config.enabled && !hrWorkspaceOnly(req.user),
      engine: 'langgraph',
      provider: config.enabled ? config.provider : null,
      model: config.enabled ? config.model : null,
    });
  });

  async function graphFor(req, lang) {
    const config = agentConfig();
    const definitions = await toolDefinitionsFor(req.user, { chat });
    const tools = bindTools(definitions, { user: req.user, app: req.app });
    const graph = buildAgentGraph({
      model: createChatModel(config),
      tools,
      writeNames: definitions.filter((d) => d.write).map((d) => d.name),
      systemPrompt: await buildSystemPrompt(req.user, { path: req.body?.context?.path, lang }),
      checkpointer: await agentCheckpointer(),
    });
    return graph;
  }

  /** Run (or resume) a graph and stream it as SSE. */
  async function stream(req, res, graph, input, threadId, lang) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const send = (event) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    send({ type: 'thread', threadId });
    try {
      const run = await graph.stream(input, {
        configurable: { thread_id: threadId },
        streamMode: ['messages', 'updates'],
        recursionLimit: 40,
        signal: controller.signal,
      });
      let paused = false;
      for await (const [mode, chunk] of run) {
        if (mode === 'messages') {
          const [message, meta] = chunk;
          if (meta?.langgraph_node !== 'agent') continue;
          const delta = chunkText(message);
          if (delta) send({ type: 'text', delta });
        } else if (mode === 'updates') {
          if (chunk.__interrupt__) {
            const value = chunk.__interrupt__[0]?.value ?? {};
            send({ type: 'confirmation', actions: await describeActions(value.actions ?? [], lang) });
            paused = true;
            continue;
          }
          const calls = chunk.agent?.messages?.at(-1)?.tool_calls ?? [];
          for (const call of calls) send({ type: 'tool', name: call.name, label: labelFor(call.name, lang) });
          const stopped = chunk.stop?.messages?.at(-1);
          if (stopped) send({ type: 'text', delta: chunkText(stopped) });
        }
      }
      send({ type: 'done', paused });
    } catch (error) {
      if (!controller.signal.aborted) {
        console.warn('[agent] run failed:', error?.message);
        send({ type: 'error', message: lang === 'en' ? 'The agent could not finish this request. Try again.' : 'المساعد مقدرش يكمّل الطلب ده. جرّب تاني.' });
      }
    } finally {
      res.end();
    }
  }

  const ownThread = (req, threadId) => typeof threadId === 'string' && threadId.startsWith(`${req.user.id}:`) && threadId.length < 120;

  router.post('/chat', async (req, res) => {
    const config = agentConfig();
    if (!config.enabled) return res.status(503).json({ error: 'agent_not_configured' });
    if (hrWorkspaceOnly(req.user)) return res.status(403).json({ error: 'forbidden' });
    if (!allowed(req.user.id)) return res.status(429).json({ error: 'rate_limited' });
    const message = String(req.body?.message || '').trim().slice(0, 8000);
    if (!message) return res.status(400).json({ error: 'empty_message' });
    const lang = req.body?.lang === 'en' ? 'en' : 'ar';
    const requested = req.body?.threadId;
    if (requested && !ownThread(req, requested)) return res.status(404).json({ error: 'thread_not_found' });
    const threadId = requested || `${req.user.id}:${randomUUID()}`;
    const graph = await graphFor(req, lang);
    await stream(req, res, graph, { messages: [new HumanMessage(message)], steps: 0 }, threadId, lang);
  });

  router.post('/resume', async (req, res) => {
    const config = agentConfig();
    if (!config.enabled) return res.status(503).json({ error: 'agent_not_configured' });
    const threadId = req.body?.threadId;
    if (!ownThread(req, threadId)) return res.status(404).json({ error: 'thread_not_found' });
    const lang = req.body?.lang === 'en' ? 'en' : 'ar';
    const graph = await graphFor(req, lang);
    const state = await graph.getState({ configurable: { thread_id: threadId } });
    if (!state?.tasks?.some((task) => task.interrupts?.length)) return res.status(409).json({ error: 'nothing_to_confirm' });
    await stream(req, res, graph, new Command({ resume: { approved: req.body?.approved === true } }), threadId, lang);
  });

  return router;
}
