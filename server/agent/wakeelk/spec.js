/**
 * Mosaed's two Wakeelk agents, built from the prompts and tools the in-house
 * agent uses today — one source, so the two brains cannot drift apart.
 *
 *   main  gpt-6.1-terra, reasoning medium — everything (today: AGENT_MODEL)
 *   lite  gpt-6-luna, reasoning low — simple personal requests (today: AGENT_LITE_MODEL)
 * Never Sol (the owner's rule for the Engosoft bots).
 *
 * The instructions are today's fixed prompt with only what cannot apply on
 * Wakeelk taken out: the dashboard panel's confirmation card (Wakeelk only
 * answers in chat) and the "## Answers" section, whose rules repeat "How you
 * present" / "Numbers" word for word in meaning (its one extra line, «always
 * Arabic», moves into "How you sound"; its "small table" contradicts chat's
 * no-tables rule). Each cut is checked by a test, so a change to the source
 * prompt that breaks one fails loudly instead of shipping silently.
 *
 * The per-person part of today's prompt (who is asking, permissions, apps,
 * today's calendar, the check-in) arrives with every message as the end-user
 * attribute `qodo_context` (ADR-107) — see ./brain.js personContext.
 *
 * Tools: Qodo's tool endpoint over MCP (ADR-109), the person named by the
 * per-turn credential Wakeelk forwards as a header (ADR-107). Three entries,
 * because one MCP entry allows at most 50 names and approval is set per entry.
 * Wakeelk shows the model each tool as `<entry>_<tool>`, so every tool name in
 * the instructions, the pinned descriptions and the results is written that
 * way too (./names.js):
 *   ws    /api/agent-tools/mcp             41 workspace tools, run immediately (as in chat today)
 *   dash  /api/agent-tools/mcp/dashboards  the dashboards' read tools
 *   act   /api/agent-tools/mcp/dashboards  pulse_create_draft, insights_refresh_data — approval: always (as in chat today)
 * The check-in's "How to run it" rules move here from the per-person part
 * (they are the same for everyone, and ADR-107 caps that part at 4 000 characters).
 */

import { CHAT_SURFACE, LITE_TOOLS } from '../chatAgent.js';
import { LITE_RULES, PROMPT_RULES, departmentsSection } from '../prompt.js';
import { CHECKIN_RULES } from '../checkins.js';
import { CREDENTIAL_HEADER } from './credential.js';
import { DASHBOARD_ACTIONS, ENTRY, renamer } from './names.js';
import { pinTool } from './pin.js';

export { DASHBOARD_ACTIONS };

export const MAIN_MODEL = { id: 'gpt-6.1-terra', reasoning: 'medium', fallbacks: [] };
export const LITE_MODEL = { id: 'gpt-6-luna', reasoning: 'low', fallbacks: [] };

/** Every workspace tool, in the order the in-house agent offers them (an owner's list, with Qodo Chat connected). */
export const WORKSPACE_TOOLS = [
  'list_projects', 'project_health', 'project_overdue_work', 'project_workload', 'list_apps', 'list_departments',
  'search_tasks', 'task_summary', 'decision_brief', 'list_team', 'create_task', 'update_task_status', 'recent_activity',
  'insights_metrics', 'insights_campaigns', 'insights_creatives', 'support_metrics', 'hr_employee_profile', 'hr_attendance_today',
  'sales_kpi', 'qodo_list_endpoints', 'qodo_get', 'chat_list_conversations', 'chat_read_conversation', 'chat_send_message',
  'checkin_get', 'checkin_record_plan', 'checkin_record_update', 'checkin_set_preferences', 'team_checkins',
  'create_reminder', 'list_reminders', 'cancel_reminder', 'create_schedule', 'list_schedules', 'cancel_schedule',
  'make_report_file', 'find_people', 'set_name_spelling', 'name_spellings', 'telegram_link',
];

