#!/usr/bin/env node
/**
 * One scheduled report, end to end on the real model: a schedule is set the way
 * the agent sets it, its time comes, Mosaed runs in the background (read-only)
 * and the message it would send is printed instead of sent.
 *
 *   railway run --service Qodo -- node scripts/try-scheduled-report.mjs ["تقرير المبيعات النهارده"]
 *
 * With GOTENBERG_URL set (e.g. a local `docker run -p 3555:3000 gotenberg/gotenberg:8`),
 * a request that asks for «صورة» or «PDF» writes the file it would attach next to the store.
 *
 * Kept from the environment: the model key and settings, and the read-only
 * dashboard gateway (Insights, BiBo, Pulse). Every database, Odoo and chat
 * link is dropped first, so nothing is written anywhere but a throwaway store.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const keep = new Set([
  'AGENT_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AGENT_PROVIDER', 'AGENT_MODEL', 'AGENT_REASONING_EFFORT', 'AGENT_BASE_URL',
  'INSIGHTS_HUB_URL', 'INSIGHTS_MCP_TOKEN', 'INSIGHTS_MCP_URL', 'BIBO_MCP_TOKEN', 'BIBO_MCP_URL', 'PULSE_MCP_TOKEN', 'PULSE_MCP_URL',
  'GOTENBERG_URL', 'PATH', 'HOME', 'TMPDIR', 'NODE_OPTIONS',
]);
for (const key of Object.keys(process.env)) if (!keep.has(key)) delete process.env[key];
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-schedule-try-'));
process.env.DIGEST_TIMEZONE = 'Africa/Cairo';

const store = await import('../server/store.js');
const { seed } = await import('../server/seed.js');
const { MemorySaver } = await import('@langchain/langgraph');
const { buildChatGraph, createScheduledReportRunner } = await import('../server/agent/chatAgent.js');
const { scheduleTools, createScheduleEngine, SCHEDULES } = await import('../server/agent/schedules.js');
const { agentConfig } = await import('../server/agent/model.js');

if (!agentConfig().enabled) {
  console.error('No model key in the environment. Run it under `railway run --service Qodo`.');
  process.exit(2);
}

Object.assign(process.env, { ADMIN_EMAIL: 'owner@try.test', ADMIN_PASSWORD: crypto.randomBytes(12).toString('hex'), ADMIN_NAME: 'Owner' });
await seed();
const owner = await store.findOne('users', (user) => user.email === 'owner@try.test');

const request = process.argv[2] || 'تقرير المبيعات النهارده: التحصيل والأوردرات مقابل التارجت';
const [create] = scheduleTools();
const set = await create.run({ kind: 'report', text: request, repeat: { every: 'day', time: '11:00' } }, { user: owner });
console.log('set:', set);

// Its time has come.
await store.getStore().then((s) => s.update(SCHEDULES, set.id, { nextAt: new Date(Date.now() - 1000).toISOString() }));

const fakeChat = { db: {}, service: { people: async () => new Map(), sendMessage: async () => ({ id: 'x' }) }, realtime: { publish() {} } };
const checkpointer = new MemorySaver();
const called = [];
const runReport = createScheduledReportRunner({
  chat: fakeChat,
  graphFactory: (user, now, options) => buildChatGraph({ user, now, ...options, chat: fakeChat, checkpointer, observe: { onCall: (call) => called.push(`${call.name}${call.ok ? '' : ' ✗'}`) } }),
});
const started = Date.now();
const engine = createScheduleEngine({
  deps: {
    runReport,
    deliver: async (_user, body, meta, files = []) => {
      for (const file of files) {
        const where = path.join(process.env.DATA_DIR, file.name);
        fs.writeFileSync(where, file.bytes);
        console.log(`file: ${where} (${Math.round(file.bytes.length / 1024)} KB)`);
      }
      console.log('\n──── the message Mosaed sends ────\n');
      console.log(body);
      if (meta.blocks?.length) console.log('\nblocks:', JSON.stringify(meta.blocks, null, 1).slice(0, 2500));
    },
  },
});
console.log('tick:', await engine.tick(), `in ${((Date.now() - started) / 1000).toFixed(1)} s`);
console.log('tools called:', called.join(', ') || 'none');
const after = await store.findOne(SCHEDULES, (item) => item.id === set.id);
console.log('next:', after.nextLocal, '— status:', after.lastStatus);
