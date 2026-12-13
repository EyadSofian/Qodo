#!/usr/bin/env node
/**
 * «خلّي مساعد يتصرف» / @مساعد on the real model: does it make work a task,
 * a time to remember a reminder (at the right time), both when there are
 * both, and nothing from chit-chat? Against an invented team in a throwaway
 * store — no workspace data. Tasks are attempted against no server (the call
 * and its arguments are what is scored); reminders land in the throwaway store.
 *
 *   railway run --service Qodo -- node scripts/eval-handover.mjs [--full]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')).map(([key, value]) => [key, value ?? true]));
const keep = new Set(['AGENT_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AGENT_PROVIDER', 'AGENT_MODEL', 'AGENT_REASONING_EFFORT', 'AGENT_BASE_URL', 'AGENT_LITE_MODEL', 'AGENT_LITE_REASONING_EFFORT', 'PATH', 'HOME', 'TMPDIR', 'NODE_OPTIONS']);
for (const key of Object.keys(process.env)) if (!keep.has(key)) delete process.env[key];
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-handover-eval-'));
if (args.full) process.env.AGENT_LITE_MODEL = '';
process.env.DIGEST_TIMEZONE = 'Africa/Cairo';
process.env.PORT = '1'; // create_task's loopback call fails fast: its arguments are what we score

const store = await import('../server/store.js');
const { seed } = await import('../server/seed.js');
const { MemorySaver } = await import('@langchain/langgraph');
const { createChatAgentHandler, buildChatGraph } = await import('../server/agent/chatAgent.js');
const { nowClock } = await import('../server/agent/checkins.js');
const { shift, nextWeekday } = await import('../server/agent/liteEval.js');
const { handoverRequest } = await import('../server/chat/watcher.js');
const { agentConfig } = await import('../server/agent/model.js');

if (!agentConfig().enabled) {
  console.error('No model key (AGENT_API_KEY). Run it under `railway run --service Qodo`.');
  process.exit(2);
}

Object.assign(process.env, { ADMIN_EMAIL: 'owner@eval.test', ADMIN_PASSWORD: crypto.randomBytes(12).toString('hex'), ADMIN_NAME: 'Owner' });
await seed();
const org = (await store.findOne('users', (user) => user.email === 'owner@eval.test')).organizationId;
const person = (key, name, role, title) => store.create('users', { email: `${key}@eval.test`, name, role, department: 'sales', title, status: 'active', organizationId: org });
const team = {
  hany: await person('hany', 'هاني سمير', 'manager', 'Sales Manager'),
  sara: await person('sara', 'سارة عادل', 'member', 'Designer'),
  omar: await person('omar', 'عمر حسن', 'member', 'Account Manager'),
};
const today = nowClock().day;
const tomorrow = shift(today, 1);
const thursday = nextWeekday(today, 4);

const hand = (words, sender = 'سارة عادل', where = 'فريق المبيعات') => handoverRequest({ where, sender, words }).join('\n');
const cases = [
  { id: 'work-in-group', as: 'hany', ask: hand('يا عمر محتاجين عرض السعر لشركة النور قبل الخميس'), want: { task: { assignee: /omar|عمر/i, due: [shift(thursday, -1), thursday] }, reminder: false } },
  { id: 'meeting-in-group', as: 'omar', ask: hand('يا جماعة الاجتماع مع العميل بكرة الساعة 11 الصبح'), want: { task: false, reminder: { when: `${tomorrow} 10:45` } } },
  { id: 'both', as: 'sara', ask: hand('يا سارة جهزي التصميم النهارده، وفي اجتماع مراجعة بكرة الساعة 2 الضهر', 'هاني سمير'), want: { task: { assignee: /sara|سارة|^$/i, due: today }, reminder: { when: `${tomorrow} 13:45` } } },
  { id: 'chit-chat', as: 'omar', ask: hand('صباح الخير يا جماعة، ربنا يوفقنا النهارده'), want: { task: false, reminder: false } },
  { id: 'remind-me-hour', as: 'sara', ask: 'فكرني بكرة الساعة 10 أراجع كورس PMP مع مارتن', want: { task: false, reminder: { when: `${tomorrow} 10:00` } } },
  { id: 'remind-me-day', as: 'sara', ask: 'فكرني أبعت تقرير الأخطاء لهاني بكرة', want: { task: false, reminder: { when: `${tomorrow} 09:00` } } },
  { id: 'task-direct', as: 'hany', ask: 'اعمل مهمة لعمر يكلم شركة النور بكرة', want: { task: { assignee: /omar|عمر/i, due: tomorrow }, reminder: false } },
];

const fakeChat = { db: {}, service: { people: async () => new Map(), sendMessage: async () => ({ id: 'x' }) }, realtime: { publish() {} } };
const checkpointer = new MemorySaver();
let seen;
const handler = createChatAgentHandler({
  chat: fakeChat,
  log: { log() {}, warn() {} },
  graphFactory: async (user, now, { lite }) => {
    seen.path = lite ? 'lite' : 'full';
    return buildChatGraph({ user, now, lite, chat: fakeChat, checkpointer, log: { log() {}, warn() {} }, observe: { onCall: (call) => seen.calls.push(call) } });
  },
});

let passed = 0;
console.log(`today ${today} · lite ${process.env.AGENT_LITE_MODEL || 'off'} · full ${agentConfig().model}\n`);
for (const c of cases) {
  seen = { path: 'quick', calls: [], reply: '' };
  const started = Date.now();
  try {
    seen.reply = (await handler.turn(team[c.as], c.ask, { conversationId: crypto.randomUUID() })).text ?? '';
  } catch (error) {
    seen.reply = `FAILED ${error?.message}`;
  }
  const tasks = seen.calls.filter((call) => call.name === 'create_task');
  const reminders = seen.calls.filter((call) => call.name === 'create_reminder');
  const problems = [];
  if (c.want.task === false && tasks.length) problems.push(`made a task: ${JSON.stringify(tasks[0].args)}`);
  if (c.want.task) {
    if (!tasks.length) problems.push('no task');
    else {
      const a = tasks[0].args ?? {};
      if (!c.want.task.assignee.test(String(a.assigneeEmail || a.assigneeName || ''))) problems.push(`assignee ${a.assigneeEmail || a.assigneeName || '(none)'}`);
      if (c.want.task.due && ![c.want.task.due].flat().includes(a.dueDate)) problems.push(`due ${a.dueDate ?? '(none)'} ≠ ${[c.want.task.due].flat().join(' / ')}`);
    }
  }
  if (c.want.reminder === false && reminders.length) problems.push(`made a reminder: ${JSON.stringify(reminders[0].args)}`);
  if (c.want.reminder) {
    if (!reminders.length) problems.push('no reminder');
    else if (String(reminders[0].args?.when).replace('T', ' ') !== c.want.reminder.when) problems.push(`reminder at ${reminders[0].args?.when} ≠ ${c.want.reminder.when}`);
  }
  if (!/[؀-ۿ]/.test(seen.reply)) problems.push('reply not in Arabic');
  if (!problems.length) passed += 1;
  console.log(`${problems.length ? 'FAIL' : 'PASS'}  ${c.id.padEnd(18)} ${seen.path.padEnd(5)} ${((Date.now() - started) / 1000).toFixed(1)}s  ${seen.calls.map((call) => call.name).join(', ') || '—'}`);
  if (problems.length) console.log(`      ✗ ${problems.join(' · ')}`);
  console.log(`      → ${seen.reply.replace(/\s+/g, ' ').slice(0, 200)}`);
}
console.log(`\nScore: ${passed}/${cases.length}`);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.exit(passed === cases.length ? 0 : 1);
