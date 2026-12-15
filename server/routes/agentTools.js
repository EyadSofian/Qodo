/**
 * /api/agent-tools — Mosaed's tools, for Mosaed's brain when it runs on
 * Wakeelk (MOSAED_BACKEND=wakeelk).
 *
 * Every tool still runs here, in Qodo, as the employee who asked — the same
 * definitions the in-house agent binds (toolDefinitionsFor), the same
 * permission checks inside each tool and behind each route, the same
 * department filter on the dashboards, the same output the model reads
 * (runToolCall: error values with a fallback hint, 24 000-character cap,
 * idempotent create_task, one log line per call). Nothing about what a person
 * may read or do is decided on Wakeelk.
 *
 * Who is asking comes only from the per-turn credential
 * (server/agent/wakeelk/credential.js) in the `X-Qodo-User-Token` header (or
 * `Authorization: Bearer`), which Wakeelk forwards and the model never sees.
 * The credential's scope narrows the list: `lite` → the lite path's tools,
 * `read` → no writes (scheduled reports).
 *
 *   POST /api/agent-tools/mcp              MCP (Streamable HTTP, JSON): the workspace tools
 *   POST /api/agent-tools/mcp/dashboards   MCP: the Insights Hub / Mobde3 / BiBo tools this person may use
 *   GET  /api/agent-tools/tools            the person's tools as JSON (name, description, inputSchema, write, set)
 *   POST /api/agent-tools/call/:name       one tool for an HTTP tool: body = the arguments → { result }
 *
 * Two MCP endpoints because a Wakeelk MCP tool allows at most 50 names and an
 * owner has ~60 tools in all.
 */

