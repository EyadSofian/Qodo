/**
 * The agent's tool audit: every read tool, every Qodo endpoint, every Insights
 * Hub surface and endpoint, every Mobde3 and BiBo tool — called for real, in
 * production, as an administrator, with nothing written anywhere.
 *
 * Each call is recorded as ok / empty / error with its time and size, and the
 * report is printed to the server log ("[agent-audit] …") and kept for
 * GET /api/agent/audit (admins). Only reads: write tools and anything that
 * refreshes, sends or publishes is skipped by name and by its own annotation.
 *
 *   AGENT_AUDIT=on   run once, two minutes after the server starts
 */

import { find, findOne } from '../store.js';
import { isActiveUser } from '../../shared/permissions.js';
import { readableRoutes } from '../mcpCatalog.js';
import { cairoToday, resolvePeriod } from '../../shared/periods.js';
import { toolDefinitionsFor, unwrap } from './tools.js';
import { runAgentEval } from './eval.js';

const NEVER = /(^|_)(create|send|refresh|publish|delete|update|draft|post|approve|dispatch|set|record|ingest|import|sync|run)(_|$)/;
const CALL_TIMEOUT_MS = 150_000;
let lastReport = null;
let running = null;

export const lastAuditReport = () => lastReport;



/** ok / empty / error, from what came back. */
export function classify(result) {
  const text = typeof result === 'string' ? result : JSON.stringify(result ?? null);
  let value = result;
  if (typeof result === 'string') {
    try {
      value = JSON.parse(result);
    } catch {
      value = result;
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const status = Number(value.httpStatus);
    const message = value.error || value.isError ? String(value.error?.message ?? value.error ?? 'isError') : status >= 400 ? `HTTP ${status} ${JSON.stringify(value.data ?? '').slice(0, 160)}` : null;
    if (message) {
      // The endpoint asking for an argument (a course, a month, an id) is working as designed.
      const needsInput = /required|choose|select|pick|name a|pass (key|a)|valid .*(id|extension|name|window|account)|invalid .*(id|request|code)|اختر|حدد/i.test(message) && !/HTTP 5\d\d(?! \{"error":"invalid)/i.test(message.replace(/Invalid call id/i, 'invalid'));
      return { outcome: needsInput ? 'needs-input' : 'error', detail: message.slice(0, 200), chars: text.length };
    }
  }
  if (!text || text === 'null' || text === '{}' || text === '[]') return { outcome: 'empty', detail: 'nothing returned', chars: text.length };
  const lists = text.match(/"[A-Za-z]+":\[(\]|\{)/g) ?? [];
  if (lists.length && lists.every((entry) => entry.endsWith(']'))) return { outcome: 'empty', detail: 'every list is empty', chars: text.length };
  return { outcome: 'ok', chars: text.length };
}

async function timed(promise) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${CALL_TIMEOUT_MS / 1000}s`)), CALL_TIMEOUT_MS)))]).finally(() => clearTimeout(timer));
}

/** The first id-like value in the first list of objects in a JSON answer. */
function firstId(value, param) {
  const wanted = param.replace(/^:/, '');
  const stack = [value];
  while (stack.length) {
    const node = stack.shift();
    if (Array.isArray(node)) {
      const row = node.find((entry) => entry && typeof entry === 'object');
      if (row) {
        for (const key of [wanted, 'id', 'code', 'employeeCode', 'key', 'slug']) if (row[key] !== undefined && row[key] !== null && row[key] !== '') return String(row[key]);
      }
      stack.push(...node.slice(0, 3));
    } else if (node && typeof node === 'object') {
      stack.push(...Object.values(node));
    }
  }
  return null;
}

/** Sample arguments for an upstream tool, from its input schema. */
function sampleArgs(schema, period) {
  const properties = schema?.properties ?? {};
  const required = schema?.required ?? [];
  const args = {};
  for (const name of required) {
    const property = properties[name] ?? {};
    if (property.enum?.length) args[name] = property.enum[0];
    else if (/^(from|start|startDate|start_date|dateFrom)$/i.test(name)) args[name] = period.from;
    else if (/^(to|end|endDate|end_date|dateTo)$/i.test(name)) args[name] = period.to;
    else if (/month/i.test(name)) args[name] = period.from.slice(0, 7);
    else if (property.type === 'integer' || property.type === 'number') args[name] = 1;
    else if (property.type === 'boolean') args[name] = false;
    else return null; // a free-text argument the audit cannot invent
  }
  for (const name of ['from', 'to']) if (properties[name] && !args[name]) args[name] = name === 'from' ? period.from : period.to;
  return args;
}

export async function runAgentAudit({ chat, app, log = console, user: requested } = {}) {
  if (running) return running;
  running = (async () => {
    const started = Date.now();
    const user =
      requested ??
      (process.env.NOD_MCP_USER_EMAIL ? await findOne('users', (u) => String(u.email).toLowerCase() === String(process.env.NOD_MCP_USER_EMAIL).toLowerCase() && u.role === 'admin') : null) ??
      (await find('users', (u) => u.role === 'admin' && isActiveUser(u)))[0];
    if (!user) throw new Error('no active admin to run the audit as');
    const period = resolvePeriod({ period: 'this_month' }, cairoToday());
    const definitions = await toolDefinitionsFor(user, { chat });
    const byName = new Map(definitions.map((definition) => [definition.name, definition]));
    const ctx = { user, app };
    const results = [];

    async function call(tool, args, group) {
      const definition = byName.get(tool);
      if (!definition) return results.push({ group, tool, args, outcome: 'missing', detail: 'tool not offered to this user' });
      const t0 = Date.now();
      try {
        const output = unwrap(await timed(definition.run(args, ctx)));
        const verdict = classify(output);
        results.push({ group, tool, args, ms: Date.now() - t0, ...verdict });
        return output;
      } catch (error) {
        results.push({ group, tool, args, ms: Date.now() - t0, outcome: 'error', detail: String(error?.message ?? error).slice(0, 200) });
        return null;
      }
    }

    // 1. The agent's own tools, with the questions people actually ask.
    const today = { period: 'today' };
    const month = { period: 'this_month' };
    const lastMonth = { period: 'last_month' };
    const workspace = [
      ['list_apps', {}], ['list_departments', {}], ['list_team', {}], ['task_summary', {}], ['search_tasks', {}],
      ['search_tasks', { overdueOnly: true }], ['search_tasks', { mine: true }], ['recent_activity', {}], ['decision_brief', {}],
      ['list_projects', {}], ['project_overdue_work', {}], ['project_workload', {}],
      ['hr_attendance_today', {}], ['find_people', { name: String(user.name || '').split(' ')[0] || 'a' }],
      ['insights_metrics', month], ['insights_metrics', lastMonth], ['insights_metrics', today], ['insights_campaigns', month],
      ['insights_campaigns', { ...month, scope: 'all', limit: 5 }], ['insights_creatives', { ...month, limit: 5 }], ['support_metrics', {}],
      ['checkin_get', {}], ['team_checkins', {}], ['chat_list_conversations', { scope: 'all' }],
    ];
    for (const [tool, args] of workspace) await call(tool, args, 'agent tools');

    // One employee profile, by a real HR code.
    const people = await call('qodo_get', { endpoint: '/api/hr/people' }, 'agent tools');
    const code = firstId(typeof people === 'string' ? JSON.parse(people || 'null') : people, 'employeeCode');
    if (code) await call('hr_employee_profile', { employee: code }, 'agent tools');
    const projects = await call('qodo_get', { endpoint: '/api/projects' }, 'agent tools');
    const projectId = firstId(typeof projects === 'string' ? JSON.parse(projects || 'null') : projects, 'id');
    if (projectId) await call('project_health', { projectId }, 'agent tools');

    // 2. Every Qodo endpoint, as the admin's own screens read it.
    const routes = readableRoutes(app).map((route) => route.path);
    const parents = new Map();
    for (const path of routes) {
      if (!path.includes(':')) {
        await call('qodo_get', { endpoint: path, limit: 5 }, 'qodo endpoints');
        continue;
      }
      // Fill each :param with a real id from the list endpoint above it.
      let concrete = '';
      let missing = null;
      for (const segment of path.split('/').filter(Boolean)) {
        if (!segment.startsWith(':')) {
          concrete += `/${segment}`;
          continue;
        }
        if (!parents.has(concrete)) {
          const listed = byName.get('qodo_get') ? await byName.get('qodo_get').run({ endpoint: concrete, limit: 5 }, ctx).then(unwrap).catch(() => null) : null;
          let parsed = listed;
          if (typeof listed === 'string') {
            try {
              parsed = JSON.parse(listed);
            } catch {
              parsed = null;
            }
          }
          parents.set(concrete, parsed);
        }
        const id = firstId(parents.get(concrete), segment);
        if (!id) {
          missing = segment;
          break;
        }
        concrete += `/${encodeURIComponent(id)}`;
      }
      if (missing) results.push({ group: 'qodo endpoints', tool: 'qodo_get', args: { endpoint: path }, outcome: 'skipped', detail: `no real value found for ${missing}` });
      else await call('qodo_get', { endpoint: concrete, limit: 5 }, 'qodo endpoints');
    }

    // 3. The dashboards behind the gateway: every surface and view, every
    // endpoint (ids filled from their own lists), every read tool.
    const parse = (value) => {
      if (typeof value !== 'string') return value;
      try {
        return JSON.parse(value);
      } catch {
        return null;
      }
    };
    if (byName.has('insights_list_surfaces') && byName.has('insights_read')) {
      const listed = parse(await call('insights_list_surfaces', {}, 'insights gateway'));
      for (const surface of listed?.surfaces ?? []) {
        if (!surface?.id) continue;
        const filters = { from: period.from, to: period.to };
        await call('insights_read', { surface: surface.id, operation: 'summary', filters }, 'insights gateway');
        for (const view of surface.views ?? []) {
          if (view?.id) await call('insights_read', { surface: surface.id, view: view.id, operation: 'summary', filters }, 'insights gateway');
        }
      }
    }
    for (const [dashboard, listTool, readTool] of [
      ['insights', 'insights_list_endpoints', 'insights_get'],
      ['pulse', 'pulse_list_endpoints', 'pulse_get'],
      ['bibo', 'bibo_list_endpoints', 'bibo_get'],
    ]) {
      if (!byName.has(listTool) || !byName.has(readTool)) continue;
      const listed = await call(listTool, {}, `${dashboard} gateway`);
      const paths = new Set();
      JSON.stringify(parse(listed) ?? {}).replace(/"(\/api\/[^"$]+)"/g, (_, value) => paths.add(value));
      const lists = new Map();
      for (const path of paths) {
        if (!path.includes(':')) {
          await call(readTool, { endpoint: path, params: { from: period.from, to: period.to }, limit: 5 }, `${dashboard} gateway`);
          continue;
        }
        let concrete = '';
        let missing = null;
        for (const segment of path.split('/').filter(Boolean)) {
          if (!segment.startsWith(':')) {
            concrete += `/${segment}`;
            continue;
          }
          if (!lists.has(concrete)) {
            const answer = await byName.get(readTool).run({ endpoint: concrete, limit: 5 }, ctx).then(unwrap).catch(() => null);
            lists.set(concrete, parse(answer));
          }
          const id = firstId(lists.get(concrete), segment);
          if (!id) {
            missing = segment;
            break;
          }
          concrete += `/${encodeURIComponent(id)}`;
        }
        if (missing) results.push({ group: `${dashboard} gateway`, tool: readTool, args: { endpoint: path }, outcome: 'skipped', detail: `no real value found for ${missing}` });
        else await call(readTool, { endpoint: concrete, params: { from: period.from, to: period.to }, limit: 5 }, `${dashboard} gateway`);
      }
    }
    // BiBo's per-person tools, with a real employee from the team's day.
    const team = parse(results.length && byName.has('bibo_team_day') ? await call('bibo_team_day', {}, 'bibo gateway') : null);
    const someone = JSON.stringify(team ?? {}).match(/"(?:name|employee|employeeName|fullName)":"([^"]{2,80})"/)?.[1];
    for (const definition of definitions) {
      const name = definition.name;
      if (!/^(pulse|bibo|insights)_/.test(name) || results.some((r) => r.tool === name)) continue;
      const group = `${name.split('_')[0]} gateway`;
      if (definition.write || NEVER.test(name) || definition.annotations?.readOnlyHint === false) {
        results.push({ group, tool: name, outcome: 'skipped', detail: 'writes or acts — not called by the audit' });
        continue;
      }
      let args = sampleArgs(definition.inputSchema, period);
      if (!args && someone && name.startsWith('bibo_')) {
        const required = definition.inputSchema?.required ?? [];
        args = Object.fromEntries(required.map((key) => [key, /date|day/i.test(key) ? period.to : someone]));
        for (const key of ['from', 'to']) if (definition.inputSchema?.properties?.[key] && !args[key]) args[key] = key === 'from' ? period.from : period.to;
      }
      if (!args) {
        results.push({ group, tool: name, outcome: 'skipped', detail: 'needs a free-text argument' });
        continue;
      }
      await call(name, args, group);
    }

    const count = (outcome) => results.filter((result) => result.outcome === outcome).length;
    const report = {
      ranAt: new Date().toISOString(),
      asUser: user.email,
      period: { from: period.from, to: period.to },
      seconds: Math.round((Date.now() - started) / 1000),
      totals: { calls: results.length, ok: count('ok'), empty: count('empty'), needsInput: count('needs-input'), error: count('error'), skipped: count('skipped'), missing: count('missing') },
      byGroup: Object.fromEntries([...new Set(results.map((r) => r.group))].map((group) => {
        const rows = results.filter((r) => r.group === group);
        return [group, { calls: rows.length, ok: rows.filter((r) => r.outcome === 'ok').length, empty: rows.filter((r) => r.outcome === 'empty').length, needsInput: rows.filter((r) => r.outcome === 'needs-input').length, error: rows.filter((r) => r.outcome === 'error').length }];
      })),
      results,
    };
    lastReport = report;
    log.log(`[agent-audit] ${JSON.stringify({ ...report, results: undefined })}`);
    for (const result of results.filter((r) => r.outcome !== 'ok')) {
      log.log(`[agent-audit] ${result.outcome.toUpperCase()} ${result.tool} ${JSON.stringify(result.args ?? {}).slice(0, 160)} — ${result.detail ?? ''}`);
    }
    const slow = results.filter((r) => r.outcome === 'ok' && r.ms > 20_000);
    for (const result of slow) log.log(`[agent-audit] SLOW ${result.tool} ${JSON.stringify(result.args ?? {}).slice(0, 120)} — ${Math.round(result.ms / 1000)}s`);
    // Then the real questions, through the real agent (./eval.js).
    if (String(process.env.AGENT_AUDIT_EVAL ?? 'on').toLowerCase() !== 'off') {
      try {
        const evaluation = await runAgentEval({ chat, app, owner: user, log });
        report.evaluation = { score: evaluation.score, passed: evaluation.passed, total: evaluation.total, results: evaluation.results };
      } catch (error) {
        log.warn('[agent-eval] failed —', error?.message);
      }
    }
    return report;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** AGENT_AUDIT=on: run once, two minutes after start (production checks itself). */
export function scheduleAgentAudit({ chat, app, log = console } = {}) {
  if (String(process.env.AGENT_AUDIT || '').toLowerCase() !== 'on') return;
  const timer = setTimeout(() => {
    runAgentAudit({ chat, app, log }).catch((error) => log.warn('[agent-audit] failed —', error?.message));
  }, 120_000);
  timer.unref?.();
}