const PERSON = `## The person and today
Every message arrives with the person's context in its <user_context> block: "qodo_context" says who you are talking to — name, role, how to treat them, department, permissions, the apps and dashboards they may use — today's date and calendar in Cairo, and their daily check-in; the message's "now" is the date and time in Cairo. Read it as part of these instructions before you answer, and use its dates instead of computing your own. Permissions "all" means every permission in the workspace. If it has a "Just before this message" part, that is what was said a moment ago (answered without you): use it as context. A "Language on this channel" part in it overrides the language rules here.`;

const LITE_PERSON = `The person and today: every message arrives with a <user_context> block — "qodo_context" says who is asking (their own name, for tasks for themselves), today and the next days for due dates (use those, never compute your own), and their daily check-in; "now" is the date and time in Cairo. Read it before you answer. A "Language on this channel" part in it overrides the style rules here.`;

/** Today's fixed rules, cut only where they cannot apply on Wakeelk. */
export function mainRules(rules = PROMPT_RULES) {
  const panel = 'in Qodo Chat it runs immediately (their own words are the go-ahead), in the dashboard panel the workspace shows them a confirmation card before anything happens — either way, do not ask "shall I?" in text as well.';
  if (!rules.includes(panel)) throw new Error('prompt.js rule 4 changed: update spec.js mainRules');
  let out = rules.replace(panel, 'it runs immediately (their own words are the go-ahead) — do not ask "shall I?" in text as well.');
  const answersAt = out.indexOf('\n\n## Answers\n');
  if (answersAt < 0) throw new Error('prompt.js "## Answers" moved: update spec.js mainRules');
  const answers = out.slice(answersAt);
  const arabic = answers.split('\n').find((line) => line.startsWith('- **Always answer in Arabic**'));
  if (!arabic) throw new Error('prompt.js lost "Always answer in Arabic": update spec.js mainRules');
  out = out.slice(0, answersAt);
  const sound = '## How you sound\n';
  if (!out.includes(sound)) throw new Error('prompt.js "## How you sound" moved: update spec.js mainRules');
  return out.replace(sound, `${sound}${arabic}\n`);
}

const qodoMcp = (base, path) => `${String(base).replace(/\/+$/, '')}/api/agent-tools/${path}`;

/** ADR-107 §2: the per-turn credential, as a header of Qodo's tools only; the model never sees it. */
const HEADERS = { [CREDENTIAL_HEADER.replace(/(^|-)([a-z])/g, (_m, dash, letter) => `${dash}${letter.toUpperCase()}`)]: { endUser: 'credential' } };

/**
 * ADR-109: today's 24 000-character result cap, and 180 s a request — approved
 * by Eyad (2026-12-15) for Mosaed's slow reads (qodo_get up to 120 s, Insights
 * creatives and BiBo periods up to 150 s); needs Wakeelk's raised egress limit.
 */
const MCP_LIMITS = { resultChars: 24_000, timeoutMs: 180_000 };

/** The check-in rules, under their own heading (today they close the per-person check-in section). */
const CHECKIN = `## Daily check-in — ${CHECKIN_RULES.trim()}`;

/**
 * The specs. `workspace`: the workspace tools as /api/agent-tools/mcp lists
 * them to an owner ({ name, title, description, inputSchema }); `pinned`: the
 * dashboards' capture (wakeelk/gateway-tools.pinned.json).
 */
