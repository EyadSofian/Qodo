/**
 * Qodo Chat — the rules both ends must agree on.
 *
 * Imported by the server (as the enforcement point) and by the web client (to
 * stop a user before the server has to). The server always re-checks.
 * Nothing here may import from the rest of the workspace: this folder travels
 * with the chat module when it is deployed on its own.
 */

export const CHAT_LIMITS = Object.freeze({
  messageLength: 8000,
  titleLength: 80,
  descriptionLength: 500,
  groupMembers: 512,
  filesPerMessage: 10,
  fileBytes: 25 * 1024 * 1024,
  mentionsPerMessage: 50,
  pinsPerConversation: 50,
  forwardTargets: 10,
  pageSize: 50,
  searchResults: 50,
  taskTitleLength: 200,
  taskDetailsLength: 4000,
  dispatchRecipients: 50,
  /** Own messages can be edited for a day; after that the record stands. */
  editWindowMs: 24 * 60 * 60 * 1000,
  typingTtlMs: 6000,
});

export const CONVERSATION_KINDS = ['direct', 'group', 'channel', 'assistant'];
export const MEMBER_ROLES = ['owner', 'admin', 'member'];
export const NOTIFY_LEVELS = ['all', 'mentions', 'none'];
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const TASK_STATUSES = ['open', 'done', 'cancelled'];

/** The assistant is a sender, not an account. It never signs in. */
export const ASSISTANT_ID = 'qodo-chat-assistant';

/** A small, fixed palette: reactions are acknowledgements, not a sticker shop. */
export const REACTIONS = ['👍', '✅', '❤️', '😂', '👀', '🙏'];

/**
 * Mentions are tokens in the body: `<@userId>` for a person, `<@all>` for
 * everyone in the room. A token names exactly one account, so two colleagues
 * with the same display name, or a rename next month, cannot change who a
 * message pointed at. The composer turns the picked name into the token; the
 * reader turns it back into a name.
 */
export const MENTION_PATTERN = /<@([A-Za-z0-9_.:-]{1,80})>/g;
export const MENTION_ALL = 'all';

export function parseMentions(body) {
  const ids = new Set();
  let all = false;
  for (const match of String(body || '').matchAll(MENTION_PATTERN)) {
    if (match[1] === MENTION_ALL) all = true;
    else ids.add(match[1]);
  }
  return { ids: [...ids], all };
}

/**
 * @typedef {{ type: 'text', value: string } | { type: 'mention', id: string }} BodyPart
 */

/**
 * Splits a body into text and mention parts, for rendering.
 * @param {string} body
 * @returns {BodyPart[]}
 */
export function tokenize(body) {
  /** @type {BodyPart[]} */
  const parts = [];
  const text = String(body || '');
  let last = 0;
  for (const match of text.matchAll(MENTION_PATTERN)) {
    if (match.index > last) parts.push({ type: 'text', value: text.slice(last, match.index) });
    parts.push({ type: 'mention', id: match[1] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) });
  return parts;
}

/** Plain text for previews, notifications and search hits. */
export function plainText(body, nameOf = (id) => id) {
  return tokenize(body)
    .map((part) => (part.type === 'text' ? part.value : `@${part.id === MENTION_ALL ? 'all' : nameOf(part.id)}`))
    .join('');
}

/** Order-independent key for the one direct conversation between two people. */
export function directKey(a, b) {
  return [String(a), String(b)].sort().join(':');
}

export function assistantKey(userId) {
  return `assistant:${userId}`;
}

/** Image types the browser may render inline. Everything else downloads. */
export const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
