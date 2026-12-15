/**
 * Tool names as the model sees them on Wakeelk.
 *
 * Wakeelk names an MCP server's tool `<entry>_<tool>` (ADR-109 §1), so on
 * Wakeelk `search_tasks` is `ws_search_tasks`. Mosaed's instructions, tool
 * descriptions and tool results name tools all the time («call find_people
 * first», a failing tool's `next:` hint), so all three are rewritten with the
 * same names — the model never meets a name it cannot call.
 */

/** The three MCP entries of Mosaed's main agent (the lite agent has `ws` only). */
export const ENTRY = { workspace: 'ws', dashboards: 'dash', actions: 'act' };

/** Dashboard tools that change something: their own entry, behind approval. */
export const DASHBOARD_ACTIONS = ['insights_refresh_data', 'pulse_create_draft'];

/** The entry a tool belongs to: dashboards' writes → actions, other dashboard tools → dashboards, the rest → workspace. */
export function entryOf(name, dashboardNames) {
  if (DASHBOARD_ACTIONS.includes(name)) return ENTRY.actions;
  return dashboardNames.has(name) ? ENTRY.dashboards : ENTRY.workspace;
}

/** Wakeelk's own rule (`mcpToolName`): lower snake case, at most 64 characters. */
export const wakeelkName = (entry, name) => `${entry}_${name}`.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 64);

/**
 * A function that rewrites every whole-word tool name in a text to its Wakeelk
 * name. `names`: Map(name → entry). A name already prefixed is left alone
 * (`ws_search_tasks` has no word boundary before `search_tasks`).
 */
export function renamer(names) {
  const list = [...names.keys()].sort((a, b) => b.length - a.length);
  if (!list.length) return (text) => text;
  const pattern = new RegExp(`\\b(${list.map((name) => name.replace(/[^a-z0-9_]/g, '')).join('|')})\\b`, 'g');
  return (text) => String(text).replace(pattern, (name) => wakeelkName(names.get(name), name));
}
