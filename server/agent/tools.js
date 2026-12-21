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
import { RAW_RESULT } from '../mcp.js';
import { chatTools } from './chatTools.js';
import { departmentGatewayTools } from './departmentAccess.js';
import { withAssigneeNotice } from './taskNotice.js';
import { checkinTools } from './checkinTools.js';
import { crmTools } from './crmTools.js';
import { reminderTools } from './reminders.js';
import { scheduleTools } from './schedules.js';
import { reportFileTools } from './reportFile.js';
import { fixedReportTools } from './fixedReports/index.js';
import { workVideoTools } from './biboVideo.js';
import { peopleTools } from './people.js';
import { annotateToolOutput, nameDirectory, nameTools } from './names.js';
import { telegramTools } from '../telegram.js';
import { planTools } from './planTools.js';

/**
 * When a tool fails, what else answers the same question. Appended to the error
 * the model sees, so one failing source never ends the answer.
 */
const FALLBACKS = {
  insights_metrics: 'Try insights_read { surface: "overview", operation: "summary", filters: { from, to } }, or insights_get /api/overview.',
  insights_campaigns: 'Try insights_get { endpoint: "/api/campaigns", params: { from, to } } or insights_read { surface: "campaigns" }.',
  insights_creatives: 'Try insights_get { endpoint: "/api/ads", params: { from, to, grain: "ad" } } (results per ad, without images).',
  insights_read: 'Try insights_list_endpoints for that page, then insights_get on its endpoint.',
  pulse_overview: 'Try pulse_list_posts, or pulse_list_endpoints then pulse_get { endpoint: "/api/dashboard" }.',
  pulse_list_posts: 'Try pulse_overview, or pulse_get { endpoint: "/api/dashboard" }.',
  pulse_calendar: 'Try pulse_get { endpoint: "/api/calendar-posts" } (see pulse_list_endpoints).',
  bibo_team_day: 'Try bibo_find_employee then bibo_employee_day for the people you care about.',
  hr_attendance_today: 'Try qodo_get { endpoint: "/api/hr/attendance" }.',
  sales_kpi: 'Try qodo_get { endpoint: "/api/kpi/sales", params: { month } }; for the raw figures insights_get { endpoint: "/api/teams" }.',
  hr_employee_profile: 'Try qodo_get { endpoint: "/api/hr/people/search", params: { q } } to find the code first.',
  project_health: 'Try qodo_get on /api/projects.',
  list_projects: 'Try qodo_get on /api/projects.',
};

/** Everything that changes data or reaches another person. */
export const WRITE_TOOLS = new Set(['create_task', 'update_task_status', 'chat_send_message', 'pulse_create_draft', 'insights_refresh_data']);

/** Tool output the model reads: compact, and never more than this many characters. */
const MAX_RESULT_CHARS = 24_000;

function serialise(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n…[truncated — ask for a narrower slice: path / offset / limit / filters]`;
}

/** MCP tool results are `{ content: [{ type:'text', text }] }` or plain values. */
export function unwrap(output) {
  // Gateway tools (Insights Hub, Mobde3, BiBo) hand back the upstream MCP result
  // under a Symbol key. JSON.stringify drops Symbol keys, so without this every
  // gateway answer reached the model as "{}".
  if (output && typeof output === 'object' && output[RAW_RESULT]) {
    const raw = output[RAW_RESULT];
    const text = unwrap(raw);
    if (raw?.isError) return { error: typeof text === 'string' && text ? text : 'The dashboard reported an error.' };
    if ((text === '' || text === undefined) && raw?.structuredContent) return raw.structuredContent;
    return text;
  }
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
  // The dashboards behind the gateway are reached with one shared service token,
  // not as the person: admins get all of it; a sales or marketing person gets only
  // their department's screens (./departmentAccess.js), enforced in code.
  const gateway = await gatewayTools(local.map((t) => t.name)).catch(() => []);
  if (user.role === 'admin') definitions.push(...gateway);
  else definitions.push(...departmentGatewayTools(user, gateway));
  definitions.push(...chatTools(chat));
  definitions.push(...checkinTools());
  // Odoo CRM AI: the person's customers and follow-ups, answered by Odoo as them (./crmTools.js).
  definitions.push(...crmTools());
  definitions.push(...reminderTools());
  definitions.push(...scheduleTools());
  definitions.push(...reportFileTools());
  definitions.push(...fixedReportTools({ chat }));
  // BiBo is the owner's alone: so is the video of someone's day.
  if (user.role === 'admin') definitions.push(...workVideoTools({ chat }));
  definitions.push(...peopleTools());
  definitions.push(...nameTools());
  definitions.push(...telegramTools());
  // The yearly training plan, and course changes in Odoo for those allowed to make them.
  definitions.push(...planTools({ user, chat }));
  // A task created for someone else is also announced in their Qodo Assistant chat.
  return withRightNames(withAssigneeNotice(definitions, { chat, user })).map((definition) => ({ ...definition, write: definition.write === true || WRITE_TOOLS.has(definition.name) }));
}

/**
 * BiBo knows people by English names (its Arabic is a guess): every BiBo
 * answer gets each person's right Arabic and English name beside theirs
 * (./names.js), so the model never spells a name on its own.
 */
function withRightNames(definitions) {
  return definitions.map((definition) => {
    if (!definition.name.startsWith('bibo_')) return definition;
    return {
      ...definition,
      run: async (args, ctx) => {
        const output = await definition.run(args, ctx);
        try {
          const directory = await nameDirectory(ctx.user);
          return annotateToolOutput(unwrap(output), directory);
        } catch {
          return output;
        }
      },
    };
  });
}

/** How a refusal reads, in a tool's error (so the eval and the logs tell "not yours to see" from "broken"). */
const REFUSAL = /لا تملك صلاحية|do not have access|not allowed|forbidden/i;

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
          // qodo_get forwards the route's own HTTP status: a 4xx/5xx is a failure (and 401/403 a refusal), not data.
          const status = typeof output === 'object' && output && Number.isInteger(output.httpStatus) ? output.httpStatus : 200;
          const failed = (typeof output === 'object' && output && (output.error || output.isError)) || status >= 400;
          const line = { tool: definition.name, user: ctx.user?.id, ms: Date.now() - started, chars: text.length, args: JSON.stringify(args ?? {}).slice(0, 200) };
          if (failed) console.warn('[agent-tool] error', JSON.stringify({ ...line, error: String(output.error?.message ?? output.error ?? 'isError').slice(0, 300) }));
          else console.log('[agent-tool] ok', JSON.stringify(line));
          const message = failed ? String(output.error?.message ?? output.error ?? '') : '';
          onCall?.({ name: definition.name, args: input, ok: !failed, ms: Date.now() - started, status, refused: status === 401 || status === 403 || REFUSAL.test(message) });
          if (failed && FALLBACKS[definition.name] && typeof output === 'object') return serialise({ ...output, next: FALLBACKS[definition.name] });
          return text;
        } catch (error) {
          console.warn('[agent-tool] threw', JSON.stringify({ tool: definition.name, user: ctx.user?.id, ms: Date.now() - started, args: JSON.stringify(args ?? {}).slice(0, 200), error: String(error?.message ?? error).slice(0, 300) }));
          onCall?.({ name: definition.name, args: input, ok: false, ms: Date.now() - started, error: error?.message, refused: REFUSAL.test(String(error?.message ?? '')) });
          return serialise({ error: error?.message || 'tool_failed', ...(FALLBACKS[definition.name] ? { next: FALLBACKS[definition.name] } : {}) });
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
