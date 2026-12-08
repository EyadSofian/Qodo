#!/usr/bin/env node
/**
 * Evaluate the lite path (AGENT_LITE_MODEL) on real model calls, against an
 * invented team in a throwaway store — no workspace data, nothing executed
 * (writes stop at the «موافق» step). See server/agent/liteEval.js.
 *
 *   railway run --service Qodo -- node scripts/eval-lite.mjs [--model=gpt-5-mini] [--full]
 *
 * Only the model key and settings are taken from the environment; every
 * database, Odoo, dashboard and chat link is dropped before anything loads.
 * --full runs the same questions with the lite path off, for comparison.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')).map(([key, value]) => [key, value ?? true]));
const keep = new Set(['AGENT_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AGENT_PROVIDER', 'AGENT_MODEL', 'AGENT_REASONING_EFFORT', 'AGENT_BASE_URL', 'AGENT_LITE_REASONING_EFFORT', 'PATH', 'HOME', 'TMPDIR', 'NODE_OPTIONS']);
for (const key of Object.keys(process.env)) if (!keep.has(key)) delete process.env[key];
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-lite-eval-'));
process.env.AGENT_LITE_MODEL = args.full ? '' : String(args.model || 'gpt-5-mini');
process.env.DIGEST_TIMEZONE = 'Africa/Cairo';

const store = await import('../server/store.js');
const { seed } = await import('../server/seed.js');
const { MemorySaver } = await import('@langchain/langgraph');
const { createChatAgentHandler, buildChatGraph } = await import('../server/agent/chatAgent.js');
const { dayId, ensureDay, mutate, nowClock } = await import('../server/agent/checkins.js');
const { liteQuestions, scoreLite, shift } = await import('../server/agent/liteEval.js');
const { usageOf } = await import('../server/agent/usage.js');
const { agentConfig } = await import('../server/agent/model.js');

if (!agentConfig().enabled) {
  console.error('No model key in the environment (AGENT_API_KEY). Run it under `railway run --service Qodo`.');
  process.exit(2);
}

/* ── an invented team ─────────────────────────────────────────── */
Object.assign(process.env, { ADMIN_EMAIL: 'owner@eval.test', ADMIN_PASSWORD: crypto.randomBytes(12).toString('hex'), ADMIN_NAME: 'Owner' });
await seed();
const org = (await store.findOne('users', (user) => user.email === 'owner@eval.test')).organizationId;
const person = (key, name, role, title) => store.create('users', { email: `${key}@eval.test`, name, role, department: 'it', title, status: 'active', organizationId: org });
const team = {
  hany: await person('hany', 'هاني سمير', 'manager', 'Engineering Manager'),
  sara: await person('sara', 'سارة عادل', 'member', 'Flutter Developer'),
  omar: await person('omar', 'عمر حسن', 'member', 'Backend Developer'),
  maiA: await person('mai.ahmed', 'مي أحمد', 'member', 'QA Engineer'),
  maiH: await person('mai.hassan', 'مي حسن', 'member', 'UI Designer'),
};
const today = nowClock().day;
for (const [title, due, stage] of [['مراجعة تقرير أخطاء تطبيق الحجوزات', shift(today, -2), 'pending'], ['شاشة الدفع في تطبيق الحجوزات', today, 'in_progress']]) {
  await store.create('tasks', { title, department: 'it', assigneeIds: [team.sara.id], organizationId: org, stage, dueDate: due, createdBy: team.hany.id, priority: 'normal' });
}

/* ── the run ──────────────────────────────────────────────────── */
const fakeChat = { db: {}, service: { people: async () => new Map(), sendMessage: async () => ({ id: 'x' }) }, realtime: { publish() {} } };
const checkpointer = new MemorySaver();
const config = agentConfig();
const prices = {
  [config.model]: { input: 2, cached: 0.2, output: 12 },
  'gpt-5-mini': { input: 0.25, cached: 0.025, output: 2 },
  'gpt-5-nano': { input: 0.05, cached: 0.005, output: 0.4 },
};

