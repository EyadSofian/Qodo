/**
 * What of the dashboards behind the gateway (Insights Hub, Mobde3, BiBo) a
 * person gets through the agent — decided by their own MCP key.
 *
 * Those dashboards are reached with one shared service token, not as the
 * person, so the agent used to give them to admins only. Now an admin decides
 * per person in Settings → MCP keys: a key linked to someone's Qodo account
 * says which sections they may read (Insights: marketing / crm / sales / pnl,
 * Mobde3: analytics / calendar / content / team, BiBo: productivity, and
 * whether they may act). The agent applies exactly the rules that protect
 * /api/mcp (server/mcpScopes.js): the tools it shows, the endpoints and
 * surfaces a call may read, and what a listing reveals.
 *
 *   admin                  everything (as before)
 *   a person with a key    what their live key(s) allow — the union, when they have several
 *   a person with no key   none of the gateway (insights_metrics / campaigns / creatives
 *                          still follow the Insights Hub app access, as before)
 *
 * A key only counts when an admin linked it to the account: never by its name.
 */

import { RAW_RESULT } from '../mcp.js';
import { callRefusal, filterListing, toolVisible } from '../mcpScopes.js';
import { scopesForUser } from '../mcpKeys.js';

const LISTING_TOOLS = new Set(['insights_list_surfaces', 'insights_list_endpoints', 'pulse_list_endpoints', 'bibo_list_endpoints']);

/** Gateway tools as the person's key allows, with the key's limits enforced on every call. */
export async function gatewayToolsForUser(user, gateway, { scopes: given } = {}) {
  if (user.role === 'admin') return gateway;
  const scopes = given === undefined ? await scopesForUser(user) : given;
  if (!scopes) return [];
  const visible = gateway.filter((definition) => toolVisible(scopes, { name: definition.name, annotations: definition.annotations }));
  return visible.map((definition) => ({
    ...definition,
    run: async (args, ctx) => {
      const refusal = callRefusal(scopes, { name: definition.name, annotations: definition.annotations }, args);
      if (refusal) throw new Error(`لا تملك صلاحية لده عن طريق المساعد. ${refusal}`);
      const result = await definition.run(args, ctx);
      if (!LISTING_TOOLS.has(definition.name)) return result;
      // A listing shows only what the key may read.
      try {
        const raw = result?.[RAW_RESULT];
        const parsed = JSON.parse((raw?.content ?? []).map((part) => part.text ?? '').join(''));
        const narrowed = filterListing(scopes, definition.name, parsed);
        return { [RAW_RESULT]: { ...raw, content: [{ type: 'text', text: JSON.stringify(narrowed) }] } };
      } catch {
        return result;
      }
    },
  }));
}
