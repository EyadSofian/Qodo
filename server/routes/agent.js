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
import { Command } from '@langchain/langgraph';
import { HumanMessage } from '@langchain/core/messages';
import { requireAuth } from '../auth.js';
import { organizationOf } from '../../shared/organization.js';
import { hrWorkspaceOnly } from '../../shared/permissions.js';
import { agentConfig, createChatModel } from '../agent/model.js';
import { bindTools, toolDefinitionsFor } from '../agent/tools.js';
import { buildAgentGraph } from '../agent/graph.js';
import { recordModelCall, recordTurn, usageSummary } from '../agent/usage.js';
import { buildSystemPrompt } from '../agent/prompt.js';
import { agentCheckpointer } from '../agent/checkpointer.js';
import { actionsAsText, describeActions } from '../agent/actions.js';
import { lastAuditReport, runAgentAudit } from '../agent/audit.js';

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
  sales_kpi: { ar: 'بيحسب KPI السيلز', en: 'Working out the sales KPI' },
  chat_list_conversations: { ar: 'بيشوف المحادثات', en: 'Listing chats' },
  chat_read_conversation: { ar: 'بيقرا المحادثة', en: 'Reading the chat' },
  chat_send_message: { ar: 'بيبعت الرسالة', en: 'Sending the message' },
  checkin_get: { ar: 'بيشوف خطة اليوم', en: "Reading the day's plan" },
  checkin_record_plan: { ar: 'بيسجّل خطة اليوم', en: "Recording the day's plan" },
  checkin_record_update: { ar: 'بيسجّل التحديثات', en: 'Recording the updates' },
  checkin_set_preferences: { ar: 'بيظبط مواعيد المتابعة', en: 'Updating check-in preferences' },
  team_checkins: { ar: 'بيشوف يوم الفريق', en: "Reading the team's day" },
  insights_metrics: { ar: 'بيجيب أرقام التسويق والمبيعات', en: 'Fetching marketing & sales figures' },
  support_metrics: { ar: 'بيجيب أرقام خدمة العملاء', en: 'Fetching support figures' },
};
const labelFor = (name, lang) => TOOL_LABELS[name]?.[lang] ?? (lang === 'en' ? 'Working…' : 'بيشتغل…');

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
      model: createChatModel(config, { cacheKey: `qodo:full:${req.user.role}:${req.user.department ?? 'general'}` }),
      tools,
      writeNames: definitions.filter((d) => d.write).map((d) => d.name),
      systemPrompt: await buildSystemPrompt(req.user, { path: req.body?.context?.path, lang }),
      checkpointer: await agentCheckpointer(),
      onUsage: (message) => recordModelCall(req.user, config.model, message),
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
    let said = '';
    let failed = false;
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
          said += delta;
          if (delta) send({ type: 'text', delta });
        } else if (mode === 'updates') {
          if (chunk.__interrupt__) {
            const value = chunk.__interrupt__[0]?.value ?? {};
            const actions = await describeActions(value.actions ?? [], lang);
            said += `\n${actionsAsText(actions)}`;
            send({ type: 'confirmation', actions });
            paused = true;
            continue;
          }
          const calls = chunk.agent?.messages?.at(-1)?.tool_calls ?? [];
          for (const call of calls) send({ type: 'tool', name: call.name, label: labelFor(call.name, lang) });
          const stopped = chunk.stop?.messages?.at(-1);
          if (stopped) {
            said += chunkText(stopped);
            send({ type: 'text', delta: chunkText(stopped) });
          }
        }
      }
      send({ type: 'done', paused });
    } catch (error) {
      if (!controller.signal.aborted) {
        failed = true;
        console.warn('[agent] run failed:', error?.message);
        send({ type: 'error', message: lang === 'en' ? 'The agent could not finish this request. Try again.' : 'المساعد مقدرش يكمّل الطلب ده. جرّب تاني.' });
      }
    } finally {
      if (said.trim() || failed) await keep(req.user, { text: said.trim(), meta: failed ? { template: 'ai_error' } : {} });
      res.end();
    }
  }

  /** Kept for the administrators' «محادثات مساعد» (server/chat/oversight.js). */
  const keep = (user, message) => chat?.oversight?.record({ id: user.id, orgId: organizationOf(user) }, 'panel', message);

  const ownThread = (req, threadId) => typeof threadId === 'string' && threadId.startsWith(`${req.user.id}:`) && threadId.length < 120;

  router.post('/chat', async (req, res) => {
    const config = agentConfig();
    if (!config.enabled) return res.status(503).json({ error: 'agent_not_configured' });
    if (hrWorkspaceOnly(req.user)) return res.status(403).json({ error: 'forbidden' });
    if (!allowed(req.user.id)) return res.status(429).json({ error: 'rate_limited' });
    const message = String(req.body?.message || '').trim().slice(0, 8000);
    if (!message) return res.status(400).json({ error: 'empty_message' });
    // The agent speaks Arabic whatever the screen language (owner's decision, 2026-12-07).
    const lang = 'ar';
    const requested = req.body?.threadId;
    if (requested && !ownThread(req, requested)) return res.status(404).json({ error: 'thread_not_found' });
    const threadId = requested || `${req.user.id}:${randomUUID()}`;
    const graph = await graphFor(req, lang);
    await recordTurn(req.user);
    await keep(req.user, { fromPerson: true, text: message });
    await stream(req, res, graph, { messages: [new HumanMessage(message)], steps: 0 }, threadId, lang);
  });

  router.post('/resume', async (req, res) => {
    const config = agentConfig();
    if (!config.enabled) return res.status(503).json({ error: 'agent_not_configured' });
    const threadId = req.body?.threadId;
    if (!ownThread(req, threadId)) return res.status(404).json({ error: 'thread_not_found' });
    // The agent speaks Arabic whatever the screen language (owner's decision, 2026-12-07).
    const lang = 'ar';
    const graph = await graphFor(req, lang);
    const state = await graph.getState({ configurable: { thread_id: threadId } });
    if (!state?.tasks?.some((task) => task.interrupts?.length)) return res.status(409).json({ error: 'nothing_to_confirm' });
    await keep(req.user, { fromPerson: true, text: req.body?.approved === true ? 'موافق' : 'لا' });
    await stream(req, res, graph, new Command({ resume: { approved: req.body?.approved === true } }), threadId, lang);
  });

  /**
   * What the agent cost in a month (server/agent/usage.js): tokens per person,
   * and dollars when AGENT_PRICE_* are set. Admins only.
   */
  router.get('/usage', async (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month ?? '')) ? String(req.query.month) : new Date().toISOString().slice(0, 7);
    res.json(await usageSummary(month));
  });

  /** The tool audit (server/agent/audit.js): the last report, or run one now. Admins only. */
  router.get('/audit', (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
    res.json(lastAuditReport() ?? { status: 'never_run' });
  });
  router.post('/audit', async (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
    try {
      res.json(await runAgentAudit({ chat, app: req.app, user: req.user }));
    } catch (error) {
      res.status(500).json({ error: error?.message ?? 'audit_failed' });
    }
  });

  return router;
}
