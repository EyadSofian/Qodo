/**
 * Qodo Chat — rows to API shapes.
 *
 * One place decides what leaves the server, so a column added to a table never
 * reaches a browser by accident. A deleted message loses its body and files
 * here, which is what makes "deleted" true for every reader at once.
 */

const iso = (value) => (value ? new Date(value).toISOString() : null);

export function publicPerson(user, online = false) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email ?? null,
    title: user.title ?? '',
    department: user.department ?? '',
    avatarColor: user.avatarColor ?? null,
    avatarUrl: user.avatarUrl ?? null,
    isAdmin: Boolean(user.isAdmin),
    online,
  };
}

export function publicMessage(row, extras = {}) {
  const deleted = Boolean(row.deleted_at);
  return {
    id: row.id,
    conversationId: row.conversation_id,
    seq: row.seq,
    senderId: row.sender_id,
    kind: row.kind,
    body: deleted ? '' : row.body,
    mentions: deleted ? [] : row.mentions ?? [],
    mentionAll: deleted ? false : Boolean(row.mention_all),
    replyToId: row.reply_to_id ?? null,
    replyTo: extras.replyTo ?? null,
    meta: deleted ? metaAfterDelete(row.meta) : row.meta ?? {},
    createdAt: iso(row.created_at),
    editedAt: iso(row.edited_at),
    deletedAt: iso(row.deleted_at),
    reactions: deleted ? [] : extras.reactions ?? [],
    files: deleted ? [] : extras.files ?? [],
    task: deleted ? null : extras.task ?? null,
    pinned: Boolean(extras.pinned),
    // The sender's own idempotency key, so their client can swap its
    // optimistic copy for the stored one whichever arrives first.
    clientId: row.client_id ?? null,
  };
}

/** A deleted message keeps only what renders "deleted" and system wording. */
function metaAfterDelete(meta) {
  const kept = {};
  if (meta?.event) kept.event = meta.event;
  return kept;
}

export function replyPreview(row) {
  if (!row) return null;
  return {
    id: row.id,
    seq: row.seq,
    senderId: row.sender_id,
    kind: row.kind,
    body: row.deleted_at ? '' : String(row.body ?? '').slice(0, 300),
    deleted: Boolean(row.deleted_at),
    hasFiles: Boolean(row.has_files),
  };
}

export function publicFile(row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    messageId: row.message_id ?? null,
    uploaderId: row.uploader_id,
    name: row.name,
    mime: row.mime,
    size: row.size,
    createdAt: iso(row.created_at),
  };
}

export function publicTask(row, live = null) {
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversation_id ?? null,
    sourceMessageId: row.source_message_id ?? null,
    cardMessageId: row.card_message_id ?? null,
    createdBy: row.created_by,
    assigneeId: row.assignee_id,
    title: row.title,
    details: row.details,
    dueDate: row.due_date ?? null,
    priority: row.priority,
    status: live?.status ?? row.status,
    statusLabel: live?.label ?? null,
    viaAssistant: Boolean(row.via_assistant),
    externalId: row.external_id ?? null,
    externalRef: row.external_ref ?? null,
    externalUrl: row.external_url ?? null,
    createdAt: iso(row.created_at),
    completedAt: iso(row.completed_at),
  };
}

export function publicConversation(row, { lastMessage = null } = {}) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title ?? null,
    description: row.description ?? '',
    visibility: row.visibility,
    posting: row.posting,
    avatarColor: row.avatar_color ?? null,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    archivedAt: iso(row.archived_at),
    lastSeq: row.last_seq ?? 0,
    lastMessageAt: iso(row.last_message_at),
    lastMessage,
    peerId: row.peer_id ?? null,
    memberCount: row.member_count ?? null,
    unread: row.unread ?? 0,
    unreadMentions: row.unread_mentions ?? 0,
    me: row.role
      ? {
          role: row.role,
          joinedAt: iso(row.joined_at),
          lastReadSeq: row.last_read_seq ?? 0,
          clearedSeq: row.cleared_seq ?? 0,
          notifyLevel: row.notify_level,
          mutedUntil: iso(row.muted_until),
          pinnedAt: iso(row.pinned_at),
          archivedAt: iso(row.my_archived_at),
        }
      : null,
  };
}

export function publicSettings(row) {
  return {
    desktopAlerts: row?.desktop_alerts ?? true,
    sound: row?.sound ?? true,
    previews: row?.previews ?? true,
    enterToSend: row?.enter_to_send ?? true,
    readReceipts: row?.read_receipts ?? true,
    dndUntil: iso(row?.dnd_until),
  };
}
