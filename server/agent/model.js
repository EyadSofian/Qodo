/**
 * Which language model the Qodo agent runs on.
 *
 * Provider-agnostic on purpose: the key the owner brings decides the provider,
 * and nothing else in the agent changes. Configured only from the environment
 * (Railway variables), never from a request.
 *
 *   AGENT_PROVIDER   openai | anthropic   (default: anthropic when only an
 *                                          Anthropic key is present, else openai)
 *   AGENT_API_KEY    the key; falls back to OPENAI_API_KEY / ANTHROPIC_API_KEY
 *   AGENT_MODEL      model id; defaults below
 *   AGENT_BASE_URL   an OpenAI-compatible endpoint (OpenRouter, Azure, a gateway)
 *   AGENT_TEMPERATURE  sampling temperature for non-reasoning models (default 0.2)
 *   AGENT_REASONING_EFFORT  for reasoning models (gpt-5 family, o-series):
 *                    minimal | low | medium | high (default medium — measured on
 *                    2026-12-07 it was the setting that batched independent
 *                    tool calls in one step instead of one per round trip)
 *
 *   AGENT_LITE_MODEL a cheaper model (same provider and key) for the simple
 *                    personal requests the chat routes to the lite path — make a
 *                    task, a reminder, "what's on me" (./chatAgent.js). Unset:
 *                    every request uses AGENT_MODEL, as before.
 *   AGENT_LITE_REASONING_EFFORT  effort on the lite path (default low)
 *
 * OpenAI caches a repeated prompt prefix by itself; `cacheKey` (one per role and
 * department, whose prefixes match) keeps those requests on the same cache.
 *
 * OpenAI's gpt-5 family only accepts function tools together with reasoning
 * on the Responses API, so those models are sent there.
 *
 * The agent is off until a key is present — the in-app assistant then answers
 * "not configured" instead of failing.
 */

import { ChatAnthropic } from '@langchain/anthropic';
import { ChatOpenAI } from '@langchain/openai';

const DEFAULT_MODEL = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-4o-mini',
};

export function agentConfig(env = process.env) {
  const explicit = String(env.AGENT_PROVIDER || '').trim().toLowerCase();
  const provider =
    explicit === 'anthropic' || explicit === 'openai'
      ? explicit
      : !env.AGENT_API_KEY && !env.OPENAI_API_KEY && env.ANTHROPIC_API_KEY
        ? 'anthropic'
        : 'openai';
  const apiKey =
    env.AGENT_API_KEY || (provider === 'anthropic' ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY) || '';
  const model = String(env.AGENT_MODEL || (provider === 'openai' ? env.OPENAI_MODEL : '') || DEFAULT_MODEL[provider]).trim();
  const temperature = Number.isFinite(Number(env.AGENT_TEMPERATURE)) ? Number(env.AGENT_TEMPERATURE) : 0.2;
  const effort = ['minimal', 'low', 'medium', 'high'].includes(String(env.AGENT_REASONING_EFFORT)) ? String(env.AGENT_REASONING_EFFORT) : 'medium';
  const liteModel = String(env.AGENT_LITE_MODEL || '').trim();
  const liteEffort = ['minimal', 'low', 'medium', 'high'].includes(String(env.AGENT_LITE_REASONING_EFFORT)) ? String(env.AGENT_LITE_REASONING_EFFORT) : 'low';
  return {
    enabled: Boolean(apiKey),
    provider,
    model,
    apiKey,
    baseURL: env.AGENT_BASE_URL || undefined,
    temperature,
    effort,
    liteModel,
    liteEffort,
  };
}

/** The same configuration on the lite model, or null when no lite model is set. */
export function liteConfig(config = agentConfig()) {
  if (!config.enabled || !config.liteModel) return null;
  if (Date.now() < liteMissingUntil) return null;
  return { ...config, model: config.liteModel, effort: config.liteEffort };
}

/*
 * The lite model can disappear under us: OpenAI retired gpt-5-mini (HTTP 404
 * "model … has been deprecated") while AGENT_LITE_MODEL still named it, and
 * every lite turn, morning message and group reading failed. When that
 * happens, everything moves to the main model for six hours (and says so in
 * the log) instead of failing; the call that hit it is retried there.
 */
let liteMissingUntil = 0;
const MODEL_GONE = /model[^\n]{0,80}(deprecated|does not exist|not found|retired)|model_not_found/i;

/** True (and the lite model is set aside) when `error` says the model itself is gone. */
export function liteModelGone(error) {
  if (!MODEL_GONE.test(String(error?.message ?? '')) && error?.code !== 'model_not_found') return false;
  if (Date.now() >= liteMissingUntil) console.warn(`[agent] lite model ${agentConfig().liteModel} is unavailable — using ${agentConfig().model} for 6 h. Set AGENT_LITE_MODEL to a current model. (${String(error?.message ?? '').slice(0, 120)})`);
  liteMissingUntil = Date.now() + 6 * 3600_000;
  return true;
}

/**
 * `run(config)` on the lite model when there is one, and again on the main
 * model if the lite one turned out to be gone.
 */
export async function withLiteFallback(run, { effort } = {}) {
  const lite = liteConfig();
  const main = agentConfig();
  const pick = (config) => (effort ? { ...config, effort } : config);
  if (!lite) return run(pick(main));
  try {
    return await run(pick(lite));
  } catch (error) {
    if (!liteModelGone(error)) throw error;
    return run(pick(main));
  }
}

/** Reasoning models reject a temperature; leave sampling to them. */
const isReasoningModel = (model) => /^(o\d|gpt-5)/i.test(model);

export function createChatModel(config = agentConfig(), { cacheKey } = {}) {
  if (!config.enabled) throw Object.assign(new Error('agent_not_configured'), { code: 'agent_not_configured' });
  if (config.provider === 'anthropic') {
    return new ChatAnthropic({
      apiKey: config.apiKey,
      model: config.model,
      maxTokens: 4096,
      temperature: config.temperature,
      streaming: true,
      maxRetries: 2,
    });
  }
  const reasoning = isReasoningModel(config.model);
  return new ChatOpenAI({
    apiKey: config.apiKey,
    model: config.model,
    streaming: true,
    maxRetries: 2,
    ...(reasoning ? { reasoning: { effort: config.effort }, useResponsesApi: !config.baseURL } : { temperature: config.temperature }),
    ...(config.baseURL ? { configuration: { baseURL: config.baseURL } } : {}),
    ...(cacheKey && !config.baseURL ? { promptCacheKey: String(cacheKey).slice(0, 64) } : {}),
  });
}
