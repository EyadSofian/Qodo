/**
 * Qodo Chat — client state.
 *
 * One store for the whole chat: people, conversations, loaded message windows,
 * room details, typing and presence. The server is the source of truth; this
 * holds what the screen needs and applies live events to it. Every update is
 * immutable, so React's `useSyncExternalStore` sees exactly what changed.
 *
 * Message windows: a conversation's loaded messages are a contiguous run of
 * sequence numbers. `atLatest` says whether that run reaches the newest
 * message — after jumping to an old search hit it does not, and live messages
 * are then *not* appended (they would leave a hole); "jump to latest" reloads.
 */

import { useSyncExternalStore } from 'react';
import { chatApi, ChatApiError } from './api';
import type {
  Bootstrap,
  Capabilities,
  ChatFile,
  ChatTask,
  Conversation,
  ConversationDetail,
  Message,
  Person,
  Settings,
} from './types';

export interface MessageWindow {
  items: Message[];
  hasOlder: boolean;
  atLatest: boolean;
  loading: boolean;
  floorSeq: number;
  /** Bumped when the window is replaced, so the view re-anchors its scroll. */
  version: number;
  /** A message to scroll to and flash once. */
  focusId: string | null;
}

export interface ChatState {
  status: 'loading' | 'ready' | 'error' | 'unavailable' | 'signedOut';
  error: string | null;
  me: Person | null;
  people: Record<string, Person>;
  peopleList: Person[];
  conversations: Record<string, Conversation>;
  windows: Record<string, MessageWindow>;
  details: Record<string, ConversationDetail>;
  typing: Record<string, Record<string, number>>;
  settings: Settings | null;
  capabilities: Capabilities | null;
  assistantId: string;
  activeId: string | null;
  /** Kept per conversation so switching away and back keeps an unsent draft. */
  drafts: Record<string, string>;
}

const initial: ChatState = {
  status: 'loading',
  error: null,
  me: null,
  people: {},
  peopleList: [],
  conversations: {},
  windows: {},
  details: {},
  typing: {},
  settings: null,
  capabilities: null,
  assistantId: 'qodo-chat-assistant',
  activeId: null,
  drafts: {},
};

let state: ChatState = initial;
const listeners = new Set<() => void>();

function set(updater: (current: ChatState) => ChatState) {
  const next = updater(state);
  if (next === state) return;
  state = next;
  listeners.forEach((listener) => listener());
}

