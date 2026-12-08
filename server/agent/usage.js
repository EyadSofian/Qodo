/**
 * What the agent actually spends: tokens per model call, kept per person per
 * day, so the monthly cost is read from production instead of guessed.
 *
 *   agentUsage   { id: '<day>:<userId>', day, userId, model, calls, turns,
 *                  input, cached, output, quick }
 *
 * `input` includes `cached` (prompt tokens the provider served from its cache,
 * billed at a fraction). `quick` counts answers given with no model at all
 * (./quickReplies.js). One log line per call as well: `[agent-usage]`.
 *
 * GET /api/agent/usage?month=YYYY-MM (admins) sums it, with the cost at the
 * prices in AGENT_PRICE_INPUT / AGENT_PRICE_CACHED / AGENT_PRICE_OUTPUT
 * (US dollars per million tokens) when those are set.
 */

import { createIfAbsent, find, getStore } from '../store.js';
import { wallClock } from './checkins.js';

export const COLLECTION = 'agentUsage';

/** LangChain's usage_metadata → plain counts (OpenAI and Anthropic shapes). */
export function usageOf(message) {
  const usage = message?.usage_metadata ?? {};
  const input = Number(usage.input_tokens) || 0;
  const output = Number(usage.output_tokens) || 0;
  const details = usage.input_token_details ?? {};
  const cached = Number(details.cache_read ?? details.cached_tokens ?? 0) || 0;
  return { input, output, cached };
}

async function bump(user, patch, model) {
  const day = wallClock().day;
  const id = `${day}:${user.id}`;
  const store = await getStore();
  const { doc } = await createIfAbsent(COLLECTION, { id, day, userId: user.id, role: user.role ?? null, department: user.department ?? null, model, calls: 0, turns: 0, input: 0, cached: 0, output: 0, quick: 0 });
  // Read-add-write with compare-and-set; a lost race just tries again.
  let current = doc;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const next = Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, (Number(current[key]) || 0) + value]));
    const saved = await store.update(COLLECTION, id, { ...next, model: model ?? current.model }, current);
    if (saved) return saved;
    current = await store.get(COLLECTION, id);
    if (!current) return null;
  }
  return null;
}

/** One model call. Never throws: metering must not break an answer. */
export async function recordModelCall(user, model, message, { log = console } = {}) {
  const { input, output, cached } = usageOf(message);
  log.log?.('[agent-usage]', JSON.stringify({ user: user?.id, model, input, cached, output }));
  if (!user?.id) return;
  await bump(user, { calls: 1, input, cached, output }, model).catch(() => {});
}

export async function recordTurn(user, { quick = false } = {}) {
  if (!user?.id) return;
  await bump(user, quick ? { turns: 1, quick: 1 } : { turns: 1 }, undefined).catch(() => {});
}

const price = (name, env) => (Number.isFinite(Number(env[name])) && env[name] !== '' && env[name] !== undefined ? Number(env[name]) : null);

/** A month's totals, overall and per person, with cost when prices are configured. */
export async function usageSummary(month, { env = process.env } = {}) {
  const rows = await find(COLLECTION, (row) => String(row.day).startsWith(month));
  const prices = { input: price('AGENT_PRICE_INPUT', env), cached: price('AGENT_PRICE_CACHED', env), output: price('AGENT_PRICE_OUTPUT', env) };
  const cost = (row) =>
    prices.input === null || prices.output === null
      ? null
      : Math.round((((row.input - row.cached) * prices.input + row.cached * (prices.cached ?? prices.input) + row.output * prices.output) / 1e6) * 10000) / 10000;
  const total = { calls: 0, turns: 0, quick: 0, input: 0, cached: 0, output: 0 };
  const people = new Map();
  for (const row of rows) {
    for (const key of Object.keys(total)) total[key] += Number(row[key]) || 0;
    const person = people.get(row.userId) ?? { userId: row.userId, role: row.role, department: row.department, days: 0, calls: 0, turns: 0, quick: 0, input: 0, cached: 0, output: 0 };
    person.days += 1;
    for (const key of ['calls', 'turns', 'quick', 'input', 'cached', 'output']) person[key] += Number(row[key]) || 0;
    people.set(row.userId, person);
  }
  const list = [...people.values()].map((person) => ({ ...person, cost: cost(person), tokensPerTurn: person.turns ? Math.round((person.input + person.output) / person.turns) : null }));
  list.sort((left, right) => right.input + right.output - (left.input + left.output));
  return {
    month,
    prices,
    total: { ...total, cost: cost(total), people: list.length, tokensPerTurn: total.turns ? Math.round((total.input + total.output) / total.turns) : null },
    people: list,
  };
}