let seen;
let lastGraph;
const handler = createChatAgentHandler({
  chat: fakeChat,
  log: { log() {}, warn: (...line) => console.warn('  [warn]', ...line) },
  graphFactory: async (user, now, { lite }) => {
    seen.path = lite ? 'lite' : 'full';
    lastGraph = await buildChatGraph({
      user,
      now,
      lite,
      chat: fakeChat,
      checkpointer,
      log: { log() {}, warn() {} },
      observe: {
        onCall: (call) => seen.ran.push(call.name),
        onModel: (message, model) => {
          const usage = usageOf(message);
          seen.calls += 1;
          seen.model = model;
          for (const key of ['input', 'cached', 'output']) seen.tokens[key] += usage[key];
        },
      },
    });
    return lastGraph;
  },
});

const results = [];
console.log(`Lite path: ${process.env.AGENT_LITE_MODEL || '(off — every turn on the full model)'}  ·  full model: ${config.model}  ·  ${today}\n`);
for (const question of liteQuestions(today)) {
  const user = team[question.as];
  if (question.checkin) {
    // Today's check-in asked them for their plan (or their update), as the morning/evening message would.
    const { created } = await ensureDay(user, today, { state: question.checkin });
    if (!created) await mutate(dayId(user.id, today), () => ({ state: question.checkin }));
  }
  seen = { path: 'quick', ran: [], proposed: [], reply: '', calls: 0, tokens: { input: 0, cached: 0, output: 0 }, model: null };
  const conversationId = crypto.randomUUID();
  const started = Date.now();
  try {
    const out = await handler.turn(user, question.ask, { conversationId });
    seen.reply = out.text ?? '';
    if (seen.calls === 0) seen.path = 'quick';
    const state = await lastGraph?.getState({ configurable: { thread_id: `${user.id}:chat:c:${conversationId}` } });
    const interrupt = state?.tasks?.flatMap((task) => task.interrupts ?? [])[0];
    seen.proposed = interrupt?.value?.actions ?? [];
  } catch (error) {
    seen.failure = error?.message ?? String(error);
  }
  const verdict = scoreLite(question, seen);
  const price = prices[seen.model] ?? null;
  const cost = price ? ((seen.tokens.input - seen.tokens.cached) * price.input + seen.tokens.cached * price.cached + seen.tokens.output * price.output) / 1e6 : 0;
  results.push({ ...question, seen, verdict, cost, ms: Date.now() - started });
  console.log(`${verdict.pass ? 'PASS' : 'FAIL'}  ${question.id.padEnd(26)} ${seen.path.padEnd(5)} ${String(seen.calls).padStart(2)} calls  ${String(seen.tokens.input).padStart(6)} in (${seen.tokens.cached} cached) ${String(seen.tokens.output).padStart(5)} out  $${cost.toFixed(4)}  ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (seen.proposed.length) console.log(`      proposed: ${seen.proposed.map((call) => `${call.name} ${JSON.stringify(call.args)}`).join(' | ').slice(0, 300)}`);
  if (!verdict.pass) console.log(`      ✗ ${verdict.problems.join(' · ')}\n      reply: ${seen.reply.replace(/\s+/g, ' ').slice(0, 260)}`);
}

const passed = results.filter((result) => result.verdict.pass).length;
const byPath = (name) => results.filter((result) => result.seen.path === name);
const average = (list, pick) => (list.length ? list.reduce((sum, result) => sum + pick(result), 0) / list.length : 0);
console.log(`\nScore: ${passed}/${results.length} (${Math.round((passed / results.length) * 100)}%)`);
for (const name of ['quick', 'lite', 'full']) {
  const list = byPath(name);
  if (list.length) console.log(`  ${name.padEnd(5)} ${list.length} turns · avg ${Math.round(average(list, (r) => r.seen.tokens.input))} in / ${Math.round(average(list, (r) => r.seen.tokens.output))} out tokens · avg $${average(list, (r) => r.cost).toFixed(4)} · avg ${(average(list, (r) => r.ms) / 1000).toFixed(1)}s`);
}
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.exit(passed === results.length ? 0 : 1);
