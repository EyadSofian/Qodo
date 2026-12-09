/**
 * BiBo AI — the employee-activity analysis BiBo prepares on its own server
 * (what someone worked on, focus, idle time, the day's verdict and summary).
 * The analysis is built ahead of time there, so a read returns in well under
 * a second and costs no AI on either side.
 *
 *   BIBO_AI_URL   https://ai-production-….up.railway.app   (default: BIBO_MCP_URL without /mcp)
 *   BIBO_AI_KEY   the Bearer key BiBo issued for this agent   (default: BIBO_MCP_TOKEN)
 *
 * REST, read-only: GET /api/v1/employees?q=, /employees/{id}/day, /employees/{id}/now.
 * Never `refresh=1` (that one spends AI on BiBo's side).
 */

import { matchPeople } from '../shared/personMatch.js';

const TIMEOUT_MS = 20_000;
const TEAM_TTL_MS = 10 * 60 * 1000;
const DAY_TTL_MS = 2 * 60 * 1000;

export function biboAiConfig(env = process.env) {
  const base = String(env.BIBO_AI_URL || String(env.BIBO_MCP_URL || '').replace(/\/mcp\/?$/, '') || '').trim().replace(/\/+$/, '');
  const key = String(env.BIBO_AI_KEY || env.BIBO_MCP_TOKEN || '').trim();
  let ok = false;
  try {
    const url = new URL(base);
    // https only — plain http just for a server on this machine (a local preview).
    ok = Boolean(base && key && (url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname)));
  } catch {
    ok = false;
  }
  return { enabled: ok, base, key };
}

const cache = new Map();

async function get(path, { config = biboAiConfig(), fetchImpl = globalThis.fetch, ttl = 0 } = {}) {
  if (!config.enabled) throw Object.assign(new Error('bibo_not_configured'), { code: 'bibo_not_configured' });
  const url = `${config.base}${path}`;
  const hit = ttl ? cache.get(url) : null;
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${config.key}`, accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error || `bibo_http_${response.status}`), { code: response.status === 404 ? 'bibo_not_found' : response.status === 409 ? 'bibo_ambiguous' : 'bibo_failed', status: response.status, body });
  if (ttl) {
    if (cache.size > 500) cache.clear();
    cache.set(url, { at: Date.now(), value: body });
  }
  return body;
}

export async function biboFind(query, options) {
  const out = await get(`/api/v1/employees?q=${encodeURIComponent(String(query).slice(0, 120))}`, options);
  return Array.isArray(out.matches) ? out.matches : [];
}

/** One person's analysed day (today unless `date`), ready-made. */
export async function biboDay(userId, { date, ...options } = {}) {
  const query = new URLSearchParams({ language: 'ar', ...(date ? { date } : {}) });
  return get(`/api/v1/employees/${encodeURIComponent(userId)}/day?${query}`, { ttl: DAY_TTL_MS, ...options });
}

/**
 * The BiBo person for a workspace account: by e-mail first (exact), then by
 * name. Returns the person, `{ ambiguous: [...] }` when the name fits several
 * different people (never a guess), or null.
 *
 * One person can have several BiBo records (two devices): records with the
 * same name count as one person, and the company e-mail's record wins.
 */
export async function biboPersonFor({ email, names = [] }, options) {
  const wanted = String(email || '').toLowerCase();
  if (wanted) {
    const byEmail = (await biboFind(wanted, options).catch(() => [])).find((match) => String(match.email || '').toLowerCase() === wanted);
    if (byEmail) return byEmail;
  }
  const pick = (matches) => {
    if (wanted) {
      const byEmail = matches.find((match) => String(match.email || '').toLowerCase() === wanted);
      if (byEmail) return byEmail;
    }
    const people = new Map();
    for (const match of matches) {
      const key = String(match.name || match.name_ar || match.user_id).trim().toLowerCase();
      if (!people.has(key)) people.set(key, []);
      people.get(key).push(match);
    }
    if (people.size === 1) {
      const records = [...people.values()][0];
      return records.find((match) => /@engosoft\./i.test(String(match.email || ''))) ?? records[0];
    }
    const exact = matches.filter((match) => Number(match.match) >= 0.99);
    if (exact.length && new Set(exact.map((match) => String(match.name).toLowerCase())).size === 1) return exact[0];
    return { ambiguous: [...people.values()].map((records) => records[0]).slice(0, 8) };
  };
  // BiBo's search tells «أياد» from «اياد»: try the alef spellings of each name too.
  const spellings = [...new Set(names.filter(Boolean).flatMap((name) => {
    const text = String(name).trim();
    return /^[اأإآ]/.test(text) ? [text, ...['أ', 'إ', 'ا'].map((alef) => alef + text.slice(1))] : [text];
  }))];
  for (const name of spellings) {
    const matches = await biboFind(name, options).catch(() => []);
    if (matches.length) return pick(matches);
  }
  // BiBo's own search holds English names only («سلاف» finds nobody): match the
  // typed name across Arabic and English against BiBo's employee list instead.
  const team = await biboTeam(options).catch(() => []);
  for (const name of names.filter(Boolean)) {
    const { matches } = matchPeople(name, team.map((row) => ({ ...row, names: [row.name, row.name_ar].filter(Boolean) })));
    if (matches.length) return pick(matches.map(({ names: _names, score: _score, strong: _strong, ...row }) => row));
  }
  return null;
}

/**
 * The screenshots BiBo's backend took of one person between two moments
 * (unix seconds), each with a signed image link that expires (72 h). Served
 * by the BiBo backend — not the AI service — for the same agent key:
 *
 *   BIBO_WEB_URL   https://web-production-….up.railway.app   (the BiBo backend)
 *
 * Without BIBO_WEB_URL, or when the backend has no such route yet, the
 * answer is an empty list: the brief simply shows no images.
 */
export async function biboScreenshots(userId, { from, to }, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const base = String(env.BIBO_WEB_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.BIBO_AI_KEY || env.BIBO_MCP_TOKEN || '').trim();
  if (!base.startsWith('https://') || !key) return [];
  const url = `${base}/v1/agent/screenshots?${new URLSearchParams({ user_id: userId, from: String(Math.floor(from)), to: String(Math.floor(to)), limit: '500' })}`; // the backend's maximum: a full day can pass 300 shots
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < DAY_TTL_MS) return hit.value;
  try {
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${key}`, accept: 'application/json' }, signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return [];
    const body = await response.json().catch(() => ({}));
    const shots = (Array.isArray(body.screenshots) ? body.screenshots : []).filter((shot) => typeof shot.image_url === 'string' && shot.image_url.startsWith('https://') && Number.isFinite(Number(shot.ts)));
    cache.set(url, { at: Date.now(), value: shots });
    return shots;
  } catch {
    return [];
  }
}

/** BiBo's people (today's team list), for name matching across scripts. */
export async function biboTeam(options) {
  const out = await get('/api/v1/team/day', { ttl: TEAM_TTL_MS, ...options });
  return (Array.isArray(out.employees) ? out.employees : []).filter((row) => row.user_id && row.name);
}

export const __test = { reset: () => cache.clear() };