import express, { Router } from 'express';
import crypto from 'node:crypto';
import { findOne } from '../store.js';
import { hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { mcpHandler } from '../mcp.js';
import { gatewayTools } from '../mcpGateway.js';
import { QODO_MCP } from './mcp.js';
import { runToolCall, toolDefinitionsFor } from '../agent/tools.js';
import { LITE_TOOLS } from '../agent/chatAgent.js';
import { CREDENTIAL_HEADER, credentialsConfigured, verifyToolCredential } from '../agent/wakeelk/credential.js';
import { noteWrite, outboxFor } from '../agent/wakeelk/outbox.js';
import { entryOf, renamer } from '../agent/wakeelk/names.js';
import { WORKSPACE_TOOLS } from '../agent/wakeelk/spec.js';

/** The credential from either header. */
function credentialOf(req) {
  return req.get(CREDENTIAL_HEADER) || req.get('authorization') || '';
}

/** Names of the dashboard tools (upstream MCP servers), from the gateway's 5-minute cache. */
async function dashboardNames() {
  const tools = await gatewayTools(QODO_MCP.tools.map((tool) => tool.name)).catch(() => []);
  return new Set(tools.map((tool) => tool.name));
}

/** The tools this credential's person may call, as plain definitions with `set`. */
export async function toolsForCredential(user, credential, { chat, set = null } = {}) {
  const [all, dashboards] = await Promise.all([toolDefinitionsFor(user, { chat }), dashboardNames()]);
  return all
    .map((definition) => ({ ...definition, set: dashboards.has(definition.name) ? 'dashboards' : 'workspace' }))
    .filter((definition) => credential.scope !== 'lite' || LITE_TOOLS.has(definition.name))
    .filter((definition) => credential.scope !== 'read' || !definition.write)
    .filter((definition) => !set || definition.set === set);
}

/** Per-turn cache: the gateway and the definitions are built once per turn, not once per call. */
const perTurn = new Map(); // `${jti}:${set}` → { until, promise }

function cachedTools(user, credential, options) {
  const key = `${credential.jti}:${options.set ?? '*'}`;
  const now = Date.now();
  for (const [name, entry] of perTurn) if (entry.until <= now) perTurn.delete(name);
  let entry = perTurn.get(key);
  if (!entry) {
    entry = { until: now + 5 * 60_000, promise: toolsForCredential(user, credential, options) };
    perTurn.set(key, entry);
    entry.promise.catch(() => perTurn.delete(key));
  }
  return entry.promise;
}

/** The workspace account behind a credential, if it may still use Mosaed. */
async function userOf(credential) {
  const user = await findOne('users', (candidate) => String(candidate.id) === credential.userId);
  if (!user || String(user.email || '').toLowerCase() !== credential.email) return null;
  if (!isActiveUser(user) || hrWorkspaceOnly(user)) return null;
  return user;
}

/** An idempotency id for create_task from Wakeelk: one per turn and arguments. */
function callIdFor(credential, name, args) {
  return crypto.createHash('sha256').update(`${credential.jti}:${name}:${JSON.stringify(args ?? {})}`).digest('base64url').slice(0, 24);
}

/** The MCP spec for one set of tools, run as the credential's person. */
function mcpSpec(set, getChat) {
  return {
    name: set === 'dashboards' ? 'mosaed-dashboards' : 'mosaed-workspace',
    version: '1.0.0',
    instructions: set === 'dashboards'
      ? 'Engosoft dashboards (Insights Hub, Mobde3, BiBo) as the person asking may read them.'
      : 'The Engosoft workspace (Qodo) as the person asking: tasks, people, HR, KPI, projects, chat, check-ins, reminders and schedules.',
    enabled: async () => credentialsConfigured(),
    authenticate: async (req) => {
      const credential = await verifyToolCredential(credentialOf(req));
      if (!credential) return null;
      req.mosaedCredential = credential;
      return { id: `mosaed:${credential.jti}`, credential };
    },
    listTools: async (ctx) => {
      const tools = await cachedTools(ctx.user, ctx.credential, { chat: getChat(), set });
      // Wakeelk shows the model `<entry>_<tool>` (ADR-109): tool names inside results (a failing tool's
      // `next:` hint, a description of another tool) are written the same way (server/agent/wakeelk/names.js).
      const dashboards = await dashboardNames();
      const rename = renamer(new Map([...WORKSPACE_TOOLS, ...dashboards].map((name) => [name, entryOf(name, dashboards)])));
      return tools.map((definition) => ({
        name: definition.name,
        title: definition.title ?? definition.name,
        description: String(definition.description || definition.title || definition.name).slice(0, 1024),
        inputSchema: definition.inputSchema ?? { type: 'object', properties: {} },
        annotations: definition.write ? { readOnlyHint: false, destructiveHint: false, openWorldHint: false } : { readOnlyHint: true, openWorldHint: false },
        run: (args, runCtx) => {
          if (definition.write) noteWrite(ctx.credential.jti);
          return runToolCall(definition, args, runCtx, {
            threadId: `wakeelk:${ctx.credential.conversationId ?? 'none'}`,
            toolCallId: callIdFor(ctx.credential, definition.name, args),
          }).then(rename);
        },
      }));
    },
  };
}

async function contextFor(req) {
  const credential = req.mosaedCredential;
  const user = credential ? await userOf(credential) : null;
  if (!user) return { status: 403, error: 'This person cannot use Mosaed.' };
  return { user, app: req.app, credential, outbox: outboxFor(credential.jti), via: 'wakeelk' };
}

export function createAgentToolsRouter({ getChat = () => null } = {}) {
  const router = Router();
  router.use(express.json({ limit: '256kb' }));
  router.all('/mcp', mcpHandler(mcpSpec('workspace', getChat), contextFor));
  router.all('/mcp/dashboards', mcpHandler(mcpSpec('dashboards', getChat), contextFor));

  /** The plain-HTTP form, for a Wakeelk `http` tool. */
  async function authed(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (!credentialsConfigured()) {
      res.status(503).json({ error: 'not_configured' });
      return null;
    }
    const credential = await verifyToolCredential(credentialOf(req));
    if (!credential) {
      res.status(401).json({ error: 'unauthorized' });
      return null;
    }
    const user = await userOf(credential);
    if (!user) {
      res.status(403).json({ error: 'forbidden' });
      return null;
    }
    return { credential, user };
  }

  router.get('/tools', async (req, res) => {
    const who = await authed(req, res);
    if (!who) return;
    const tools = await cachedTools(who.user, who.credential, { chat: getChat() });
    res.json({ tools: tools.map(({ name, description, inputSchema, write, set }) => ({ name, description, inputSchema, write: Boolean(write), set })) });
  });

  router.post('/call/:name', async (req, res) => {
    const who = await authed(req, res);
    if (!who) return;
    const tools = await cachedTools(who.user, who.credential, { chat: getChat() });
    const definition = tools.find((candidate) => candidate.name === req.params.name);
    // Not offered to this person (or not in this turn's scope) reads the same as unknown.
    if (!definition) return res.status(404).json({ error: 'unknown_tool' });
    const args = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (definition.write) noteWrite(who.credential.jti);
    const result = await runToolCall(definition, args, { user: who.user, app: req.app, outbox: outboxFor(who.credential.jti), via: 'wakeelk' }, {
      threadId: `wakeelk:${who.credential.conversationId ?? 'none'}`,
      toolCallId: callIdFor(who.credential, definition.name, args),
    });
    res.json({ result });
  });
  return router;
}
