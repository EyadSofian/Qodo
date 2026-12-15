/**
 * Mosaed's brain on Wakeelk — the same turn as server/agent/chatAgent.js, with
 * only the model loop moved.
 *
 * MOSAED_BACKEND=local (default) changes nothing. MOSAED_BACKEND=wakeelk sends
 * the model part of each turn to Wakeelk; everything around it stays here and
 * behaves as today:
 *   - the no-model answers («مهامي», «رصيد اجازاتي», «بصمتي», «تفاصيل فلان») answer first, here;
 *   - the lite/full router (wantsLite, check-in waiting) picks the Wakeelk agent;
 *   - the reply comes back in the same shape: { text, pendingAction, blocks, files };
 *   - the two dashboard writes that still wait for «موافق» in chat wait the same way;
 *   - per-person queue, rate limit, typing indicator, voice, groups, seen-by,
 *     notifications and the check-in greeting/summary stay in Qodo untouched.
 * Every tool runs here as the person (server/routes/agentTools.js), named by a
 * per-turn credential Wakeelk forwards and the model never sees.
 *
 * MOSAED_WAKEELK_USERS (optional): comma-separated e-mails — only they go to
 * Wakeelk, everyone else stays local (a pilot). If a Wakeelk turn fails, the
 * same turn is answered by the in-house agent (MOSAED_WAKEELK_FALLBACK=off to
 * see the failure instead), so nobody is left without an answer.
 */

import { personSection, litePersonSection } from '../prompt.js';
import { checkinPromptSection, getDay, getPrefs, setPrefs, nowClock, toChatText } from '../checkins.js';
import { quickReply } from '../quickReplies.js';
import { recordTurn } from '../usage.js';
import { actionsAsText, describeActions } from '../actions.js';
import { extractBlocks } from '../../../shared/chat/blocks.js';
import { tidyFigures } from '../reportFile.js';
import { mintToolCredential } from './credential.js';

/** A turn's credential: Wakeelk's longest turn is 180 s; ten minutes leaves room for a slow queue. */
const CREDENTIAL_SECONDS = 600;
import { takeTurnFiles, takeTurnWrites } from './outbox.js';
import { readTurn, sendEvent, sendTurn, wakeelkConfig } from './client.js';