export const getChatState = () => state;
export function subscribeStore(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Select a slice. The selector must return something already in the state. */
export function useChat<T>(selector: (current: ChatState) => T): T {
  return useSyncExternalStore(subscribeStore, () => selector(state), () => selector(initial));
}

/* ── helpers ───────────────────────────────────────────────────────── */

const emptyWindow = (): MessageWindow => ({
  items: [],
  hasOlder: false,
  atLatest: true,
  loading: false,
  floorSeq: 0,
  version: 0,
  focusId: null,
});

function patchConversation(id: string, patch: Partial<Conversation>) {
  set((current) => {
    const existing = current.conversations[id];
    if (!existing) return current;
    return { ...current, conversations: { ...current.conversations, [id]: { ...existing, ...patch } } };
  });
}

function patchWindow(id: string, patch: Partial<MessageWindow> | ((window: MessageWindow) => Partial<MessageWindow>)) {
  set((current) => {
    const window = current.windows[id] ?? emptyWindow();
    const changes = typeof patch === 'function' ? patch(window) : patch;
    return { ...current, windows: { ...current.windows, [id]: { ...window, ...changes } } };
  });
}

/** Insert or replace by id, matching an optimistic copy by client id, kept in seq order. */
function upsert(items: Message[], message: Message): Message[] {
  const index = items.findIndex(
    (entry) => entry.id === message.id || (message.clientId && entry.pending && entry.clientId === message.clientId)
  );
  if (index !== -1) {
    const next = items.slice();
    next[index] = { ...message, pending: undefined };
    return next.sort(bySeq);
  }
  return [...items, message].sort(bySeq);
}

function bySeq(a: Message, b: Message) {
  // Optimistic messages have no number yet and belong at the end.
  const sa = a.pending ? Number.MAX_SAFE_INTEGER : a.seq;
  const sb = b.pending ? Number.MAX_SAFE_INTEGER : b.seq;
  return sa - sb;
}

function mentionsMe(message: Message, meId: string) {
  return message.mentions.includes(meId) || message.mentionAll;
}

/* ── loading ───────────────────────────────────────────────────────── */

// A 401 on load is double-checked in api.ts before the login screen shows; if
// that check found the session alive, load once more instead of waiting forever.
let signedOutRetry = false;

export async function bootstrap() {
  try {
    const data = await chatApi.get<Bootstrap>('/bootstrap');
    signedOutRetry = false;
    try {
      // Which account this phone was signed in as: the drop report names it when the cookie is gone.
      localStorage.setItem('qc.account', data.me.id);
    } catch {
      /* private mode */
    }
    set((current) => ({
      ...current,
      status: 'ready',
      error: null,
      me: data.me,
      people: Object.fromEntries(data.people.map((person) => [person.id, person])),
      peopleList: data.people,
      conversations: Object.fromEntries(data.conversations.map((entry) => [entry.id, entry])),
      settings: data.settings,
      capabilities: data.capabilities,
      assistantId: data.assistantId,
    }));
  } catch (error) {
    const apiError = error as ChatApiError;
    set((current) => ({
      ...current,
      status: apiError.status === 401 ? 'signedOut' : apiError.status === 503 ? 'unavailable' : 'error',
      error: apiError.code ?? 'error',
    }));
    if (apiError.status === 401 && !signedOutRetry) {
      signedOutRetry = true;
      setTimeout(() => {
        if (state.status === 'signedOut') void bootstrap();
      }, 4000);
    }
  }
}

/** After a reconnect: refresh the list and fill any gap in the open conversation. */
export async function resync() {
  if (state.status !== 'ready') return bootstrap();
  try {
    const { conversations } = await chatApi.get<{ conversations: Conversation[] }>('/conversations');
    set((current) => ({ ...current, conversations: Object.fromEntries(conversations.map((entry) => [entry.id, entry])) }));
    const { online } = await chatApi.get<{ online: string[] }>('/presence');
    const onlineSet = new Set(online);
    set((current) => {
      const people = { ...current.people };
      for (const id of Object.keys(people)) people[id] = { ...people[id], online: onlineSet.has(id) };
      return { ...current, people, peopleList: current.peopleList.map((person) => people[person.id] ?? person) };
    });
    const active = state.activeId;
    if (active && state.windows[active]?.atLatest) await loadNewer(active);
  } catch {
    /* the next reconnect tries again */
  }
}

export async function loadLatest(id: string) {
  patchWindow(id, { loading: true });
  try {
    const page = await chatApi.get<{ messages: Message[]; hasOlder: boolean; floorSeq: number }>(
      `/conversations/${id}/messages?limit=50`
    );
    patchWindow(id, (window) => ({
      // Keep optimistic sends that have not been confirmed yet.
      items: [...page.messages, ...window.items.filter((entry) => entry.pending)].sort(bySeq),
      hasOlder: page.hasOlder,
      floorSeq: page.floorSeq,
      atLatest: true,
      loading: false,
      version: window.version + 1,
    }));
  } catch (error) {
    patchWindow(id, { loading: false });
    throw error;
  }
}

async function loadNewer(id: string) {
  const window = state.windows[id];
  const last = window?.items.filter((entry) => !entry.pending).at(-1);
  if (!last) return loadLatest(id);
  const page = await chatApi.get<{ messages: Message[] }>(`/conversations/${id}/messages?after=${last.seq}&limit=100`);
  patchWindow(id, (current) => {
    let items = current.items;
    for (const message of page.messages) items = upsert(items, message);
    return { items };
  });
}

export async function loadOlder(id: string) {
  const window = state.windows[id];
  if (!window || window.loading || !window.hasOlder) return;
  const first = window.items.find((entry) => !entry.pending);
  if (!first) return;
  patchWindow(id, { loading: true });
  try {
    const page = await chatApi.get<{ messages: Message[]; hasOlder: boolean }>(
      `/conversations/${id}/messages?before=${first.seq}&limit=50`
    );
    patchWindow(id, (current) => ({
      items: [...page.messages, ...current.items],
      hasOlder: page.hasOlder,
      loading: false,
    }));
  } catch {
    patchWindow(id, { loading: false });
  }
}

/** Open a conversation at one message (search hit, pin, reply, link). */
export async function loadAround(id: string, seq: number | undefined, messageId: string | null) {
  const window = state.windows[id];
  const loaded = window?.items.find((entry) => (seq ? entry.seq === seq : entry.id === messageId));
  if (loaded) {
    patchWindow(id, { focusId: loaded.id });
    return;
  }
  patchWindow(id, { loading: true });
  const page = await chatApi.get<{ messages: Message[]; hasOlder: boolean; floorSeq: number }>(
    seq ? `/conversations/${id}/messages?around=${seq}&limit=60` : `/conversations/${id}/messages?aroundId=${encodeURIComponent(messageId ?? '')}&limit=60`
  );
  const conversation = state.conversations[id];
  const lastSeq = conversation?.lastSeq ?? 0;
  patchWindow(id, (current) => ({
    items: page.messages,
    hasOlder: page.hasOlder,
    floorSeq: page.floorSeq,
    atLatest: (page.messages.at(-1)?.seq ?? 0) >= lastSeq,
    loading: false,
    version: current.version + 1,
    focusId: page.messages.find((entry) => entry.id === messageId || (seq !== undefined && entry.seq === seq))?.id ?? null,
  }));
}

export function clearFocus(id: string) {
  patchWindow(id, { focusId: null });
}

export async function loadDetail(id: string) {
  const detail = await chatApi.get<ConversationDetail>(`/conversations/${id}`);
  set((current) => ({
    ...current,
    details: { ...current.details, [id]: detail },
    conversations: { ...current.conversations, [id]: detail.conversation },
  }));
  return detail;
}

/** Fetch one conversation's list entry after a change, or drop it if we lost access. */
export async function refreshConversation(id: string) {
  try {
    const detail = await chatApi.get<ConversationDetail>(`/conversations/${id}`);
    set((current) => ({
      ...current,
      conversations: { ...current.conversations, [id]: detail.conversation },
      details: current.details[id] || current.activeId === id ? { ...current.details, [id]: detail } : current.details,
    }));
  } catch (error) {
    if ((error as ChatApiError).status === 404) removeConversation(id);
  }
}

export function removeConversation(id: string) {
  set((current) => {
    const conversations = { ...current.conversations };
    delete conversations[id];
    const windows = { ...current.windows };
    delete windows[id];
    return { ...current, conversations, windows, activeId: current.activeId === id ? null : current.activeId };
  });
}

export function upsertConversation(conversation: Conversation) {
  set((current) => ({ ...current, conversations: { ...current.conversations, [conversation.id]: conversation } }));
}

export function setActive(id: string | null) {
  set((current) => (current.activeId === id ? current : { ...current, activeId: id }));
}

export function setDraft(id: string, text: string) {
  set((current) => (current.drafts[id] === text ? current : { ...current, drafts: { ...current.drafts, [id]: text } }));
}

export function setSettings(settings: Settings) {
  set((current) => ({ ...current, settings }));
}

/* ── sending ───────────────────────────────────────────────────────── */

function newClientId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export interface Outgoing {
  body: string;
  replyTo?: Message | null;
  files?: ChatFile[];
}

/**
 * Send with an optimistic copy. The copy is replaced by the stored message
 * from whichever arrives first — the POST response or the live event — and is
 * marked failed (with retry) if the POST fails.
 */
export async function sendMessage(id: string, outgoing: Outgoing, clientId = newClientId()) {
  const me = state.me;
  if (!me) return;
  const optimistic: Message = {
    id: `pending-${clientId}`,
    clientId,
    conversationId: id,
    seq: 0,
    senderId: me.id,
    kind: 'text',
    body: outgoing.body,
    mentions: [],
    mentionAll: false,
    replyToId: outgoing.replyTo?.id ?? null,
    replyTo: outgoing.replyTo
      ? {
          id: outgoing.replyTo.id,
          seq: outgoing.replyTo.seq,
          senderId: outgoing.replyTo.senderId,
          kind: outgoing.replyTo.kind,
          body: outgoing.replyTo.body.slice(0, 300),
          deleted: Boolean(outgoing.replyTo.deletedAt),
          hasFiles: outgoing.replyTo.files.length > 0,
        }
      : null,
    meta: {},
    createdAt: new Date().toISOString(),
    editedAt: null,
    deletedAt: null,
    reactions: [],
    files: outgoing.files ?? [],
    task: null,
    pinned: false,
    pending: 'sending',
  };
  const window = state.windows[id];
  if (window && !window.atLatest) await loadLatest(id).catch(() => {});
  patchWindow(id, (current) => ({ items: upsert(current.items.filter((entry) => entry.clientId !== clientId), optimistic) }));
  try {
    const { message } = await chatApi.post<{ message: Message }>(`/conversations/${id}/messages`, {
      body: outgoing.body,
      replyToId: outgoing.replyTo?.id,
      fileIds: (outgoing.files ?? []).map((file) => file.id),
      clientId,
    });
    acceptMessage(message);
    return message;
  } catch (error) {
    patchWindow(id, (current) => ({
      items: current.items.map((entry) => (entry.clientId === clientId && entry.pending ? { ...entry, pending: 'failed' } : entry)),
    }));
    throw error;
  }
}

export function retrySend(id: string, message: Message) {
  return sendMessage(
    id,
    { body: message.body, files: message.files, replyTo: null },
    message.clientId
  );
}

export function discardFailed(id: string, clientId: string) {
  patchWindow(id, (current) => ({ items: current.items.filter((entry) => entry.clientId !== clientId) }));
}

/** A stored message reached us (our own POST or a live event). */
/** A message the server made from something other than text (a voice note): shown at once, before its realtime echo. */
export function receiveOwnMessage(message: Message) {
  acceptMessage(message);
}

function acceptMessage(message: Message) {
  const id = message.conversationId;
  const me = state.me;
  const window = state.windows[id];
  if (window && window.atLatest) patchWindow(id, (current) => ({ items: upsert(current.items, message) }));
  const conversation = state.conversations[id];
  if (!conversation) {
    void refreshConversation(id);
    return;
  }
  const isMine = message.senderId === me?.id;
  const counts = message.kind !== 'system' && !isMine && message.seq > (conversation.me?.lastReadSeq ?? 0);
  const alreadyCounted = conversation.lastSeq >= message.seq;
  patchConversation(id, {
    lastSeq: Math.max(conversation.lastSeq, message.seq),
    lastMessage: message.seq >= (conversation.lastMessage?.seq ?? 0) ? message : conversation.lastMessage,
    lastMessageAt: message.seq >= conversation.lastSeq ? message.createdAt : conversation.lastMessageAt,
    unread: counts && !alreadyCounted ? conversation.unread + 1 : conversation.unread,
    unreadMentions:
      counts && !alreadyCounted && me && mentionsMe(message, me.id) ? conversation.unreadMentions + 1 : conversation.unreadMentions,
    me: isMine && conversation.me
      ? { ...conversation.me, lastReadSeq: Math.max(conversation.me.lastReadSeq, message.seq), archivedAt: null }
      : conversation.me,
  });
  // A new message ends that person's typing indicator.
  set((current) => {
    const typing = current.typing[id];
    if (!typing?.[message.senderId]) return current;
    const next = { ...typing };
    delete next[message.senderId];
    return { ...current, typing: { ...current.typing, [id]: next } };
  });
}

function replaceMessage(message: Message) {
  const id = message.conversationId;
  patchWindow(id, (current) => ({
    items: current.items.some((entry) => entry.id === message.id)
      ? current.items.map((entry) => (entry.id === message.id ? message : entry))
      : current.items,
  }));
  const conversation = state.conversations[id];
  if (conversation?.lastMessage?.id === message.id) patchConversation(id, { lastMessage: message });
  const detail = state.details[id];
  if (detail) {
    const pins = message.pinned
      ? detail.pins.some((entry) => entry.id === message.id)
        ? detail.pins.map((entry) => (entry.id === message.id ? message : entry))
        : [message, ...detail.pins]
      : detail.pins.filter((entry) => entry.id !== message.id);
    set((current) => ({ ...current, details: { ...current.details, [id]: { ...detail, pins: message.deletedAt ? pins.filter((entry) => entry.id !== message.id) : pins } } }));
  }
}

export async function editMessage(id: string, messageId: string, body: string) {
  const { message } = await chatApi.patch<{ message: Message }>(`/conversations/${id}/messages/${messageId}`, { body });
  replaceMessage(message);
}

export async function deleteMessage(id: string, messageId: string) {
  const { message } = await chatApi.del<{ message: Message }>(`/conversations/${id}/messages/${messageId}`);
  replaceMessage(message);
}

export async function toggleReaction(id: string, messageId: string, emoji: string) {
  const { message } = await chatApi.post<{ message: Message }>(`/conversations/${id}/messages/${messageId}/reactions`, { emoji });
  replaceMessage(message);
}

export async function setPinned(id: string, messageId: string, pinned: boolean) {
  const { message } = await chatApi.post<{ message: Message }>(`/conversations/${id}/messages/${messageId}/pin`, { pinned });
  replaceMessage(message);
}

/* ── read state ────────────────────────────────────────────────────── */

const readTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Optimistic: the badge clears at once; the server hears about it a moment later. */
export function markRead(id: string, seq: number) {
  const conversation = state.conversations[id];
  if (!conversation?.me || seq <= conversation.me.lastReadSeq) return;
  patchConversation(id, {
    unread: seq >= conversation.lastSeq ? 0 : conversation.unread,
    unreadMentions: seq >= conversation.lastSeq ? 0 : conversation.unreadMentions,
    me: { ...conversation.me, lastReadSeq: seq },
  });
  const pending = readTimers.get(id);
  if (pending) clearTimeout(pending);
  readTimers.set(
    id,
    setTimeout(() => {
      readTimers.delete(id);
      chatApi.post(`/conversations/${id}/read`, { seq: state.conversations[id]?.me?.lastReadSeq ?? seq }).catch(() => {});
    }, 500)
  );
}

export async function markUnread(id: string, seq: number) {
  await chatApi.post(`/conversations/${id}/unread`, { seq });
  await refreshConversation(id);
}

/* ── live events ───────────────────────────────────────────────────── */

const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
function refreshSoon(id: string) {
  const pending = refreshTimers.get(id);
  if (pending) clearTimeout(pending);
  refreshTimers.set(
    id,
    setTimeout(() => {
      refreshTimers.delete(id);
      void refreshConversation(id);
    }, 250)
  );
}

export function applyEvent(name: string, data: unknown) {
  if (state.status !== 'ready') return;
  const payload = data as Record<string, unknown>;
  switch (name) {
    case 'message.created':
      acceptMessage(payload.message as Message);
      break;
    case 'message.updated':
      replaceMessage(payload.message as Message);
      break;
    case 'conversation.updated':
      refreshSoon(String(payload.conversationId));
      break;
    case 'conversation.removed':
      removeConversation(String(payload.conversationId));
      break;
    case 'receipt': {
      const id = String(payload.conversationId);
      const userId = String(payload.userId);
      if (userId === state.me?.id) {
        // Read on another device of mine.
        if (typeof payload.readSeq === 'number') {
          const conversation = state.conversations[id];
          if (conversation?.me && payload.readSeq > conversation.me.lastReadSeq) refreshSoon(id);
        }
        break;
      }
      const detail = state.details[id];
      if (!detail) break;
      set((current) => ({
        ...current,
        details: {
          ...current.details,
          [id]: {
            ...detail,
            members: detail.members.map((member) =>
              member.userId === userId
                ? {
                    ...member,
                    lastReadSeq:
                      typeof payload.readSeq === 'number' && member.lastReadSeq !== null
                        ? Math.max(member.lastReadSeq, payload.readSeq)
                        : member.lastReadSeq,
                    lastDeliveredSeq:
                      typeof payload.deliveredSeq === 'number' && member.lastDeliveredSeq !== null
                        ? Math.max(member.lastDeliveredSeq, payload.deliveredSeq)
                        : member.lastDeliveredSeq,
                  }
                : member
            ),
          },
        },
      }));
      break;
    }
    case 'typing': {
      const id = String(payload.conversationId);
      const userId = String(payload.userId);
      const ttl = state.capabilities?.limits.typingTtlMs ?? 6000;
      set((current) => ({
        ...current,
        typing: { ...current.typing, [id]: { ...(current.typing[id] ?? {}), [userId]: Date.now() + ttl } },
      }));
      setTimeout(() => {
        set((current) => {
          const typing = current.typing[id];
          if (!typing?.[userId] || typing[userId] > Date.now()) return current;
          const next = { ...typing };
          delete next[userId];
          return { ...current, typing: { ...current.typing, [id]: next } };
        });
      }, ttl + 50);
      break;
    }
    case 'presence': {
      const userId = String(payload.userId);
      const person = state.people[userId];
      if (!person) break;
      const updated = { ...person, online: Boolean(payload.online) };
      set((current) => ({
        ...current,
        people: { ...current.people, [userId]: updated },
        peopleList: current.peopleList.map((entry) => (entry.id === userId ? updated : entry)),
      }));
      break;
    }
    case 'settings.updated':
      setSettings(payload.settings as Settings);
      break;
    case 'task.updated': {
      const task = payload.task as ChatTask;
      set((current) => {
        let changed = false;
        const windows = { ...current.windows };
        for (const [id, window] of Object.entries(windows)) {
          if (!window.items.some((entry) => entry.task?.id === task.id)) continue;
          changed = true;
          windows[id] = { ...window, items: window.items.map((entry) => (entry.task?.id === task.id ? { ...entry, task } : entry)) };
        }
        return changed ? { ...current, windows } : current;
      });
      break;
    }
    default:
      break;
  }
}

export function resetChatStore() {
  state = initial;
  listeners.forEach((listener) => listener());
}
