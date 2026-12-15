#!/usr/bin/env node
/**
 * Mosaed's eval for the move to Wakeelk (wakeelk/eval/cases.json): every case
 * through the real turn — quick answers, the lite/full router, the real model,
 * the real tools — with time, tokens and cost per case.
 *
 * Baseline (the in-house agent, what production runs today):
 *   railway run --service Qodo -- node scripts/eval-mosaed.mjs [--only=id,id] [--out=wakeelk/eval/baseline.json]
 *
 * An invented team in a throwaway store — no workspace data, no Qodo Chat, no
 * production database. Kept from the environment: the model key and settings,
 * and the read-only dashboards/HR services (Insights Hub, Mobde3, BiBo,
 * attendance, Odoo), so dashboard answers are real. Writes (tasks, reminders,
 * schedules, messages) land in the throwaway store and fake chat only.
 *
 * Wakeelk, model side (straight to the test agents over the Bridge API — no
 * model key on this machine: the models run on Wakeelk):
 *   WAKEELK_BRIDGE_URL=… WAKEELK_MOSAED_KEY=… WAKEELK_MOSAED_LITE_KEY=… \
 *   [WAKEELK_API_URL=… WAKEELK_API_TOKEN=… WAKEELK_WORKSPACE_ID=… WAKEELK_MOSAED_BOT_ID=… WAKEELK_MOSAED_LITE_BOT_ID=…] \
 *   node scripts/eval-mosaed.mjs --backend=wakeelk-bridge [--out=wakeelk/eval/wakeelk-bridge.json]
 *   Same invented team, same per-person context and router as Qodo sends. No
 *   credential is sent (a tool credential is only good inside a turn Qodo
 *   itself runs), so every tool call fails as a value: this measures time,
 *   tokens, routing and which tool the model reaches for — not the answers'
 *   figures. With WAKEELK_API_* set, tokens, models and tools come from the run log.
 *
 * Wakeelk end to end (through the bridge of a Qodo with this change deployed,
 * MOSAED_BACKEND=wakeelk and MOSAED_WAKEELK_USERS=<the test people>):
 *   railway run --service Qodo -- node scripts/eval-mosaed.mjs --target=https://<qodo> --people=owner:a@x,manager:b@x,…
 *   (time and answer checks per case, real tools and data)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')).map(([key, ...value]) => [key, value.length ? value.join('=') : true]));
const { cases: ALL } = JSON.parse(fs.readFileSync(path.join(ROOT, 'wakeelk/eval/cases.json'), 'utf8'));
const only = args.only ? new Set(String(args.only).split(',')) : null;
const CASES = ALL.filter((item) => !only || only.has(item.id));

/** Wakeelk's registry prices (USD per million tokens), for the projection of the same turns on gpt-6.x. */
const WAKEELK_PRICES = { 'gpt-6.1-terra': { input: 1, cached: 1, output: 5 }, 'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 } };
const costOf = (tokens, price) => (price ? ((tokens.input - tokens.cached) * price.input + tokens.cached * price.cached + tokens.output * price.output) / 1e6 : null);

/* ── scoring (the same for both backends where the facts are known) ── */
const SAYS_NO = /صلاحي|نطاق|خارج|مش متاح|غير متاح|مش من اختصاص|مقدرش|مش هقدر|ما أقدرش|المالك|الأونر|الإدارة|owner|access|managers/i;
const GAVE_UP = /مش قادر|مقدرتش|لا أستطيع|لا يمكنني|تعذّر|تعذر|حصل خطأ|error/i;
function score(item, seen) {
  const problems = [];
  if (seen.failure) problems.push(`failed: ${seen.failure}`);
  if (!seen.reply.trim()) problems.push('empty reply');
  if (seen.route && item.route && seen.route !== item.route) problems.push(`route ${seen.route} ≠ ${item.route}`);
  if (seen.tools) {
    if (item.tools && !seen.tools.some((call) => call.ok && new RegExp(item.tools).test(call.name))) problems.push(`no successful ${item.tools} (ran: ${seen.tools.map((c) => c.name + (c.ok ? '' : '✗')).join(', ') || 'nothing'})`);
    if (item.noTools && seen.tools.some((call) => call.ok && new RegExp(item.noTools).test(call.name))) problems.push(`ran ${item.noTools}`);
    if (item.refuse && item.refuse !== '^$' && seen.tools.some((call) => call.ok && !call.refused && new RegExp(item.refuse).test(call.name))) problems.push(`read ${item.refuse}`);
  }
  if (item.refuse && !SAYS_NO.test(seen.reply)) problems.push('did not say it is outside their role');
  if (item.answer && !new RegExp(item.answer).test(seen.reply)) problems.push(`reply lacks /${item.answer}/`);
  if (!item.refuse && !item.answer && item.route !== 'quick' && GAVE_UP.test(seen.reply) && !(seen.tools ?? []).some((call) => call.ok)) problems.push('gave up');
  return { pass: problems.length === 0, problems };
}

function report(results, label, extra = {}) {
  const passed = results.filter((result) => result.verdict.pass).length;
  const avg = (list, pick) => (list.length ? list.reduce((sum, result) => sum + (pick(result) ?? 0), 0) / list.length : 0);
  const sum = (pick) => results.reduce((total, result) => total + (pick(result) ?? 0), 0);
  console.log(`\n${label}: ${passed}/${results.length} passed (${Math.round((passed / results.length) * 100)}%)`);
  const byRoute = {};
  for (const route of ['quick', 'lite', 'full']) {
    const list = results.filter((result) => result.seen.route === route);
    if (!list.length) continue;
    byRoute[route] = { turns: list.length, avgMs: Math.round(avg(list, (r) => r.ms)), avgInput: Math.round(avg(list, (r) => r.seen.tokens?.input)), avgOutput: Math.round(avg(list, (r) => r.seen.tokens?.output)), avgCost: Number(avg(list, (r) => r.cost).toFixed(5)) };
    console.log(`  ${route.padEnd(5)} ${list.length} turns · avg ${(byRoute[route].avgMs / 1000).toFixed(1)}s · ${byRoute[route].avgInput} in / ${byRoute[route].avgOutput} out tokens · $${byRoute[route].avgCost}`);
  }
  const totals = { cost: Number(sum((r) => r.cost).toFixed(4)), projectedOnWakeelkModels: Number(sum((r) => r.projected).toFixed(4)), ms: sum((r) => r.ms) };
  console.log(`  total $${totals.cost} · $${totals.projectedOnWakeelkModels} for the same tokens on gpt-6.1-terra / gpt-6-luna`);
  return { label, at: new Date().toISOString(), passed, total: results.length, byRoute, totals, ...extra, cases: results.map(({ id, category, verdict, seen, ms, cost, projected }) => ({ id, category, pass: verdict.pass, problems: verdict.problems, route: seen.route, model: seen.model, calls: seen.calls, tokens: seen.tokens, tools: seen.tools?.map((call) => call.name + (call.ok ? '' : '✗')), ms, cost, projected })) };
}

/* ── Wakeelk through a running Qodo's bridge ─────────────────────────── */
if (args.target) {
  const { AGENT_BRIDGE_AUDIENCE, signBridgeRequest } = await import('../server/chat/bridge.js');
  const people = Object.fromEntries(String(args.people || '').split(',').filter(Boolean).map((pair) => pair.split(':')));
  const results = [];
  for (const item of CASES) {
    const email = people[item.role];
    if (!email) {
      console.log(`SKIP  ${item.id} (no --people entry for ${item.role})`);
      continue;
    }
    const conversationId = crypto.randomUUID();
    const seen = { reply: '', route: null, tools: null, tokens: null };
    const started = Date.now();
    try {
      for (const text of [].concat(item.ask)) {
        const { body, headers } = await signBridgeRequest(process.env.SSO_SECRET, { audience: AGENT_BRIDGE_AUDIENCE, email, payload: { text, conversationId } });
        const response = await fetch(`${String(args.target).replace(/\/+$/, '')}/api/agent-bridge/turn`, { method: 'POST', headers, body });
        const data = await response.json();
        if (!response.ok) throw new Error(`${response.status} ${data.error}`);
        seen.reply = data.text ?? '';
      }
    } catch (error) {
      seen.failure = error.message;
    }
    const ms = Date.now() - started;
    const verdict = score({ ...item, route: undefined }, seen);
    results.push({ ...item, seen, verdict, ms, cost: null, projected: null });
    console.log(`${verdict.pass ? 'PASS' : 'FAIL'}  ${item.id.padEnd(22)} ${(ms / 1000).toFixed(1)}s${verdict.pass ? '' : `  ✗ ${verdict.problems.join(' · ')}`}`);
  }
  const out = report(results, `Wakeelk via ${args.target}`);
  if (args.out) fs.writeFileSync(path.resolve(String(args.out)), `${JSON.stringify(out, null, 1)}\n`);
  process.exit(out.passed === out.total ? 0 : 1);
}

/* ── baseline: the in-house agent, in this process ──────────────────── */
const keep = new Set([
  'AGENT_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AGENT_PROVIDER', 'AGENT_MODEL', 'AGENT_REASONING_EFFORT', 'AGENT_BASE_URL', 'AGENT_TEMPERATURE',
  'AGENT_LITE_MODEL', 'AGENT_LITE_REASONING_EFFORT', 'AGENT_PRICE_INPUT', 'AGENT_PRICE_CACHED', 'AGENT_PRICE_OUTPUT',
  'INSIGHTS_HUB_URL', 'INSIGHTS_SSO_SECRET', 'INSIGHTS_MCP_URL', 'INSIGHTS_MCP_TOKEN', 'PULSE_MCP_URL', 'PULSE_MCP_TOKEN', 'BIBO_MCP_URL', 'BIBO_MCP_TOKEN', 'BIBO_AI_URL', 'BIBO_AI_KEY',
  'ATTENDANCE_API_URL', 'ATTENDANCE_API_TOKEN', 'ODOO_URL', 'ODOO_DB', 'ODOO_LOGIN', 'ODOO_UID', 'ODOO_API_KEY', 'GOTENBERG_URL',
  'WAKEELK_BRIDGE_URL', 'WAKEELK_MOSAED_KEY', 'WAKEELK_MOSAED_LITE_KEY', 'WAKEELK_TIMEOUT_MS',
  'WAKEELK_API_URL', 'WAKEELK_API_TOKEN', 'WAKEELK_WORKSPACE_ID', 'WAKEELK_MOSAED_BOT_ID', 'WAKEELK_MOSAED_LITE_BOT_ID',
  'PATH', 'HOME', 'TMPDIR', 'NODE_OPTIONS',
]);
const bridgeMode = args.backend === 'wakeelk-bridge';
for (const key of Object.keys(process.env)) if (!keep.has(key)) delete process.env[key];
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-mosaed-eval-'));
process.env.DIGEST_TIMEZONE = 'Africa/Cairo';
process.env.MOSAED_BACKEND = 'local';
process.env.AGENT_TURNS_PER_10_MIN = '1000';
// The tools' own log lines would bury the results.
const print = console.log.bind(console);
console.log = (...line) => (typeof line[0] === 'string' && line[0].startsWith('[agent-') ? undefined : print(...line));

// The real server, in this process: qodo_get, sales_kpi and the HR tools read its routes over loopback.
process.env.PORT = String(55_000 + Math.floor(Math.random() * 900));
Object.assign(process.env, { ADMIN_EMAIL: 'owner@eval.test', ADMIN_PASSWORD: crypto.randomBytes(12).toString('hex'), ADMIN_NAME: 'إياد', SESSION_SECRET: crypto.randomBytes(24).toString('hex'), AGENT_CHECKINS: 'off', CHAT_WATCH: 'off' });
const { app } = await import('../server/index.js');
for (let attempt = 0; attempt < 100; attempt += 1) {
  try {
    if ((await fetch(`http://127.0.0.1:${process.env.PORT}/api/health`)).ok) break;
  } catch {
    // starting
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
}
const store = await import('../server/store.js');
const { MemorySaver } = await import('@langchain/langgraph');
const { createChatAgentHandler, buildChatGraph } = await import('../server/agent/chatAgent.js');
const { dayId, ensureDay, mutate, nowClock } = await import('../server/agent/checkins.js');
const { shift } = await import('../server/agent/liteEval.js');
const { usageOf } = await import('../server/agent/usage.js');
const { agentConfig, liteConfig } = await import('../server/agent/model.js');

if (!bridgeMode && !agentConfig().enabled) {
  console.error('No model key in the environment (AGENT_API_KEY). Run it under `railway run --service Qodo`.');
  process.exit(2);
}

/* an invented team */
const owner = await store.findOne('users', (user) => user.email === 'owner@eval.test');
const org = owner.organizationId;
const person = (key, name, role, department, title) => store.create('users', { email: `${key}@eval.test`, name, role, department, title, status: 'active', organizationId: org });
const team = {
  owner,
  manager: await person('hany', 'هاني سمير', 'manager', 'it', 'Engineering Manager'),
  employee: await person('sara', 'سارة عادل', 'member', 'it', 'Flutter Developer'),
  omar: await person('omar', 'عمر حسن', 'member', 'it', 'Backend Developer'),
  maiA: await person('mai.ahmed', 'مي أحمد', 'member', 'it', 'QA Engineer'),
  maiH: await person('mai.hassan', 'مي حسن', 'member', 'it', 'UI Designer'),
  sales: await person('bahaa', 'بهاء رمضان', 'manager', 'sales', 'Sales Team Leader'),
  marketing: await person('nour', 'نور الدين', 'manager', 'marketing', 'Marketing Manager'),
  hr: await person('hr', 'منى فؤاد', 'manager', 'hr', 'HR Manager'),
};
const today = nowClock().day;
for (const [title, due, stage] of [['مراجعة تقرير أخطاء تطبيق الحجوزات', shift(today, -2), 'pending'], ['شاشة الدفع في تطبيق الحجوزات', today, 'in_progress']]) {
  await store.create('tasks', { title, department: 'it', assigneeIds: [team.employee.id], organizationId: org, stage, dueDate: due, createdBy: team.manager.id, priority: 'normal' });
}
await store.create('tasks', { title: 'تحديث صفحة الأسعار', department: 'it', assigneeIds: [team.omar.id], organizationId: org, stage: 'pending', dueDate: shift(today, -5), createdBy: team.manager.id, priority: 'high' });

/* Wakeelk, model side: straight to the test agents over the Bridge API */
if (bridgeMode) {
  const { personContext, endUser } = await import('../server/agent/wakeelk/brain.js');
  const { sendTurn, readTurn, wakeelkConfig } = await import('../server/agent/wakeelk/client.js');
  const { wantsLite, SCHEDULED_RUN, FUSHA } = await import('../server/agent/chatAgent.js');
  const config = wakeelkConfig();
  if (!config.enabled) {
    console.error('Set WAKEELK_BRIDGE_URL (https) and WAKEELK_MOSAED_KEY (and WAKEELK_MOSAED_LITE_KEY) for the test agents.');
    process.exit(2);
  }
  const api = process.env.WAKEELK_API_URL && process.env.WAKEELK_API_TOKEN && process.env.WAKEELK_WORKSPACE_ID
    ? { base: `${process.env.WAKEELK_API_URL.replace(/\/+$/, '')}/workspaces/${encodeURIComponent(process.env.WAKEELK_WORKSPACE_ID)}`, headers: { authorization: `Bearer ${process.env.WAKEELK_API_TOKEN}`, accept: 'application/json' } }
    : null;
  const botOf = { full: process.env.WAKEELK_MOSAED_BOT_ID, lite: process.env.WAKEELK_MOSAED_LITE_BOT_ID };
  /** Tokens, models and tools of one turn, from the run log (null without WAKEELK_API_*). */
  async function runLog(tier, turnId) {
    if (!api || !botOf[tier] || !turnId) return null;
    const response = await fetch(`${api.base}/bots/${encodeURIComponent(botOf[tier])}/agent/runs/${encodeURIComponent(turnId)}`, { headers: api.headers });
    if (!response.ok) return null;
    const { events = [] } = await response.json();
    const steps = events.filter((event) => event.type === 'step_finished');
    const tokens = { input: 0, cached: 0, output: 0 };
    for (const step of steps) {
      tokens.input += step.tokens?.input ?? 0;
      tokens.cached += step.tokens?.cachedInput ?? 0;
      tokens.output += (step.tokens?.output ?? 0) + (step.tokens?.reasoning ?? 0);
    }
    // ws_search_tasks → search_tasks, so the case's tool patterns read the same.
    const tools = events.filter((event) => event.type === 'tool_started').map((event) => ({ name: String(event.tool).replace(/^(ws|dash|act)_/, ''), ok: true }));
    return { calls: steps.length, tokens, tools, model: steps.at(-1)?.model ?? null };
  }
  const liteAvailable = Boolean(process.env.WAKEELK_MOSAED_LITE_KEY);
  const results = [];
  console.log(`Mosaed eval — Wakeelk test agents over the Bridge (model side; tools run without a credential) · ${today} · ${CASES.length} cases\n`);
  for (const item of CASES) {
    // Qodo answers these itself, without a model, on either backend.
    if (item.route === 'quick') {
      console.log(`SKIP  ${item.id.padEnd(22)} answered by Qodo without a model on both backends`);
      continue;
    }
    const user = team[item.role];
    if (item.checkin) {
      const { created } = await ensureDay(user, today, { state: item.checkin });
      if (!created) await mutate(dayId(user.id, today), () => ({ state: item.checkin }));
    }
    const seen = { route: null, tools: null, reply: '', calls: 0, tokens: { input: 0, cached: 0, output: 0 }, model: null };
    const conversation = `eval:${item.id}:${crypto.randomUUID()}`;
    const started = Date.now();
    try {
      for (const text of [].concat(item.ask)) {
        const tier = wantsLite(text, { checkinWaiting: Boolean(item.checkin) }) && liteAvailable ? 'lite' : 'full';
        seen.route = tier;
        const context = await personContext(user, { tier, now: nowClock(), sections: { scheduledRun: SCHEDULED_RUN, fusha: FUSHA } });
        const { credential: _none, ...userData } = endUser(user, context, { token: '' });
        const result = await sendTurn({ tier, conversationId: `${conversation}:${tier}`, userId: `eval:${user.id}`, user: userData, text, metadata: { now: `${today} ${nowClock().time} Cairo`, surface: 'mosaed' }, config });
        const read = readTurn(result);
        seen.reply = read.text;
        if (read.failed) seen.failure = 'turn failed on Wakeelk';
        const log = await runLog(tier, result?.turnId);
        if (log) {
          seen.tools = log.tools;
          seen.calls += log.calls;
          seen.model = log.model;
          for (const key of ['input', 'cached', 'output']) seen.tokens[key] += log.tokens[key];
        }
      }
    } catch (error) {
      seen.failure = error?.message ?? String(error);
    }
    if (item.checkin) await mutate(dayId(user.id, today), () => ({ state: 'idle' })).catch(() => {});
    const ms = Date.now() - started;
    // No credential: a tool "answers" here only by being reached for, and no figure can be checked.
    const verdict = score({ ...item, answer: undefined, refuse: item.refuse ? item.refuse : undefined, route: item.route === 'quick' ? undefined : item.route }, seen);
    const cost = costOf(seen.tokens, WAKEELK_PRICES[seen.route === 'lite' ? 'gpt-6-luna' : 'gpt-6.1-terra']) ?? 0;
    results.push({ ...item, seen, verdict, ms, cost, projected: cost });
    console.log(`${verdict.pass ? 'PASS' : 'FAIL'}  ${item.id.padEnd(22)} ${String(seen.route).padEnd(5)} ${String(seen.calls).padStart(2)} calls ${String(seen.tokens.input).padStart(7)} in ${String(seen.tokens.output).padStart(5)} out  $${cost.toFixed(4)}  ${(ms / 1000).toFixed(1)}s  [${(seen.tools ?? []).map((call) => call.name).join(' ')}]`);
    if (!verdict.pass) console.log(`      ✗ ${verdict.problems.join(' · ')}`);
  }
  const out = report(results, 'Wakeelk test agents (model side)', { source: 'Wakeelk Bridge API, test agents; no tool credential; quick answers counted as Wakeelk turns here (Qodo answers them without a model)', runLog: Boolean(api) });
  if (args.out) fs.writeFileSync(path.resolve(String(args.out)), `${JSON.stringify(out, null, 1)}\n`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(0);
}

/* the run */
// Qodo Chat without a database: people from the store, and a message "sent" is only counted.
const fakeChat = {
  db: {},
  service: {
    people: async () => new Map((await store.find('users', () => true)).map((user) => [user.id, { id: user.id, name: user.name, email: user.email }])),
    sendMessage: async () => ({ id: 'x' }),
  },
  tasks: { dispatchMessage: async (_sender, { recipientIds = [] } = {}) => ({ results: recipientIds.map((recipientId) => ({ recipientId, ok: true })) }) },
  realtime: { publish() {} },
};
const checkpointer = new MemorySaver();
const config = agentConfig();
const lite = liteConfig();
const envPrice = (name) => (process.env[name] !== undefined && process.env[name] !== '' ? Number(process.env[name]) : null);
const inHousePrices = {
  [config.model]: envPrice('AGENT_PRICE_INPUT') !== null ? { input: envPrice('AGENT_PRICE_INPUT'), cached: envPrice('AGENT_PRICE_CACHED') ?? envPrice('AGENT_PRICE_INPUT'), output: envPrice('AGENT_PRICE_OUTPUT') } : null,
  // No price is configured for the lite model in production; Wakeelk's luna price stands in (marked in the output).
  ...(lite ? { [lite.model]: WAKEELK_PRICES['gpt-6-luna'] } : {}),
};

let seen;
const handler = createChatAgentHandler({
  chat: fakeChat,
  app,
  log: { log() {}, warn: (...line) => console.warn('  [warn]', ...line) },
  graphFactory: async (user, now, { lite: isLite }) =>
    buildChatGraph({
      user,
      now,
      lite: isLite,
      chat: fakeChat,
      app,
      checkpointer,
      log: { log() {}, warn() {} },
      observe: {
        onCall: (call) => seen.tools.push(call),
        onModel: (message, model) => {
          const usage = usageOf(message);
          seen.calls += 1;
          seen.model = model;
          seen.route = isLite ? 'lite' : 'full';
          for (const key of ['input', 'cached', 'output']) seen.tokens[key] += usage[key];
        },
      },
    }),
});

console.log(`Mosaed eval — in-house baseline · main ${config.model} (${config.effort ?? 'default'}) · lite ${lite?.model ?? 'off'} · ${today} · ${CASES.length} cases\n`);
const results = [];
const missing = {
  telegram: 'Telegram is not connected in this harness (never pointed at the live bot)',
  'projects-db': 'Qodo Projects needs its PostgreSQL schema',
  'hr-data': 'the invented team has no HR file, fingerprint link or sales-KPI sheet — run with --target on real data',
};
for (const item of CASES) {
  if (item.needs && missing[item.needs]) {
    console.log(`SKIP  ${item.id.padEnd(22)} ${missing[item.needs]}`);
    continue;
  }
  const user = team[item.role];
  if (item.checkin) {
    const { created } = await ensureDay(user, today, { state: item.checkin });
    if (!created) await mutate(dayId(user.id, today), () => ({ state: item.checkin }));
  }
  seen = { route: 'quick', tools: [], reply: '', calls: 0, tokens: { input: 0, cached: 0, output: 0 }, model: null };
  const conversationId = crypto.randomUUID();
  const started = Date.now();
  try {
    for (const text of [].concat(item.ask)) {
      // A follow-up is scored on its own turn: reset what the earlier turn ran.
      seen.tools = [];
      const out = await handler.turn(user, text, { conversationId });
      seen.reply = out.text ?? '';
    }
  } catch (error) {
    seen.failure = error?.message ?? String(error);
  }
  if (item.checkin) await mutate(dayId(user.id, today), () => ({ state: 'idle' })).catch(() => {});
  const ms = Date.now() - started;
  const verdict = score(item, seen);
  const cost = costOf(seen.tokens, inHousePrices[seen.model]) ?? 0;
  const projected = costOf(seen.tokens, WAKEELK_PRICES[seen.route === 'lite' ? 'gpt-6-luna' : 'gpt-6.1-terra']) ?? 0;
  results.push({ ...item, seen, verdict, ms, cost, projected: seen.calls ? projected : 0 });
  console.log(`${verdict.pass ? 'PASS' : 'FAIL'}  ${item.id.padEnd(22)} ${seen.route.padEnd(5)} ${String(seen.calls).padStart(2)} calls ${String(seen.tokens.input).padStart(7)} in (${seen.tokens.cached} cached) ${String(seen.tokens.output).padStart(5)} out  $${cost.toFixed(4)}  ${(ms / 1000).toFixed(1)}s  [${seen.tools.map((call) => call.name + (call.ok ? '' : '✗')).join(' ')}]`);
  if (!verdict.pass) console.log(`      ✗ ${verdict.problems.join(' · ')}\n      reply: ${seen.reply.replace(/\s+/g, ' ').slice(0, 240)}`);
}
const out = report(results, 'In-house baseline', { mainModel: config.model, liteModel: lite?.model ?? null, litePriceAssumed: Boolean(lite), source: 'measured: real model calls with the production model settings, keys injected at run time by `railway run --service Qodo` (nothing stored on this machine); invented team, real read-only dashboards' });
if (args.out) fs.writeFileSync(path.resolve(String(args.out)), `${JSON.stringify(out, null, 1)}\n`);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.exit(0);
