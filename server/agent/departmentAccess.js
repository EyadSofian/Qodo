/**
 * What of the dashboards behind the gateway a non-admin may read through the agent.
 *
 * Insights Hub and Mobde3 are reached with one shared service token, not as the
 * person, so the agent itself decides what each person may read — by their
 * department, the same way the company already divides the work. No per-person
 * keys and no home-screen app tiles: a marketing person whose workspace does
 * not show the Insights Hub tile is still in marketing.
 *
 *   sales      Insights Hub: leads and CRM, Lost, teams and targets, sales,
 *              collections, courses and pricing (never the P&L)
 *   marketing  Insights Hub: ads, campaigns, creatives, website, organic and
 *              social, media plan and buyers, attribution;
 *              Mobde3: analytics, posts, calendar, content and competitors
 *   both       the overview, courses, year-on-year and weekend screens
 *
 * The sections are the same ones MCP keys use (../mcpScopes.js), enforced here
 * in code, not only in the prompt: a listing is narrowed to them, and a read
 * outside them is refused even if the model asks for it. Never for a
 * non-admin, whatever the department: anything that writes or refreshes, BiBo
 * (monitoring individual employees), the P&L, Mobde3's team and settings, and
 * the dashboards' whole-app search. Admins keep everything; other departments
 * get nothing from the gateway (their own Qodo tools are untouched).
 */

import { RAW_RESULT } from '../mcp.js';
import { SECTIONS, filterEndpoints, matches, pathAllowed } from '../mcpScopes.js';

/** The sections of each dashboard a department reads. */
export const DEPARTMENT_SCOPES = {
  sales: { insights: ['crm', 'sales'], pulse: [] },
  marketing: { insights: ['marketing'], pulse: ['analytics', 'calendar', 'content'] },
};

/** Screens both departments live in. */
const COMMON = {
  paths: ['/api/overview', '/api/overview-revenue-source', '/api/courses', '/api/agent-course-*', '/api/products', '/api/yoy', '/api/weekend'],
  surfaces: ['overview', 'courses', 'yoy', 'weekend'],
};

/** Mobde3 tools a marketing person may use: reads only (no drafts, no media files). */
const MOBDE3_READS = ['pulse_overview', 'pulse_list_posts', 'pulse_calendar', 'pulse_alerts', 'pulse_website'];

const scopesOf = (user) => (user?.role === 'admin' ? null : DEPARTMENT_SCOPES[user?.department] ?? null);
const cleanPath = (endpoint) => String(endpoint ?? '').trim().split('?')[0].replace(/\/+$/, '');

/** The Insights Hub surfaces this person may read through the agent (admins: null = all). */
export function allowedSurfaces(user) {
  if (user?.role === 'admin') return null;
  const scopes = scopesOf(user);
  if (!scopes?.insights?.length) return [];
  const own = scopes.insights.flatMap((id) => SECTIONS.insights[id]?.surfaces ?? []).filter((surface) => !surface.includes('/'));
  return [...new Set([...COMMON.surfaces, ...own])];
}

/**
 * One line for the system prompt: what this person reads through the agent
 * because of their department, whatever their home screen shows — otherwise
 * the model sees "apps: Tasks" and tells a marketing person it cannot read
 * Mobde3, with the tools right there.
 */
export function departmentReach(user) {
  if (user?.role === 'admin') return null;
  const scopes = scopesOf(user);
  if (!scopes) return null;
  const parts = [];
  if (scopes.insights.length) parts.push(`Insights Hub — ${['overview', ...scopes.insights.map((id) => SECTIONS.insights[id].en)].join('; ')} (screens: ${allowedSurfaces(user).join(', ')})`);
  if (scopes.pulse.length) parts.push(`Mobde3 — ${scopes.pulse.map((id) => SECTIONS.pulse[id].en).join('; ')}`);
  return parts.join(' | ');
}

/** Whether this person may read one endpoint of a dashboard ('insights' or 'pulse') through the agent. */
export function departmentMayRead(user, app, endpoint) {
  if (user?.role === 'admin') return true;
  const scopes = scopesOf(user);
  const sections = scopes?.[app];
  if (!sections?.length) return false;
  const path = cleanPath(endpoint);
  if (pathAllowed({ [app]: sections }, app, path)) return true;
  return app === 'insights' && matches(path, COMMON.paths);
}

const refuse = (what, allowed) => {
  throw new Error(`لا تملك صلاحية قراءة «${what}» عن طريق المساعد — خارج نطاق قسمك.${allowed ? ` المتاح لقسمك: ${allowed}.` : ''}`);
};

/** Rewrites the JSON inside a gateway answer; leaves anything else as it was. */
async function rewrite(result, change) {
  const raw = result?.[RAW_RESULT];
  try {
    const parsed = JSON.parse((raw?.content ?? []).map((part) => part.text ?? '').join(''));
    return { [RAW_RESULT]: { ...raw, content: [{ type: 'text', text: JSON.stringify(change(parsed)) }] } };
  } catch {
    return result;
  }
}

/**
 * The gateway tools this non-admin may use, wrapped so the limits hold even if
 * the model asks for more than it was offered.
 */
export function departmentGatewayTools(user, gateway) {
  const scopes = scopesOf(user);
  if (!scopes) return [];
  const byName = new Map(gateway.map((definition) => [definition.name, definition]));
  const out = [];
  const wrap = (name, run, extra = {}) => {
    const definition = byName.get(name);
    if (definition) out.push({ ...definition, ...extra, run: (args, ctx) => run(definition, args ?? {}, ctx) });
  };

  if (scopes.insights.length) {
    const surfaces = allowedSurfaces(user);
    wrap('insights_list_surfaces', async (definition, args, ctx) =>
      rewrite(await definition.run(args, ctx), (data) =>
        Array.isArray(data?.surfaces) ? { ...data, surfaces: data.surfaces.filter((surface) => surfaces.includes(surface.id)) } : data
      )
    );
    wrap(
      'insights_read',
      async (definition, args, ctx) => {
        const surface = String(args.surface ?? '');
        if (!surfaces.includes(surface)) refuse(`شاشة ${surface}`, surfaces.join('، '));
        if (surface === 'accounting' && /profit/i.test(String(args.view ?? ''))) refuse('الأرباح والخسائر (P&L)');
        return definition.run(args, ctx);
      },
      { description: `${byName.get('insights_read')?.description ?? ''} Screens for this person: ${surfaces.join(', ')}.` }
    );
    wrap('insights_list_endpoints', async (definition, args, ctx) =>
      rewrite(await definition.run(args, ctx), (data) => filterEndpoints(data, (path) => departmentMayRead(user, 'insights', path)))
    );
    wrap('insights_get', async (definition, args, ctx) => {
      if (!departmentMayRead(user, 'insights', args.endpoint)) refuse(cleanPath(args.endpoint) || 'هذه الصفحة');
      return definition.run(args, ctx);
    });
  }

  if (scopes.pulse.length) {
    for (const name of MOBDE3_READS) wrap(name, (definition, args, ctx) => definition.run(args, ctx));
    wrap('pulse_list_endpoints', async (definition, args, ctx) =>
      rewrite(await definition.run(args, ctx), (data) => filterEndpoints(data, (path) => departmentMayRead(user, 'pulse', path)))
    );
    wrap('pulse_get', async (definition, args, ctx) => {
      if (!departmentMayRead(user, 'pulse', args.endpoint)) refuse(cleanPath(args.endpoint) || 'هذه الصفحة');
      return definition.run(args, ctx);
    });
  }
  return out;
}
