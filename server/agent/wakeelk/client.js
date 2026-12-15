/**
 * A small client for Wakeelk's Bridge API (docs/04-contracts/bridge-api.openapi.yaml
 * in the Wakeelk repo, version 2026-11-01): send one user message, wait for
 * the turn, read the bot's messages back.
 *
 * Two Wakeelk agents answer Mosaed (see wakeelk/README.md): the main one and
 * the lite one, each behind its own Bridge connection and key. Which one a
 * turn goes to is decided here in Qodo, by the same router as today.
 *
 * Configuration (names only; values live on Railway):
 *   WAKEELK_BRIDGE_URL        e.g. https://api.<wakeelk host>/v1/bridge
 *   WAKEELK_MOSAED_KEY        Bridge key of the main agent's connection
 *   WAKEELK_MOSAED_LITE_KEY   Bridge key of the lite agent's connection (optional: lite turns then go to the main agent)
 *   WAKEELK_TIMEOUT_MS        whole-turn limit, default 150 000 (a creatives read can take 2.5 minutes)
 */

const WAIT_SECONDS = 55; // the Bridge's longest `wait`
const POLL_MS = 800;

export function wakeelkConfig() {
  const url = String(process.env.WAKEELK_BRIDGE_URL || '').trim().replace(/\/+$/, '');
  const fullKey = String(process.env.WAKEELK_MOSAED_KEY || '').trim();
  const liteKey = String(process.env.WAKEELK_MOSAED_LITE_KEY || '').trim();
  const okUrl = /^https:\/\//.test(url) || (process.env.NODE_ENV !== 'production' && /^http:\/\/127\.0\.0\.1:\d+/.test(url));
  return {
    enabled: Boolean(okUrl && fullKey),
    url,
    keys: { full: fullKey, lite: liteKey || fullKey },
    hasLite: Boolean(liteKey),
    timeoutMs: Math.max(10_000, Number(process.env.WAKEELK_TIMEOUT_MS) || 150_000),
  };
}

class WakeelkError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call(config, tier, method, pathname, { body, headers = {}, signal } = {}) {
  const response = await fetch(`${config.url}${pathname}`, {
    method,
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${config.keys[tier] || config.keys.full}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) throw new WakeelkError(`Wakeelk ${method} ${pathname.split('?')[0]} → ${response.status} ${data?.code ?? ''}`.trim(), { status: response.status, code: data?.code });
  return data;
}

/** Waits for a turn that outlived `wait` by polling GET /turns/{id}. */
async function settle(config, tier, first, deadline) {
  let result = first;
  while (result && result.status === 'running') {
    if (Date.now() > deadline) throw new WakeelkError('Wakeelk turn timed out', { code: 'timeout' });
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    result = await call(config, tier, 'GET', `/turns/${encodeURIComponent(result.turnId)}`, { signal: AbortSignal.timeout(15_000) });
  }
  return result;
}

/**
 * One user message → the finished turn (TurnResult). `user` is the Bridge
 * UserData: name, email, locale, attributes, and the per-user credential.
 */
export async function sendTurn({ tier, conversationId, userId, user, text, metadata, idempotencyKey, config = wakeelkConfig() }) {
  const deadline = Date.now() + config.timeoutMs;
  const first = await call(config, tier, 'POST', `/conversations/${encodeURIComponent(conversationId)}/messages?wait=${WAIT_SECONDS}`, {
    body: { userId, user, message: { type: 'text', text }, ...(metadata ? { metadata } : {}) },
    headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
    signal: AbortSignal.timeout(Math.min(config.timeoutMs, (WAIT_SECONDS + 10) * 1000)),
  });
  // 202 (queued, no wait) or 200 with status running → poll the turn.
  return settle(config, tier, first?.status === 'queued' ? { ...first, status: 'running' } : first, deadline);
}

/** An inbound event (e.g. agent.approval) → the finished turn it starts. */
export async function sendEvent({ tier, conversationId, userId, user, name, payload, config = wakeelkConfig() }) {
  const deadline = Date.now() + config.timeoutMs;
  const first = await call(config, tier, 'POST', `/conversations/${encodeURIComponent(conversationId)}/events?wait=${WAIT_SECONDS}`, {
    body: { userId, ...(user ? { user } : {}), name, payload },
    signal: AbortSignal.timeout(Math.min(config.timeoutMs, (WAIT_SECONDS + 10) * 1000)),
  });
  return settle(config, tier, first?.status === 'queued' ? { ...first, status: 'running' } : first, deadline);
}

/**
 * What a finished turn says, in Mosaed's terms:
 *   text     the bot's text messages, joined (```qodo blocks still inside — the caller extracts them as today)
 *   blocks   structured blocks the bot sent as a `custom` message named `qodo.blocks` (ADR-108)
 *   approval the actions waiting for a yes: [{ callId, name, args }] (status `waiting`)
 *   failed   the turn failed on Wakeelk's side
 */
export function readTurn(result) {
  const messages = Array.isArray(result?.messages) ? result.messages : [];
  const texts = [];
  const blocks = [];
  for (const message of messages) {
    const payload = message?.payload ?? {};
    if (payload.type === 'text' && payload.text) texts.push(String(payload.text));
    if (payload.type === 'custom' && payload.name === 'qodo.blocks' && Array.isArray(payload.data)) blocks.push(...payload.data);
  }
  const events = Array.isArray(result?.events) ? result.events : [];
  const approvalEvent = events.find((event) => /approval[._]required$/.test(String(event?.type ?? '')));
  const actions = approvalEvent?.data?.actions ?? approvalEvent?.actions ?? [];
  const approval = result?.status === 'waiting' && Array.isArray(actions) && actions.length
    ? actions.map((action) => ({ callId: String(action.callId), name: String(action.tool ?? action.name ?? ''), args: action.input ?? action.args ?? {} }))
    : null;
  return { text: texts.join('\n\n').trim(), blocks, approval, failed: result?.status === 'failed', status: result?.status ?? 'unknown' };
}

export { WakeelkError };