/** 'wakeelk' or 'local' for this person. */
export function mosaedBackend(user) {
  if (String(process.env.MOSAED_BACKEND || 'local').trim().toLowerCase() !== 'wakeelk') return 'local';
  if (!wakeelkConfig().enabled) return 'local';
  const pilot = String(process.env.MOSAED_WAKEELK_USERS || '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (pilot.length && !pilot.includes(String(user?.email || '').toLowerCase())) return 'local';
  return 'wakeelk';
}

export const fallbackEnabled = () => String(process.env.MOSAED_WAKEELK_FALLBACK || 'on').trim().toLowerCase() !== 'off';

/* ── what the agent is told about the person (ADR-107 end-user attributes) ── */

/** ADR-107 renders the user's data as one JSON block of at most 4 000 characters, cut at a key: keep well inside it. */
export const CONTEXT_BUDGET = 3_800;

/** The per-turn part of today's system prompt, word for word; the fixed part is the Wakeelk agent's instructions. */
export async function personContext(user, { tier, now = nowClock(), readOnly = false, dialect = null, sections = {}, recent = [] } = {}) {
  // The check-in's "How to run it" rules are the same for everyone: they sit in the agents' instructions (./spec.js).
  const checkin = (options) => checkinPromptSection(user, { now, rules: false, clock: false, ...options });
  const parts = tier === 'lite'
    ? [litePersonSection(user), await checkin()]
    : [await personSection(user, { path: '/chat', compact: true }), readOnly ? sections.scheduledRun : '', readOnly ? '' : await checkin()];
  if (dialect === 'fusha' && sections.fusha) parts.push(sections.fusha);
  const base = parts.filter(Boolean).join('\n\n');
  if (!recent.length) return base;
  // What was said just before, newest first, in whatever room the block has left (ADR-107 caps it).
  const heading = '## Just before this message (answered outside this conversation — use it as context)';
  const room = CONTEXT_BUDGET - 400 - JSON.stringify(base).length - JSON.stringify(heading).length;
  const lines = [];
  let used = 0;
  for (const entry of [...recent].reverse()) {
    const line = `${entry.role === 'user' ? 'They' : 'You'}: ${entry.text.slice(0, entry.role === 'user' ? 200 : 900)}`;
    const cost = JSON.stringify(line).length + 2;
    if (used + cost > room) break;
    lines.unshift(line);
    used += cost;
  }
  return lines.length ? `${base}\n\n${heading}\n${lines.join('\n')}` : base;
}

/** Bridge UserData for this person: identity, the context, and the tool credential. */
export function endUser(user, context, credential) {
  const size = JSON.stringify({ context, user: user.id, role: user.role, department: user.department, name: user.name, email: user.email }).length;
  if (size > CONTEXT_BUDGET) console.warn('[agent] Mosaed context over the Wakeelk budget', JSON.stringify({ user: user.id, chars: size }));
  return {
    name: user.name,
    email: String(user.email || '').toLowerCase(),
    locale: 'ar-EG',
    attributes: {
      qodo_user_id: String(user.id),
      role: user.role ?? 'member',
      department: user.department ?? 'general',
      qodo_context: context,
    },
    // ADR-107 §2: sealed by Wakeelk, sent only as the X-Qodo-User-Token header
    // of Qodo's tools (`{ endUser: "credential" }`), never in the model's context.
    credential: { value: credential.token, expiresAt: new Date(Date.now() + CREDENTIAL_SECONDS * 1000).toISOString() },
  };
}

/* ── memory shared across the two agents and the no-model answers ── */

/**
 * Wakeelk keeps each agent's conversation; today the lite and full paths share
 * one thread, and the no-model answers are written into it. So what happened
 * outside the agent a turn goes to — a quick answer, or turns on the other
 * agent — is handed to it with the next message (the last few lines only).
 */
const recentByThread = new Map(); // threadId → [{ tier, role, text }]
const RECENT_KEEP = 8;

function remember(threadId, tier, role, text) {
  const list = recentByThread.get(threadId) ?? [];
  list.push({ tier, role, text: String(text || '').slice(0, 900) });
  while (list.length > RECENT_KEEP) list.shift();
  if (recentByThread.size > 5000) recentByThread.clear();
  recentByThread.set(threadId, list);
}

/** The lines since `tier` last spoke in this thread. */
function recentFor(threadId, tier) {
  const list = recentByThread.get(threadId) ?? [];
  let start = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].tier === tier) { start = i + 1; break; }
  return list.slice(start).slice(-6);
}

/* ── the turn ─────────────────────────────────────────────────────────── */

const pendingKey = 'wakeelkPending';

async function pendingFor(user, conversation) {
  const prefs = await getPrefs(user.id);
  return prefs?.[pendingKey]?.[conversation] ?? null;
}

async function setPending(user, conversation, value) {
  const prefs = await getPrefs(user.id);
  const all = { ...(prefs?.[pendingKey] ?? {}) };
  if (value) all[conversation] = value;
  else delete all[conversation];
  // Never more than a few open questions per person.
  const keys = Object.keys(all);
  for (const key of keys.slice(0, Math.max(0, keys.length - 10))) delete all[key];
  await setPrefs(user.id, { [pendingKey]: all });
}

/**
 * The Wakeelk brain. `helpers` are chatAgent's own (wantsLite, isApproval,
 * isRefusal, sections) so both brains use one router and one yes/no parser.
 */
