#!/usr/bin/env node
/**
 * Mosaed's Wakeelk agents: build the specs from this repo, check them, and
 * push them to Wakeelk.
 *
 *   node scripts/wakeelk-mosaed.mjs build
 *     → wakeelk/mosaed.agent.json and wakeelk/mosaed-lite.agent.json, from
 *       server/agent/prompt.js, server/agent/chatAgent.js, the tool list and
 *       wakeelk/gateway-tools.pinned.json. Commit them with the change that
 *       moved them (a test fails when they are stale).
 *
 *   node scripts/wakeelk-mosaed.mjs validate --wakeel=/path/to/wakeel [--contracts=/path/to/a/newer/wakeel/checkout]
 *     → checks both against Wakeelk's own AgentSpec schema (zod and tsx from --wakeel's node_modules).
 *
 *   railway run --service Qodo -- node scripts/wakeelk-mosaed.mjs apply [--publish] [--dry-run]
 *     → saves each spec as its agent's draft (PUT …/bots/:botId/agent with
 *       If-Match) and, with --publish, publishes it (label = this commit).
 *       Needs WAKEELK_API_URL (…/v1), WAKEELK_API_TOKEN, WAKEELK_WORKSPACE_ID,
 *       WAKEELK_MOSAED_BOT_ID, WAKEELK_MOSAED_LITE_BOT_ID; the MCP address
 *       comes from PUBLIC_URL (the workspace's own https address).
 *       Never prints a token.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [command = 'build', ...rest] = process.argv.slice(2);
const args = Object.fromEntries(rest.map((arg) => arg.replace(/^--/, '').split('=')).map(([key, ...value]) => [key, value.length ? value.join('=') : true]));
const FILES = { main: path.join(ROOT, 'wakeelk/mosaed.agent.json'), lite: path.join(ROOT, 'wakeelk/mosaed-lite.agent.json') };

// The committed specs name the production workspace; `build` needs no secrets.
const QODO_URL = String(args.qodo || process.env.MOSAED_QODO_URL || process.env.PUBLIC_URL || 'https://qodo-production.up.railway.app').replace(/\/+$/, '');

export async function buildAll() {
  process.env.DATA_DIR ||= fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'qodo-wakeelk-spec-'));
  const { buildSpecs } = await import('../server/agent/wakeelk/spec.js');
  const { toolDefinitionsFor } = await import('../server/agent/tools.js');
  // The workspace tools exactly as /api/agent-tools/mcp lists them to an owner (with Qodo Chat connected).
  const owner = { id: 'spec-owner', role: 'admin', department: 'general', email: 'spec-owner@qodo.local' };
  const workspace = (await toolDefinitionsFor(owner, { chat: { db: {}, service: {} } })).map((tool) => ({
    name: tool.name,
    title: tool.title ?? tool.name,
    description: String(tool.description || tool.title || tool.name).slice(0, 1024),
    inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
  }));
  const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, 'wakeelk/gateway-tools.pinned.json'), 'utf8'));
  const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, 'wakeelk/eval/cases.json'), 'utf8'));
  const tests = cases.filter((item) => item.route !== 'quick').map((item) => ({ input: [].concat(item.ask).at(-1), expect: item.expect, lite: item.route === 'lite' }));
  const { main, lite } = buildSpecs({ qodoUrl: QODO_URL, workspace, pinned, tests });
  return { main, lite };
}

const serialise = (spec) => `${JSON.stringify(spec, null, 2)}\n`;

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (!isMain) {
  // Imported (by a test): only buildAll.
} else if (command === 'build') {
  const specs = await buildAll();
  for (const [tier, spec] of Object.entries(specs)) {
    fs.writeFileSync(FILES[tier], serialise(spec));
    console.log(`${path.relative(ROOT, FILES[tier])}: ${spec.instructions.length} characters of instructions, ${spec.tools.reduce((n, tool) => n + (tool.allow?.length ?? 1), 0)} tools (${spec.tools.map((tool) => tool.name).join(', ')}), ${spec.model.id}`);
  }
} else if (command === 'validate') {
  // Wakeelk's own AgentSpec (zod), from a Wakeelk checkout: the contract files and its zod, in a scratch folder.
  const wakeel = String(args.wakeel || '');
  const contracts = path.join(String(args.contracts || wakeel), 'packages/contracts/src');
  const zod = fs.existsSync(path.join(wakeel, 'node_modules/.pnpm')) ? fs.readdirSync(path.join(wakeel, 'node_modules/.pnpm')).find((name) => /^zod@4/.test(name)) : null;
  const tsx = String(args.tsx || path.join(wakeel, 'node_modules/.bin/tsx'));
  if (!fs.existsSync(path.join(contracts, 'agent-spec.ts')) || !zod || !fs.existsSync(tsx)) {
    console.error('Give --wakeel=<a Wakeelk checkout with node_modules> (and --tsx=<its tsx> if the checkout is a worktree without node_modules).');
    process.exit(2);
  }
  const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'mosaed-spec-check-'));
  fs.mkdirSync(path.join(scratch, 'c'));
  fs.mkdirSync(path.join(scratch, 'node_modules'));
  fs.symlinkSync(path.join(wakeel, 'node_modules/.pnpm', zod, 'node_modules/zod'), path.join(scratch, 'node_modules/zod'));
  fs.cpSync(contracts, path.join(scratch, 'c'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'check.ts'), `import { AgentSpec } from "./c/agent-spec.ts"; import fs from "node:fs";
for (const file of ${JSON.stringify(Object.values(FILES))}) { const raw = JSON.parse(fs.readFileSync(file, "utf8")); const r = AgentSpec.safeParse(raw);
  if (!r.success) { console.error("INVALID", file, JSON.stringify(r.error.issues, null, 1)); process.exitCode = 1; continue; }
  const header = (spec) => JSON.stringify(spec.tools[0].headers ?? null);
  const pins = (spec) => (spec.tools[0].pinned ?? []).length;
  const notes = [];
  if (header(raw) !== header(r.data)) notes.push("the credential header (ADR-107) is not in this Wakeelk's schema yet");
  if (pins(raw) !== pins(r.data)) notes.push("pinned tools (ADR-109) are not in this Wakeelk's schema yet");
  console.log("valid", file.split("/").pop(), notes.length ? "— " + notes.join("; ") : ""); }`);
  execFileSync(tsx, ['check.ts'], { cwd: scratch, stdio: 'inherit' });
  fs.rmSync(scratch, { recursive: true, force: true });
} else if (command === 'apply') {
  const need = ['WAKEELK_API_URL', 'WAKEELK_API_TOKEN', 'WAKEELK_WORKSPACE_ID', 'WAKEELK_MOSAED_BOT_ID', 'WAKEELK_MOSAED_LITE_BOT_ID'];
  const missing = need.filter((name) => !process.env[name]);
  if (missing.length) {
    console.error(`Missing ${missing.join(', ')}.`);
    process.exit(2);
  }
  const base = `${process.env.WAKEELK_API_URL.replace(/\/+$/, '')}/workspaces/${encodeURIComponent(process.env.WAKEELK_WORKSPACE_ID)}`;
  const headers = { authorization: `Bearer ${process.env.WAKEELK_API_TOKEN}`, 'content-type': 'application/json', accept: 'application/json' };
  const specs = await buildAll();
  // What is committed is what goes out.
  for (const [tier, spec] of Object.entries(specs)) {
    if (fs.readFileSync(FILES[tier], 'utf8') !== serialise(spec)) {
      console.error(`${path.relative(ROOT, FILES[tier])} differs from this build (stale, or another PUBLIC_URL): run \`node scripts/wakeelk-mosaed.mjs build\` and commit first.`);
      process.exit(1);
    }
  }
  const label = (() => {
    try {
      return `qodo ${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim()}`;
    } catch {
      return 'qodo';
    }
  })();
  for (const [tier, botId] of [['main', process.env.WAKEELK_MOSAED_BOT_ID], ['lite', process.env.WAKEELK_MOSAED_LITE_BOT_ID]]) {
    const url = `${base}/bots/${encodeURIComponent(botId)}/agent`;
    const current = await fetch(url, { headers });
    if (!current.ok) throw new Error(`GET ${tier} agent → ${current.status}`);
    const draft = await current.json();
    const same = JSON.stringify(draft.spec) === JSON.stringify(specs[tier]);
    console.log(`${tier}: draft rev ${draft.rev}${same ? ' — unchanged' : ' — will update'}${draft.issues?.length ? ` · issues: ${JSON.stringify(draft.issues)}` : ''}`);
    if (args['dry-run']) continue;
    if (!same) {
      const saved = await fetch(url, { method: 'PUT', headers: { ...headers, 'if-match': current.headers.get('etag') ?? '' }, body: JSON.stringify({ spec: specs[tier] }) });
      const body = await saved.json().catch(() => ({}));
      if (!saved.ok) throw new Error(`PUT ${tier} agent → ${saved.status} ${body.code ?? ''} ${body.fix ?? ''}`);
      console.log(`${tier}: saved rev ${body.rev}`);
    }
    if (args.publish) {
      const published = await fetch(`${url}/publish`, { method: 'POST', headers, body: JSON.stringify({ label }) });
      const body = await published.json().catch(() => ({}));
      if (!published.ok) throw new Error(`publish ${tier} → ${published.status} ${body.code ?? ''}`);
      console.log(`${tier}: published v${body.number} (${label})`);
    }
  }
} else {
  console.error('Commands: build | validate --wakeel=<path> | apply [--publish] [--dry-run]');
  process.exit(2);
}
