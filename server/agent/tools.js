/**
 * The Qodo agent's tools — the workspace MCP's tools, run as the person asking.
 *
 * The MCP endpoint (server/routes/mcp.js) runs every call as one service
 * account. The agent instead runs the same tools with the *signed-in person*
 * as the context user, so each tool's own permission checks (task visibility,
 * project access, HR access, the route guards behind qodo_get) answer for that
 * person. An employee gets exactly what their permissions open; an admin gets
 * everything.
 *
 * Added on top:
 * - the Insights Hub / Mobde3 / BiBo gateway tools — for admins only, because
 *   the gateway reaches those apps with one shared service token, not as the
 *   person;
 * - Qodo Chat tools (./chatTools.js);
 * - the daily check-in tools (./checkinTools.js) — the person's own day plan,
 *   and the team's day for managers.
 *
 * Tools marked `write` never run straight from the model: the graph pauses for
 * the person's confirmation first (see ./graph.js).
 */

import { tool } from '@langchain/core/tools';
import { QODO_MCP } from '../routes/mcp.js';
import { gatewayTools } from '../mcpGateway.js';
import { chatTools } from './chatTools.js';
import { checkinTools } from './checkinTools.js';
import { peopleTools } from './people.js';

/** Everything that changes data or reaches another person. */
export const WRITE_TOOLS = new Set(['create_task', 'chat_send_message', 'pulse_create_draft', 'insights_refresh_data']);

/** Tool output the model reads: compact, and never more than this many characters. */
const MAX_RESULT_CHARS = 24_000;

function serialise(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n…[truncated — ask for a narrower slice: path / offset / limit / filters]`;
}

/** MCP tool results are `{ content: [{ type:'text', text }] }` or plain values. */
function unwrap(output) {
  if (output && Array.isArray(output.content)) {
    return output.content
      .map((part) => (part.type === 'text' ? part.text : part.type === 'image' ? '[image]' : `[${part.type}]`))
      .join('\n');
  }
  return output;
}

/**
 * The person's tool definitions, plain (name, description, inputSchema, run,
 * write). `ctx` is `{ user, app }` — the same context the MCP handler builds.
 */
export async function toolDefinitionsFor(user, { chat } = {}) {
  const local = QODO_MCP.tools;
  const definitions = [...local];
  if (user.role === 'admin') {
    definitions.push(...(await gatewayTools(local.map((t) => t.name)).catch(() => [])));
  }
  definitions.push(...chatTools(chat));
  definitions.push(...checkinTools());
  definitions.push(...peopleTools());
  return definitions.map((definition) => ({ ...definition, write: definition.write === true || WRITE_TOOLS.has(definition.name) }));
}

/**
 * LangChain tools bound to one request. Errors come back to the model as a
 * value it can act on ("not allowed", "not found"), never as a crash.
 */
export function bindTools(definitions, ctx, { onCall } = {}) {
  return definitions.map((definition) =>
    tool(
      async (args, runConfig) => {
        const started = Date.now();
        const toolCallId = runConfig?.toolCall?.id;
        let input = args ?? {};
        // Idempotent writes: a run that re-executes after a crash or a resume
        // finds the task it already created instead of making a second one.
        const threadId = runConfig?.configurable?.thread_id ?? 'none';
        if (definition.name === 'create_task' && toolCallId && !input.externalRef) {
          input = { ...input, externalRef: `qodo-agent:${threadId}:${toolCallId}`.slice(0, 160) };
        }
        try {
          const output = unwrap(await definition.run(input, { ...ctx, toolCallId }));
          const text = serialise(output);
          // Every call is logged — name, time, size, and the error the model saw —
          // so a tool that fails in production is visible, not guessed at.
          const failed = typeof output === 'object' && output && (output.error || output.isError);
          const line = { tool: definition.name, user: ctx.user?.id, ms: Date.now() - started, chars: text.length, args: JSON.stringify(args ?? {}).slice(0, 200) };
          if (failed) console.warn('[agent-tool] error', JSON.stringify({ ...line, error: String(output.error?.message ?? output.error ?? 'isError').slice(0, 300) }));
          else console.log('[agent-tool] ok', JSON.stringify(line));
          onCall?.({ name: definition.name, ok: !failed, ms: Date.now() - started });
          return text;
        } catch (error) {
          console.warn('[agent-tool] threw', JSON.stringify({ tool: definition.name, user: ctx.user?.id, ms: Date.now() - started, args: JSON.stringify(args ?? {}).slice(0, 200), error: String(error?.message ?? error).slice(0, 300) }));
          onCall?.({ name: definition.name, ok: false, ms: Date.now() - started, error: error?.message });
          return serialise({ error: error?.message || 'tool_failed' });
        }
      },
      {
        name: definition.name,
        description: String(definition.description || definition.title || definition.name).slice(0, 1024),
        schema: definition.inputSchema ?? { type: 'object', properties: {} },
      }
    )
  );
}