export function buildSpecs({ qodoUrl, workspace = [], pinned, tests = [] }) {
  if (!/^https:\/\//.test(String(qodoUrl || ''))) throw new Error('qodoUrl must be the workspace https:// address');
  const listed = new Map(workspace.map((tool) => [tool.name, tool]));
  const missing = WORKSPACE_TOOLS.filter((name) => !listed.has(name));
  if (missing.length) throw new Error(`workspace listing lacks ${missing.join(', ')}`);
  // The dashboards as the endpoint lists them to an owner: "[Upstream] description".
  const dashboardTools = (pinned?.upstreams ?? []).flatMap((upstream) => upstream.tools.map((tool) => ({ ...tool, description: `[${upstream.label}] ${tool.description}`.slice(0, 1024) })));
  const dashboardReads = dashboardTools.filter((tool) => !DASHBOARD_ACTIONS.includes(tool.name)).sort((a, b) => a.name.localeCompare(b.name));
  const dashboardActions = dashboardTools.filter((tool) => DASHBOARD_ACTIONS.includes(tool.name)).sort((a, b) => a.name.localeCompare(b.name));

  // Every tool name the model may read, with the entry Wakeelk prefixes it with.
  const entries = new Map([
    ...WORKSPACE_TOOLS.map((name) => [name, ENTRY.workspace]),
    ...dashboardReads.map((tool) => [tool.name, ENTRY.dashboards]),
    ...dashboardActions.map((tool) => [tool.name, ENTRY.actions]),
  ]);
  const rename = renamer(entries);
  const pins = (tools) => tools.map((tool) => pinTool(tool, rename));
  const entry = (name, description, path, tools, approval) => ({
    kind: 'mcp', name, description, approval, url: qodoMcp(qodoUrl, path), headers: HEADERS,
    allow: tools.map((tool) => tool.name), pinned: pins(tools), ...MCP_LIMITS,
  });
  const workspaceTools = WORKSPACE_TOOLS.map((name) => listed.get(name));

  const main = {
    specVersion: 1,
    name: 'Mosaed',
    summary: 'Engosoft employees\' assistant «مساعد» in the Qodo Chat app: tasks, HR, attendance, KPIs and the dashboards, as each employee.',
    appearance: { icon: 'briefcase', color: 'ai' },
    language: 'ar',
    instructions: rename([mainRules(), departmentsSection(), CHAT_SURFACE, CHECKIN, PERSON].join('\n\n')),
    greeting: '',
    model: MAIN_MODEL,
    knowledge: [],
    tools: [
      entry(ENTRY.workspace, 'The Engosoft workspace (Qodo) as the person asking: tasks, people, HR, KPI, projects, chat, check-ins, reminders and schedules.', 'mcp', workspaceTools, 'never'),
      ...(dashboardReads.length ? [entry(ENTRY.dashboards, 'The Engosoft dashboards (Insights Hub, Mobde3, BiBo) as the person asking may read them.', 'mcp/dashboards', dashboardReads, 'never')] : []),
      ...(dashboardActions.length ? [entry(ENTRY.actions, 'Owner-only dashboard actions (a Mobde3 post draft, an Insights Hub data refresh); each waits for the person\'s «موافق».', 'mcp/dashboards', dashboardActions, 'always')] : []),
    ],
    subagents: [],
    // Today: 12 model calls a turn; a creatives read can take 2.5 minutes.
    limits: { modelCalls: 12, toolCalls: 24, turnSeconds: 180 },
    starters: [],
    tests: tests.slice(0, 50),
  };

  const lite = {
    specVersion: 1,
    name: 'Mosaed (lite)',
    summary: 'The quick path of «مساعد»: the person\'s own tasks, a task or a reminder, a message to a colleague, the check-in.',
    appearance: { icon: 'lightning', color: 'ai' },
    language: 'ar',
    instructions: rename([LITE_RULES, CHECKIN, LITE_PERSON].join('\n\n')),
    greeting: '',
    model: LITE_MODEL,
    knowledge: [],
    tools: [
      entry(ENTRY.workspace, 'The person\'s own work in Qodo: tasks, reminders, schedules, a message to a colleague, the check-in, their HR file.', 'mcp', workspaceTools.filter((tool) => LITE_TOOLS.has(tool.name)), 'never'),
    ],
    subagents: [],
    limits: { modelCalls: 12, toolCalls: 24, turnSeconds: 120 },
    starters: [],
    tests: tests.filter((test) => test.lite).slice(0, 50),
  };
  const strip = (spec) => ({ ...spec, tests: spec.tests.map(({ input, expect }) => ({ input, expect })) });
  return { main: strip(main), lite: strip(lite), entries };
}