export function createWakeelkBrain({ helpers, log = console, send = sendTurn, event = sendEvent, mint = mintToolCredential } = {}) {
  const { wantsLite, isApproval, isRefusal, sections } = helpers;

  async function threadOf(user, conversationId, now) {
    if (typeof conversationId === 'string' && /^[0-9a-f-]{36}$/i.test(conversationId)) return `qodo:${user.id}:c:${conversationId}`;
    const { threadEpoch } = await getPrefs(user.id);
    return `qodo:${user.id}:d:${now.day}${threadEpoch ? `:${threadEpoch}` : ''}`;
  }

  /** One message to one Wakeelk agent, as the person. */
  async function ask(user, { tier, thread, text, now, readOnly = false, dialect = null, approval = null }) {
    const scope = readOnly ? 'read' : tier === 'lite' && wakeelkConfig().hasLite ? 'lite' : 'full';
    const agentTier = scope === 'lite' ? 'lite' : 'full';
    const conversation = `${thread}:${agentTier}`;
    const credential = await mint(user, { conversationId: conversation, scope, seconds: CREDENTIAL_SECONDS });
    try {
      const context = await personContext(user, { tier: agentTier, now, readOnly, dialect, sections, recent: approval ? [] : recentFor(thread, agentTier) });
      const userData = endUser(user, context, credential);
      const common = { tier: agentTier, conversationId: conversation, userId: `qodo:${user.id}`, user: userData };
      const result = approval
        ? await event({ ...common, name: 'agent.approval', payload: { decisions: approval } })
        : await send({ ...common, text, metadata: { now: `${now.day} ${now.time} Cairo`, surface: dialect === 'fusha' ? 'telegram' : 'mosaed', ...(readOnly ? { readOnly } : {}) } });
      const read = readTurn(result);
      if (read.failed) throw Object.assign(new Error('wakeelk_turn_failed'), { code: 'wakeelk_turn_failed' });
      return { ...read, conversation, files: takeTurnFiles(credential.jti), agentTier };
    } catch (error) {
      // Something already changed (a task, a message…): answering again locally could do it twice.
      error.wroteSomething = takeTurnWrites(credential.jti) > 0;
      takeTurnFiles(credential.jti);
      throw error;
    } finally {
      takeTurnWrites(credential.jti);
      credential.release();
    }
  }

  /** The reply, in the bridge's shape. */
  async function shape(user, thread, out, { pendingConversation } = {}) {
    const { text: words, blocks: inline } = extractBlocks(out.text);
    const blocks = [...inline, ...out.blocks];
    const said = toChatText(words, 7800, { keepBold: true });
    if (out.approval) {
      await setPending(user, pendingConversation, { tier: out.agentTier, conversation: out.conversation, actions: out.approval, at: Date.now() });
      const actions = actionsAsText(await describeActions(out.approval.map(({ name, args }) => ({ name, args })), 'ar'));
      return { text: [said, `هعمل الآتي:\n${actions}`, 'اضغط «موافق» عشان أنفّذ، أو قولّي تعدّل إيه.'].filter(Boolean).join('\n\n'), pendingAction: true, blocks, files: out.files };
    }
    return { text: said || (out.files.length ? '📎' : '…'), pendingAction: false, blocks, files: out.files };
  }

  async function turn(user, text, { conversationId, dialect = null } = {}) {
    const now = nowClock();
    const thread = await threadOf(user, conversationId, now);
    const waiting = await pendingFor(user, thread);

    if (waiting) {
      // Same rule as today: a plain yes runs it; anything else declines it, and
      // anything but a plain no is then answered as a new message.
      const yes = isApproval(text);
      await setPending(user, thread, null);
      await recordTurn(user);
      const decisions = waiting.actions.map((action) => ({ callId: action.callId, decision: yes ? 'approve' : 'reject' }));
      const resumed = await ask(user, { tier: waiting.tier, thread, text, now, dialect, approval: decisions });
      if (yes || isRefusal(text)) {
        remember(thread, resumed.agentTier, 'user', text);
        remember(thread, resumed.agentTier, 'assistant', resumed.text);
        return shape(user, thread, resumed, { pendingConversation: thread });
      }
    } else {
      const quick = await quickReply(user, text, { log });
      if (quick) {
        remember(thread, 'quick', 'user', text);
        remember(thread, 'quick', 'assistant', quick.text);
        await recordTurn(user, { quick: true });
        return { text: toChatText(quick.text, 7800, { keepBold: true }), pendingAction: false, blocks: quick.blocks ?? [] };
      }
    }

    const checkinWaiting = ['awaiting_plan', 'awaiting_update'].includes((await getDay(user.id, now.day).catch(() => null))?.state);
    const tier = wantsLite(text, { checkinWaiting }) ? 'lite' : 'full';
    if (!waiting) await recordTurn(user);
    const out = await ask(user, { tier, thread, text, now, dialect });
    remember(thread, out.agentTier, 'user', text);
    remember(thread, out.agentTier, 'assistant', out.text);
    return shape(user, thread, out, { pendingConversation: thread });
  }

  /** A scheduled report: the main agent, read-only, on a conversation of its own. */
  async function scheduledReport(user, prompt, schedule) {
    const now = nowClock();
    const thread = `qodo:${user.id}:schedule:${schedule.id}:${now.day}:${Date.now()}`;
    await recordTurn(user);
    const out = await ask(user, { tier: 'full', thread, text: prompt, now, readOnly: true });
    const { text: words, blocks } = extractBlocks(out.text);
    return { text: tidyFigures(toChatText(words, 7600, { keepBold: true })), blocks: [...blocks, ...out.blocks], files: out.files };
  }

  return { turn, scheduledReport };
}
