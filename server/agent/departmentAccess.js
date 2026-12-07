/**
 * What of the dashboards behind the gateway a non-admin may read through the agent.
 *
 * Insights Hub, Mobde3 and BiBo are reached with one shared service token, not
 * as the person, so the agent gave them to admins only — and a sales manager
 * had no way to ask "who is on target" or "why are we losing deals", nor a
 * marketing manager "how is our organic reach". This is the narrow slice a
 * department needs, enforced here in code (not only in the prompt):
 *
 *   sales      insights_read on the sales screens
 *   marketing  insights_read on the marketing screens, and Mobde3's read tools
 *
 * Both are for people who manage a team (who assign or review its work — the
 * same rule as the team check-ins screen), because those screens rank and
 * compare colleagues; and both need the person to be able to open the
 * dashboard's app (as for insights_metrics). Never offered to a non-admin, whatever the department:
 * raw rows (insights_get / *_get / list_endpoints), accounting and P&L
 * (customer names), BiBo (monitoring individual employees), content files, and
 * anything that writes or refreshes. Admins keep everything.
 */

import { PERMISSIONS, can, canOpenApp } from '../../shared/permissions.js';
import { RAW_RESULT } from '../mcp.js';

const SALES_SURFACES = ['overview', 'leads', 'lost', 'teams', 'courses', 'quarter_leads_review', 'yoy', 'weekend'];
const MARKETING_SURFACES = ['overview', 'campaigns', 'ads', 'website', 'organic', 'social_media', 'media_buyers', 'media_plan', 'acquisition_performance', 'attribution', 'courses', 'weekend', 'yoy'];
const MOBDE3_READS = ['pulse_overview', 'pulse_list_posts', 'pulse_calendar', 'pulse_alerts', 'pulse_website'];

export const SURFACES_BY_DEPARTMENT = { sales: SALES_SURFACES, marketing: MARKETING_SURFACES };

/** The Insights Hub surfaces this person may read through the agent (admins: all). */
export function allowedSurfaces(user) {
  if (user?.role === 'admin') return null; // everything
  if (!canOpenApp(user, 'insights')) return [];
  const manages = can(user, PERMISSIONS.TASKS_ASSIGN) || can(user, PERMISSIONS.TASKS_REVIEW);
  return manages ? SURFACES_BY_DEPARTMENT[user?.department] ?? [] : [];
}

const refuse = (surface, allowed) => {
  throw new Error(`لا تملك صلاحية قراءة شاشة «${surface}» عن طريق المساعد. المتاح لقسمك: ${allowed.join('، ')}.`);
};

/**
 * The gateway tools this non-admin may use, wrapped so the limits hold even if
 * the model asks for more than it was offered.
 */
export function departmentGatewayTools(user, gateway) {
  const surfaces = allowedSurfaces(user);
  if (!surfaces || !surfaces.length) return [];
  const byName = new Map(gateway.map((definition) => [definition.name, definition]));
  const out = [];

  const list = byName.get('insights_list_surfaces');
  if (list) {
    out.push({
      ...list,
      run: async (args, ctx) => {
        const result = await list.run(args, ctx);
        const raw = result?.[RAW_RESULT];
        try {
          const parsed = JSON.parse((raw?.content ?? []).map((part) => part.text ?? '').join(''));
          if (!Array.isArray(parsed?.surfaces)) return result;
          // Narrow the listing to this department's surfaces.
          parsed.surfaces = parsed.surfaces.filter((surface) => surfaces.includes(surface.id));
          return { [RAW_RESULT]: { ...raw, content: [{ type: 'text', text: JSON.stringify(parsed) }] } };
        } catch {
          return result; // the read itself is still limited below
        }
      },
    });
  }

  const read = byName.get('insights_read');
  if (read) {
    out.push({
      ...read,
      description: `${read.description} Your screens: ${surfaces.join(', ')}.`,
      run: async (args, ctx) => {
        if (!surfaces.includes(String(args?.surface ?? ''))) refuse(String(args?.surface ?? ''), surfaces);
        return read.run(args, ctx);
      },
    });
  }

  if (user.department === 'marketing') {
    for (const name of MOBDE3_READS) if (byName.has(name)) out.push(byName.get(name));
  }
  return out;
}
