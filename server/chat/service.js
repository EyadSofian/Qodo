/**
 * Qodo Chat — conversations, members and messages.
 *
 * Every public function takes the acting user first and checks before it
 * writes. Every query is scoped by organisation as well as by id, so a
 * guessed id from another tenant reads as "not found", never as data.
 * Events are published only after the transaction commits: a client must
 * never be told about a message the database then rolled back.
 */

import crypto from 'node:crypto';
import {
  ASSISTANT_ID,
  CHAT_LIMITS,
  MENTION_ALL,
  NOTIFY_LEVELS,
  assistantKey,
  directKey,
  parseMentions,
  plainText,
} from '../../shared/chat/protocol.js';
import {
  canAddMembers,
  canChangeRole,
  canDeleteMessage,
  canEditMessage,
  canJoin,
  canLeave,
  canManage,
  canMentionAll,
  canPin,
  canPost,
  canRead,
  canRemoveMember,
  fail,
  isActive,
} from './policy.js';
import {
  publicConversation,
  publicFile,
  publicMessage,
  publicPerson,
  publicSettings,
  publicTask,
  replyPreview,
} from './serialize.js';

const S = 'qodo_chat';
const newId = () => crypto.randomUUID();
const PALETTE = ['#1F3A5F', '#2F4B6E', '#3D5A80', '#40566B', '#4A5D73', '#5B6B7F', '#33506B', '#475569'];

/** Emoji reactions: one grapheme-ish pictograph, nothing that could carry text. */
const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[‍️\u{1F3FB}-\u{1F3FF}]){1,8}$/u;

export function createChatService({ db, adapter, realtime, hooks = {}, log = console }) {
  /* ── small helpers ──────────────────────────────────────────────── */

  const sendLimiter = rateLimiter({ limit: 30, windowMs: 10_000 });
  const typingThrottle = new Map();

  async function audit(user, action, { conversationId = null, targetId = null, meta = {} } = {}, tx = db) {
    await tx.query(
      `INSERT INTO ${S}.audit (org_id, actor_id, action, conversation_id, target_id, meta) VALUES ($1, $2, $3, $4, $5, $6)`,
      [user.orgId, user.id, action, conversationId, targetId, meta]
    );
  }

  async function people(orgId) {
    const list = await adapter.directory(orgId);
    return new Map(list.map((person) => [person.id, person]));
  }

  async function loadConversation(user, conversationId, tx = db, { forUpdate = false } = {}) {
    if (!isUuid(conversationId)) fail('not_found', 404);
    const conversation = await tx.row(
      `SELECT * FROM ${S}.conversations WHERE id = $1 AND org_id = $2 ${forUpdate ? 'FOR UPDATE' : ''}`,
      [conversationId, user.orgId]
    );
    if (!conversation) fail('not_found', 404);
    return conversation;
  }

  async function loadMember(conversationId, userId, tx = db) {
    return tx.row(`SELECT * FROM ${S}.members WHERE conversation_id = $1 AND user_id = $2`, [conversationId, userId]);
  }

  /** The conversation and the caller's membership, or 404 — never 403, which would confirm it exists. */
  async function readable(user, conversationId, tx = db, options = {}) {
    const conversation = await loadConversation(user, conversationId, tx, options);
    const member = await loadMember(conversation.id, user.id, tx);
    if (!canRead(conversation, member)) fail('not_found', 404);
    return { conversation, member };
  }

  async function activeMemberIds(conversationId, tx = db) {
    const result = await tx.rows(
      `SELECT user_id FROM ${S}.members WHERE conversation_id = $1 AND left_at IS NULL`,
      [conversationId]
    );
    return result.map((entry) => entry.user_id);
  }

  async function settingsFor(orgId, userIds) {
    if (userIds.length === 0) return new Map();
    const result = await db.rows(`SELECT * FROM ${S}.user_settings WHERE org_id = $1 AND user_id = ANY($2)`, [
      orgId,
      userIds,
    ]);
    return new Map(result.map((entry) => [entry.user_id, entry]));
  }

  /* ── hydration ──────────────────────────────────────────────────── */

  /** Turns message rows into API messages with replies, reactions, files, task cards and pins. */
  async function hydrate(rows, viewer, tx = db) {
    if (rows.length === 0) return [];
    const ids = rows.map((entry) => entry.id);
    const replyIds = [...new Set(rows.map((entry) => entry.reply_to_id).filter(Boolean))];
    const conversationIds = [...new Set(rows.map((entry) => entry.conversation_id))];
    // A task card names its task in `meta.taskId`; the card is written before
    // the task row learns the card's id, so the meta is the reliable link.
    const taskIds = [...new Set(rows.map((entry) => entry.meta?.taskId).filter(isUuid))];

    const [reactions, files, replies, tasks, pins] = await Promise.all([
      tx.rows(
        `SELECT message_id, emoji, array_agg(user_id ORDER BY created_at) AS user_ids
           FROM ${S}.reactions WHERE message_id = ANY($1) GROUP BY message_id, emoji ORDER BY min(created_at)`,
        [ids]
      ),
      tx.rows(`SELECT * FROM ${S}.files WHERE message_id = ANY($1) ORDER BY created_at`, [ids]),
      replyIds.length
        ? tx.rows(
            `SELECT m.*, EXISTS (SELECT 1 FROM ${S}.files f WHERE f.message_id = m.id) AS has_files
               FROM ${S}.messages m WHERE m.id = ANY($1)`,
            [replyIds]
          )
        : [],
      taskIds.length
        ? tx.rows(`SELECT * FROM ${S}.tasks WHERE id = ANY($1) AND org_id = $2`, [taskIds, viewer.orgId])
        : [],
      tx.rows(`SELECT message_id FROM ${S}.pins WHERE conversation_id = ANY($1) AND message_id = ANY($2)`, [
        conversationIds,
        ids,
      ]),
    ]);

    const group = (list, key) => {
      const map = new Map();
      for (const item of list) {
        const bucket = map.get(item[key]) ?? [];
        bucket.push(item);
        map.set(item[key], bucket);
      }
      return map;
    };
    const reactionsBy = group(reactions, 'message_id');
    const filesBy = group(files, 'message_id');
    const replyBy = new Map(replies.map((entry) => [entry.id, entry]));
    const taskBy = new Map(tasks.map((entry) => [entry.id, entry]));
    const pinned = new Set(pins.map((entry) => entry.message_id));

    return rows.map((entry) =>
      publicMessage(entry, {
        reactions: (reactionsBy.get(entry.id) ?? []).map((reaction) => ({
          emoji: reaction.emoji,
          userIds: reaction.user_ids,
        })),
        files: (filesBy.get(entry.id) ?? []).map(publicFile),
        replyTo: entry.reply_to_id ? replyPreview(replyBy.get(entry.reply_to_id)) : null,
        task: entry.meta?.taskId && taskBy.has(entry.meta.taskId) ? publicTask(taskBy.get(entry.meta.taskId)) : null,
        pinned: pinned.has(entry.id),
      })
    );
  }

  async function messageById(messageId, viewer, tx = db) {
    const found = await tx.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND org_id = $2`, [messageId, viewer.orgId]);
    if (!found) return null;
    const [message] = await hydrate([found], viewer, tx);
    return message;
  }

  // Another instance rebuilding an event that was too big for NOTIFY.
  realtime.resolver('message.created', async (ref) => {
    const found = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1`, [ref.messageId]);
    if (!found) return null;
    const [message] = await hydrate([found], { orgId: found.org_id });
    return { conversationId: found.conversation_id, message };
  });
  realtime.resolver('message.updated', async (ref) => {
    const found = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1`, [ref.messageId]);
    if (!found) return null;
    const [message] = await hydrate([found], { orgId: found.org_id });
    return { conversationId: found.conversation_id, message };
  });

  /* ── delivery receipts ──────────────────────────────────────────── */

  // When a new message is written to a recipient's open stream, it has been
  // delivered. Collected and flushed in one statement per burst rather than
  // one write per message per reader.
  const pendingDelivery = new Map();
  let deliveryTimer = null;

  realtime.onDelivered((userId, name, data) => {
    if (name !== 'message.created' || !data?.message) return;
    if (data.message.senderId === userId) return;
    const key = `${data.conversationId}|${userId}`;
    pendingDelivery.set(key, Math.max(pendingDelivery.get(key) ?? 0, data.message.seq));
    if (!deliveryTimer) {
      deliveryTimer = setTimeout(flushDelivery, 400);
      deliveryTimer.unref?.();
    }
  });

  async function flushDelivery() {
    deliveryTimer = null;
    const batch = [...pendingDelivery];
    pendingDelivery.clear();
    for (const [key, seq] of batch) {
      const [conversationId, userId] = key.split('|');
      try {
        const updated = await db.row(
          `UPDATE ${S}.members SET last_delivered_seq = $3
             WHERE conversation_id = $1 AND user_id = $2 AND last_delivered_seq < $3
           RETURNING org_id`,
          [conversationId, userId, seq]
        );
        if (updated) {
          await markTime(conversationId, userId, 'delivered', seq);
          const recipients = await activeMemberIds(conversationId);
          realtime.publish(recipients, 'receipt', { conversationId, userId, deliveredSeq: seq });
        }
      } catch (error) {
        log.warn('[chat] delivery receipt failed —', error.message);
      }
    }
  }

  /* ── bootstrap and listing ──────────────────────────────────────── */

  const LIST_SQL = `
    SELECT c.*, m.role, m.joined_at, m.last_read_seq, m.cleared_seq, m.notify_level, m.muted_until,
           m.pinned_at, m.archived_at AS my_archived_at,
           (SELECT count(*) FROM ${S}.members mm WHERE mm.conversation_id = c.id AND mm.left_at IS NULL) AS member_count,
           (SELECT mm.user_id FROM ${S}.members mm
              WHERE c.kind = 'direct' AND mm.conversation_id = c.id AND mm.user_id <> m.user_id LIMIT 1) AS peer_id,
           (SELECT count(*) FROM ${S}.messages x
              WHERE x.conversation_id = c.id AND x.seq > GREATEST(m.last_read_seq, m.cleared_seq)
                AND x.sender_id <> m.user_id AND x.kind <> 'system' AND x.deleted_at IS NULL) AS unread,
           (SELECT count(*) FROM ${S}.messages x
              WHERE x.conversation_id = c.id AND x.seq > GREATEST(m.last_read_seq, m.cleared_seq)
                AND x.sender_id <> m.user_id AND x.deleted_at IS NULL
                AND (m.user_id = ANY (x.mentions) OR x.mention_all)) AS unread_mentions,
           (SELECT row_to_json(lm) FROM (
              SELECT x.id, x.conversation_id, x.seq, x.sender_id, x.kind, x.body, x.mentions, x.mention_all,
                     x.reply_to_id, x.meta, x.created_at, x.edited_at, x.deleted_at,
                     (SELECT count(*) FROM ${S}.files f WHERE f.message_id = x.id) AS file_count,
                     (SELECT t.title FROM ${S}.tasks t
                       WHERE x.kind = 'task' AND t.id::text = x.meta->>'taskId') AS task_title
                FROM ${S}.messages x
               WHERE x.conversation_id = c.id AND x.seq > m.cleared_seq
               ORDER BY x.seq DESC LIMIT 1) lm) AS last_message
      FROM ${S}.members m
      JOIN ${S}.conversations c ON c.id = m.conversation_id
     WHERE m.org_id = $1 AND m.user_id = $2 AND m.left_at IS NULL`;

  function listEntry(entry) {
    const last = entry.last_message;
    const lastMessage = last
      ? {
          ...publicMessage(last),
          fileCount: Number(last.file_count ?? 0),
          // Enough of the task for the list's one-line preview.
          task: last.task_title && !last.deleted_at ? { title: last.task_title } : null,
        }
      : null;
    return publicConversation(entry, { lastMessage });
  }

  async function listConversations(user) {
    const result = await db.rows(`${LIST_SQL} ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`, [
      user.orgId,
      user.id,
    ]);
    // Past Qodo Assistant conversations live in the assistant's own history list, not here.
    const currentAssistant = assistantKey(user.id);
    return result.filter((row) => row.kind !== 'assistant' || row.direct_key === currentAssistant).map(listEntry);
  }

  async function conversationFor(user, conversationId) {
    const entry = await db.row(`${LIST_SQL} AND c.id = $3`, [user.orgId, user.id, conversationId]);
    return entry ? listEntry(entry) : null;
  }

  async function bootstrap(user) {
    await ensureAssistantConversation(user);
    const [directory, conversations, settings] = await Promise.all([
      adapter.directory(user.orgId),
      listConversations(user),
      db.row(`SELECT * FROM ${S}.user_settings WHERE org_id = $1 AND user_id = $2`, [user.orgId, user.id]),
    ]);
    // Everything listed has now reached this device.
    await db.query(
      `WITH moved AS (
         UPDATE ${S}.members m SET last_delivered_seq = c.last_seq
           FROM ${S}.conversations c
          WHERE m.conversation_id = c.id AND m.user_id = $1 AND m.org_id = $2
            AND m.left_at IS NULL AND m.last_delivered_seq < c.last_seq
         RETURNING m.conversation_id, m.user_id, m.last_delivered_seq
       )
       INSERT INTO ${S}.receipt_marks (conversation_id, user_id, kind, seq)
       SELECT conversation_id, user_id, 'delivered', last_delivered_seq FROM moved
       ON CONFLICT DO NOTHING`,
      [user.id, user.orgId]
    );
    const online = new Set(realtime.onlineIds(user.orgId));
    return {
      me: publicPerson(user, true),
      people: directory.map((person) => publicPerson(person, online.has(person.id))),
      conversations,
      settings: publicSettings(settings),
      capabilities: {
        mode: adapter.mode,
        isAdmin: Boolean(user.isAdmin),
        canSpeakAsAssistant: Boolean(user.isAdmin),
        canCreateTasks: Boolean(user.canCreateTasks ?? true),
        ai: hooks.ai?.status?.() ?? { enabled: false },
        // Talking to the assistant by voice (management only); voice notes in chats need no AI.
        voice: Boolean(await hooks.voiceEnabled?.(user)),
        // Mosaed in the background: «اسأل مساعد» on messages and @مساعد in rooms.
        watch: Boolean(hooks.watchEnabled?.()),
        push: adapter.pushInfo?.() ?? { configured: false, publicKey: null },
        taskSystem: adapter.taskSystemName ?? 'chat',
        limits: CHAT_LIMITS,
      },
      assistantId: ASSISTANT_ID,
      serverTime: new Date().toISOString(),
    };
  }

  async function unreadSummary(user) {
    const result = await db.row(
      `SELECT
         COALESCE(sum(CASE WHEN muted THEN 0 ELSE unread END), 0)::int AS total,
         COALESCE(sum(mentions), 0)::int AS mentions,
         COALESCE(sum(CASE WHEN unread > 0 AND NOT muted THEN 1 ELSE 0 END), 0)::int AS conversations
       FROM (
         SELECT (m.notify_level = 'none' OR (m.muted_until IS NOT NULL AND m.muted_until > now())) AS muted,
                (SELECT count(*) FROM ${S}.messages x
                  WHERE x.conversation_id = m.conversation_id AND x.seq > GREATEST(m.last_read_seq, m.cleared_seq)
                    AND x.sender_id <> m.user_id AND x.kind <> 'system' AND x.deleted_at IS NULL) AS unread,
                (SELECT count(*) FROM ${S}.messages x
                  WHERE x.conversation_id = m.conversation_id AND x.seq > GREATEST(m.last_read_seq, m.cleared_seq)
                    AND x.sender_id <> m.user_id AND x.deleted_at IS NULL
                    AND (m.user_id = ANY (x.mentions) OR x.mention_all)) AS mentions
           FROM ${S}.members m
          WHERE m.org_id = $1 AND m.user_id = $2 AND m.left_at IS NULL
       ) t`,
      [user.orgId, user.id]
    );
    return { total: result.total, mentions: result.mentions, conversations: result.conversations };
  }

  /** Members with read positions, honouring each side's read-receipt setting. */
  async function conversationDetail(user, conversationId) {
    const { conversation } = await readable(user, conversationId);
    const [summary, members, pins] = await Promise.all([
      conversationFor(user, conversation.id),
      db.rows(
        `SELECT user_id, role, joined_at, last_read_seq, last_delivered_seq
           FROM ${S}.members WHERE conversation_id = $1 AND left_at IS NULL
          ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joined_at`,
        [conversation.id]
      ),
      db.rows(
        `SELECT m.* FROM ${S}.pins p JOIN ${S}.messages m ON m.id = p.message_id
          WHERE p.conversation_id = $1 AND m.deleted_at IS NULL ORDER BY p.pinned_at DESC`,
        [conversation.id]
      ),
    ]);
    const settings = await settingsFor(
      user.orgId,
      members.map((entry) => entry.user_id)
    );
    const receiptsOn = (id) => settings.get(id)?.read_receipts ?? true;
    const viewerShares = receiptsOn(user.id);
    return {
      conversation: summary,
      members: members.map((entry) => {
        const visible = entry.user_id === user.id || (viewerShares && receiptsOn(entry.user_id));
        return {
          userId: entry.user_id,
          role: entry.role,
          joinedAt: new Date(entry.joined_at).toISOString(),
          lastReadSeq: visible ? entry.last_read_seq : null,
          lastDeliveredSeq: visible ? entry.last_delivered_seq : null,
        };
      }),
      pins: await hydrate(pins, user),
    };
  }

  /* ── creating conversations ─────────────────────────────────────── */

  async function insertMember(tx, conversation, userId, role, extra = {}) {
    await tx.query(
      `INSERT INTO ${S}.members (conversation_id, user_id, org_id, role, notify_level, cleared_seq, last_read_seq, last_delivered_seq)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $6)
       ON CONFLICT (conversation_id, user_id) DO UPDATE
         SET left_at = NULL, role = EXCLUDED.role, joined_at = now(),
             notify_level = EXCLUDED.notify_level, cleared_seq = EXCLUDED.cleared_seq,
             last_read_seq = GREATEST(${S}.members.last_read_seq, EXCLUDED.cleared_seq),
             last_delivered_seq = GREATEST(${S}.members.last_delivered_seq, EXCLUDED.cleared_seq),
             archived_at = NULL`,
      [conversation.id, userId, conversation.org_id, role, extra.notifyLevel ?? 'all', extra.clearedSeq ?? 0]
    );
  }

  /** A system line ("Sara added Omar"). Ordered like any message, never counted as unread. */
  async function systemMessage(tx, conversation, actorId, meta) {
    const next = await tx.row(
      `UPDATE ${S}.conversations SET last_seq = last_seq + 1, last_message_at = now(), updated_at = now()
        WHERE id = $1 RETURNING last_seq`,
      [conversation.id]
    );
    return tx.row(
      `INSERT INTO ${S}.messages (id, conversation_id, org_id, seq, sender_id, kind, meta)
       VALUES ($1, $2, $3, $4, $5, 'system', $6) RETURNING *`,
      [newId(), conversation.id, conversation.org_id, next.last_seq, actorId, meta]
    );
  }

  async function validPeople(user, ids, { allowSelf = false } = {}) {
    const directory = await people(user.orgId);
    const unique = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(
      (id) => allowSelf || id !== user.id
    );
    for (const id of unique) if (!directory.has(id)) fail('unknown_person', 400, { id });
    return unique;
  }

  async function openDirect(user, peerId) {
    const peer = String(peerId || '');
    if (peer !== user.id) await validPeople(user, [peer]);
    const key = directKey(user.id, peer);
    const created = await db.transaction(async (tx) => {
      const id = newId();
      const inserted = await tx.row(
        `INSERT INTO ${S}.conversations (id, org_id, kind, direct_key, created_by)
         VALUES ($1, $2, 'direct', $3, $4)
         ON CONFLICT (org_id, direct_key) WHERE direct_key IS NOT NULL DO NOTHING
         RETURNING *`,
        [id, user.orgId, key, user.id]
      );
      const conversation =
        inserted ??
        (await tx.row(`SELECT * FROM ${S}.conversations WHERE org_id = $1 AND direct_key = $2`, [user.orgId, key]));
      for (const memberId of new Set([user.id, peer])) {
        await tx.query(
          `INSERT INTO ${S}.members (conversation_id, user_id, org_id, role) VALUES ($1, $2, $3, 'member')
           ON CONFLICT (conversation_id, user_id) DO UPDATE SET archived_at = NULL`,
          [conversation.id, memberId, user.orgId]
        );
      }
      return { conversation, isNew: Boolean(inserted) };
    });
    if (created.isNew) {
      realtime.publish([user.id, peer], 'conversation.updated', { conversationId: created.conversation.id });
    }
    return conversationFor(user, created.conversation.id);
  }

  async function ensureAssistantConversation(user) {
    const key = assistantKey(user.id);
    const existing = await db.row(`SELECT id FROM ${S}.conversations WHERE org_id = $1 AND direct_key = $2`, [
      user.orgId,
      key,
    ]);
    if (existing) return existing.id;
    return db.transaction(async (tx) => {
      const inserted = await tx.row(
        `INSERT INTO ${S}.conversations (id, org_id, kind, direct_key, created_by, title)
         VALUES ($1, $2, 'assistant', $3, $4, NULL)
         ON CONFLICT (org_id, direct_key) WHERE direct_key IS NOT NULL DO NOTHING RETURNING *`,
        [newId(), user.orgId, key, ASSISTANT_ID]
      );
      const conversation =
        inserted ??
        (await tx.row(`SELECT * FROM ${S}.conversations WHERE org_id = $1 AND direct_key = $2`, [user.orgId, key]));
      await tx.query(
        `INSERT INTO ${S}.members (conversation_id, user_id, org_id, role) VALUES ($1, $2, $3, 'member')
         ON CONFLICT DO NOTHING`,
        [conversation.id, user.id, user.orgId]
      );
      return conversation.id;
    });
  }

  /*
   * Conversations with Qodo Assistant. A person has one *current* one (the
   * assistant key — where check-ins and «new chat» land, and the one the
   * conversation list shows) and any number of past ones, kept under
   * `<assistant key>:past:<id>` so the unique key still holds. «New
   * conversation» files the current one away and starts an empty one; opening
   * a past one makes it current again. Each has its own messages and, in the
   * agent, its own memory.
   */
  const pastAssistantKey = (userId, conversationId) => `${assistantKey(userId)}:past:${conversationId}`;

  async function startAssistantConversation(user) {
    const key = assistantKey(user.id);
    const current = await db.row(
      `SELECT c.id, EXISTS (SELECT 1 FROM ${S}.messages m WHERE m.conversation_id = c.id AND m.sender_id = $3 AND m.deleted_at IS NULL) AS used
         FROM ${S}.conversations c WHERE c.org_id = $1 AND c.direct_key = $2`,
      [user.orgId, key, user.id]
    );
    // Nothing asked yet: the current one already is a new conversation.
    if (current && !current.used) return { conversationId: current.id, created: false };
    const conversationId = await db.transaction(async (tx) => {
      if (current) await tx.query(`UPDATE ${S}.conversations SET direct_key = $2, updated_at = now() WHERE id = $1`, [current.id, pastAssistantKey(user.id, current.id)]);
      const id = newId();
      await tx.query(`INSERT INTO ${S}.conversations (id, org_id, kind, direct_key, created_by, title) VALUES ($1, $2, 'assistant', $3, $4, NULL)`, [id, user.orgId, key, ASSISTANT_ID]);
      await tx.query(`INSERT INTO ${S}.members (conversation_id, user_id, org_id, role) VALUES ($1, $2, $3, 'member') ON CONFLICT DO NOTHING`, [id, user.id, user.orgId]);
      return id;
    });
    if (current) realtime.publish([user.id], 'conversation.removed', { conversationId: current.id });
    realtime.publish([user.id], 'conversation.updated', { conversationId });
    return { conversationId, created: true };
  }

  /** Every conversation this person has had with Qodo Assistant, newest first, titled by its first question. */
  async function assistantConversations(user) {
    const key = assistantKey(user.id);
    const rows = await db.rows(
      `SELECT c.id, c.created_at, c.last_message_at, c.direct_key = $3 AS current,
              (SELECT m.body FROM ${S}.messages m
                WHERE m.conversation_id = c.id AND m.sender_id = $2 AND m.deleted_at IS NULL AND m.kind = 'text'
                ORDER BY m.seq ASC LIMIT 1) AS first_body
         FROM ${S}.conversations c
         JOIN ${S}.members mem ON mem.conversation_id = c.id AND mem.user_id = $2 AND mem.left_at IS NULL
        WHERE c.org_id = $1 AND c.kind = 'assistant' AND (c.direct_key = $3 OR c.direct_key LIKE $4)
        ORDER BY COALESCE(c.last_message_at, c.created_at) DESC
        LIMIT 200`,
      [user.orgId, user.id, key, `${key}:past:%`]
    );
    const directory = new Map((await adapter.directory(user.orgId)).map((person) => [person.id, person.name]));
    return rows
      // A past conversation where nothing was asked is not worth listing.
      .filter((row) => row.current || row.first_body)
      .map((row) => {
        const title = row.first_body ? plainText(row.first_body, (id) => directory.get(id) ?? id).replace(/\s+/g, ' ').trim() : '';
        return {
          id: row.id,
          title: title.length > 80 ? `${title.slice(0, 79)}…` : title,
          current: Boolean(row.current),
          createdAt: row.created_at,
          lastMessageAt: row.last_message_at,
        };
      });
  }

  /** Open a past conversation again: it becomes the current one, and the current one is filed away. */
  async function reopenAssistantConversation(user, conversationId) {
    if (!isUuid(conversationId)) fail('not_found', 404);
    const key = assistantKey(user.id);
    const target = await db.row(
      `SELECT c.id, c.direct_key FROM ${S}.conversations c
         JOIN ${S}.members mem ON mem.conversation_id = c.id AND mem.user_id = $3 AND mem.left_at IS NULL
        WHERE c.org_id = $1 AND c.id = $2 AND c.kind = 'assistant'`,
      [user.orgId, conversationId, user.id]
    );
    if (!target || (target.direct_key !== key && target.direct_key !== pastAssistantKey(user.id, target.id))) fail('not_found', 404);
    if (target.direct_key === key) return { conversationId: target.id };
    const current = await db.row(`SELECT id FROM ${S}.conversations WHERE org_id = $1 AND direct_key = $2`, [user.orgId, key]);
    await db.transaction(async (tx) => {
      if (current) await tx.query(`UPDATE ${S}.conversations SET direct_key = $2, updated_at = now() WHERE id = $1`, [current.id, pastAssistantKey(user.id, current.id)]);
      await tx.query(`UPDATE ${S}.conversations SET direct_key = $2, updated_at = now() WHERE id = $1`, [target.id, key]);
    });
    if (current) realtime.publish([user.id], 'conversation.removed', { conversationId: current.id });
    realtime.publish([user.id], 'conversation.updated', { conversationId: target.id });
    return { conversationId: target.id };
  }

  async function assistantConversationOf(user, recipientId) {
    // The recipient's assistant thread, created on first use like their own bootstrap would.
    return ensureAssistantConversation({ id: recipientId, orgId: user.orgId });
  }

  async function createRoom(user, input) {
    const kind = input?.kind === 'channel' ? 'channel' : 'group';
    const title = cleanText(input?.title, CHAT_LIMITS.titleLength);
    if (!title) fail('title_required');
    const description = cleanText(input?.description, CHAT_LIMITS.descriptionLength);
    const visibility = kind === 'channel' && input?.visibility === 'public' ? 'public' : 'private';
    const posting = kind === 'channel' && input?.posting === 'admins' ? 'admins' : 'all';
    const memberIds = await validPeople(user, input?.memberIds ?? []);
    if (memberIds.length + 1 > CHAT_LIMITS.groupMembers) fail('too_many_members');
    if (kind === 'group' && memberIds.length === 0) fail('members_required');
    // Announcement feeds ring for every post: they are rare and meant to be
    // read. Discussion channels only ring on a mention, or they drown people.
    const memberLevel = kind === 'channel' && posting === 'all' ? 'mentions' : 'all';

    const conversation = await db.transaction(async (tx) => {
      const created = await tx.row(
        `INSERT INTO ${S}.conversations (id, org_id, kind, title, description, visibility, posting, avatar_color, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [
          newId(),
          user.orgId,
          kind,
          title,
          description,
          visibility,
          posting,
          PALETTE[Math.floor(Math.random() * PALETTE.length)],
          user.id,
        ]
      );
      await insertMember(tx, created, user.id, 'owner', { notifyLevel: 'all' });
      for (const memberId of memberIds) await insertMember(tx, created, memberId, 'member', { notifyLevel: memberLevel });
      await systemMessage(tx, created, user.id, { event: 'created', title });
      if (memberIds.length) await systemMessage(tx, created, user.id, { event: 'added', targetIds: memberIds });
      await audit(user, `${kind}.create`, { conversationId: created.id, meta: { visibility, posting, members: memberIds.length + 1 } }, tx);
      return created;
    });

    realtime.publish([user.id, ...memberIds], 'conversation.updated', { conversationId: conversation.id });
    await hooks.onAddedToRoom?.(user, conversation, memberIds);
    return conversationFor(user, conversation.id);
  }

  async function browseChannels(user, query = '') {
    const q = cleanText(query, 80);
    const result = await db.rows(
      `SELECT c.id, c.title, c.description, c.posting, c.avatar_color, c.created_at, c.last_message_at,
              (SELECT count(*) FROM ${S}.members mm WHERE mm.conversation_id = c.id AND mm.left_at IS NULL) AS member_count,
              EXISTS (SELECT 1 FROM ${S}.members mm WHERE mm.conversation_id = c.id AND mm.user_id = $2 AND mm.left_at IS NULL) AS joined
         FROM ${S}.conversations c
        WHERE c.org_id = $1 AND c.kind = 'channel' AND c.visibility = 'public' AND c.archived_at IS NULL
          AND ($3 = '' OR c.title ILIKE '%' || $3 || '%' ESCAPE '\\' OR c.description ILIKE '%' || $3 || '%' ESCAPE '\\')
        ORDER BY member_count DESC, c.title
        LIMIT 200`,
      [user.orgId, user.id, likeEscape(q)]
    );
    return result.map((entry) => ({
      id: entry.id,
      title: entry.title,
      description: entry.description,
      posting: entry.posting,
      avatarColor: entry.avatar_color,
      memberCount: entry.member_count,
      joined: entry.joined,
      lastMessageAt: entry.last_message_at ? new Date(entry.last_message_at).toISOString() : null,
    }));
  }

  async function joinChannel(user, conversationId) {
    const conversation = await loadConversation(user, conversationId);
    const member = await loadMember(conversation.id, user.id);
    if (isActive(member)) return conversationFor(user, conversation.id);
    if (!canJoin(conversation, user)) fail('not_found', 404);
    await db.transaction(async (tx) => {
      const locked = await loadConversation(user, conversationId, tx, { forUpdate: true });
      await insertMember(tx, locked, user.id, 'member', {
        notifyLevel: locked.posting === 'admins' ? 'all' : 'mentions',
      });
      const line = await systemMessage(tx, locked, user.id, { event: 'joined' });
      await audit(user, 'channel.join', { conversationId: locked.id }, tx);
      return line;
    });
    await announceSystem(user, conversation.id);
    return conversationFor(user, conversation.id);
  }

  /**
   * A system line said by the assistant (someone is on leave today), once per
   * conversation and `onceKey`: never counted as unread, never rung.
   */
  async function postNotice(user, conversationId, meta, onceKey) {
    const row = await db.transaction(async (tx) => {
      const conversation = await loadConversation(user, conversationId, tx, { forUpdate: true });
      if (onceKey) {
        const seen = await tx.row(`SELECT id FROM ${S}.messages WHERE conversation_id = $1 AND kind = 'system' AND meta->>'once' = $2 LIMIT 1`, [conversation.id, onceKey]);
        if (seen) return null;
      }
      return systemMessage(tx, conversation, ASSISTANT_ID, { ...meta, ...(onceKey ? { once: onceKey } : {}) });
    });
    if (!row) return null;
    const [message] = await hydrate([row], user);
    realtime.publish(await activeMemberIds(conversationId), 'message.created', { conversationId, message }, { ref: { messageId: row.id } });
    return message;
  }

  /** After a membership change: everybody inside sees the system line and the new roster. */
  async function announceSystem(user, conversationId, extraRecipients = []) {
    const recipients = await activeMemberIds(conversationId);
    const last = await db.row(
      `SELECT * FROM ${S}.messages WHERE conversation_id = $1 AND kind = 'system' ORDER BY seq DESC LIMIT 1`,
      [conversationId]
    );
    if (last) {
      const [message] = await hydrate([last], user);
      realtime.publish(recipients, 'message.created', { conversationId, message }, { ref: { messageId: last.id } });
    }
    realtime.publish([...recipients, ...extraRecipients], 'conversation.updated', { conversationId });
  }

  /* ── room administration ────────────────────────────────────────── */

  async function updateConversation(user, conversationId, patch) {
    const { conversation, member } = await (async () => {
      const found = await loadConversation(user, conversationId);
      return { conversation: found, member: await loadMember(found.id, user.id) };
    })();
    if (!canManage(conversation, member, user)) fail(isActive(member) ? 'forbidden' : 'not_found', isActive(member) ? 403 : 404);
    if (conversation.archived_at && patch?.archived !== false) fail('conversation_archived', 409);

    const changes = {};
    if (patch?.title !== undefined) {
      const title = cleanText(patch.title, CHAT_LIMITS.titleLength);
      if (!title) fail('title_required');
      if (title !== conversation.title) changes.title = title;
    }
    if (patch?.description !== undefined) {
      const description = cleanText(patch.description, CHAT_LIMITS.descriptionLength);
      if (description !== conversation.description) changes.description = description;
    }
    if (patch?.posting !== undefined && conversation.kind === 'channel') {
      const posting = patch.posting === 'admins' ? 'admins' : 'all';
      if (posting !== conversation.posting) changes.posting = posting;
    }
    if (patch?.visibility !== undefined && conversation.kind === 'channel') {
      const visibility = patch.visibility === 'public' ? 'public' : 'private';
      if (visibility !== conversation.visibility) changes.visibility = visibility;
    }
    if (patch?.archived !== undefined) {
      const archived = Boolean(patch.archived);
      if (archived !== Boolean(conversation.archived_at)) changes.archived_at = archived ? new Date() : null;
    }
    if (Object.keys(changes).length === 0) return conversationFor(user, conversation.id);

    await db.transaction(async (tx) => {
      const keys = Object.keys(changes);
      const sets = keys.map((key, index) => `${key} = $${index + 3}`).join(', ');
      await tx.query(`UPDATE ${S}.conversations SET ${sets}, updated_at = now() WHERE id = $1 AND org_id = $2`, [
        conversation.id,
        user.orgId,
        ...keys.map((key) => changes[key]),
      ]);
      for (const key of keys) {
        const event =
          key === 'archived_at' ? (changes.archived_at ? 'archived' : 'unarchived') : key === 'title' ? 'renamed' : key;
        await systemMessage(tx, conversation, user.id, {
          event,
          ...(key === 'title' ? { title: changes.title } : {}),
          ...(key === 'posting' ? { posting: changes.posting } : {}),
          ...(key === 'visibility' ? { visibility: changes.visibility } : {}),
        });
      }
      await audit(user, 'conversation.update', { conversationId: conversation.id, meta: { fields: keys } }, tx);
    });
    // Several system lines may have been written; send the roster refresh and
    // let clients fetch the tail.
    const recipients = await activeMemberIds(conversation.id);
    const lines = await db.rows(
      `SELECT * FROM ${S}.messages WHERE conversation_id = $1 AND kind = 'system' AND created_at > now() - interval '5 seconds'
        ORDER BY seq`,
      [conversation.id]
    );
    for (const message of await hydrate(lines, user)) {
      realtime.publish(recipients, 'message.created', { conversationId: conversation.id, message }, { ref: { messageId: message.id } });
    }
    realtime.publish(recipients, 'conversation.updated', { conversationId: conversation.id });
    return conversationFor(user, conversation.id);
  }

  async function addMembers(user, conversationId, ids) {
    const conversation = await loadConversation(user, conversationId);
    const member = await loadMember(conversation.id, user.id);
    if (!canAddMembers(conversation, member, user)) fail(isActive(member) ? 'forbidden' : 'not_found', isActive(member) ? 403 : 404);
    const requested = await validPeople(user, ids);
    const current = new Set(await activeMemberIds(conversation.id));
    const added = requested.filter((id) => !current.has(id));
    if (added.length === 0) return conversationDetail(user, conversation.id);
    if (current.size + added.length > CHAT_LIMITS.groupMembers) fail('too_many_members');

    await db.transaction(async (tx) => {
      const locked = await loadConversation(user, conversationId, tx, { forUpdate: true });
      // Newcomers to a group start reading from the moment they join; a
      // channel is a public record, so its history is theirs to read.
      const clearedSeq = locked.kind === 'group' ? locked.last_seq : 0;
      const level = locked.kind === 'channel' && locked.posting === 'all' ? 'mentions' : 'all';
      for (const id of added) await insertMember(tx, locked, id, 'member', { clearedSeq, notifyLevel: level });
      await systemMessage(tx, locked, user.id, { event: 'added', targetIds: added });
      await audit(user, 'member.add', { conversationId: locked.id, meta: { userIds: added } }, tx);
    });
    await announceSystem(user, conversation.id);
    await hooks.onAddedToRoom?.(user, conversation, added);
    return conversationDetail(user, conversation.id);
  }

  async function removeMember(user, conversationId, targetId) {
    const conversation = await loadConversation(user, conversationId);
    const member = await loadMember(conversation.id, user.id);
    if (String(targetId) === user.id) return leave(user, conversationId);
    const target = await loadMember(conversation.id, String(targetId));
    if (!canRemoveMember(conversation, member, target, user)) {
      fail(isActive(member) || user.isAdmin ? 'forbidden' : 'not_found', isActive(member) || user.isAdmin ? 403 : 404);
    }
    await db.transaction(async (tx) => {
      const locked = await loadConversation(user, conversationId, tx, { forUpdate: true });
      await tx.query(`UPDATE ${S}.members SET left_at = now() WHERE conversation_id = $1 AND user_id = $2`, [
        locked.id,
        target.user_id,
      ]);
      await systemMessage(tx, locked, user.id, { event: 'removed', targetIds: [target.user_id] });
      await audit(user, 'member.remove', { conversationId: locked.id, targetId: target.user_id }, tx);
    });
    await announceSystem(user, conversation.id);
    realtime.publish([target.user_id], 'conversation.removed', { conversationId: conversation.id });
    return conversationDetail(user, conversation.id);
  }

  async function setRole(user, conversationId, targetId, role) {
    if (!['admin', 'member'].includes(role)) fail('invalid_role');
    const { conversation, member } = await readable(user, conversationId);
    const target = await loadMember(conversation.id, String(targetId));
    if (!canChangeRole(conversation, member, target)) fail('forbidden', 403);
    if (target.role === role) return conversationDetail(user, conversation.id);
    await db.transaction(async (tx) => {
      const locked = await loadConversation(user, conversationId, tx, { forUpdate: true });
      await tx.query(`UPDATE ${S}.members SET role = $3 WHERE conversation_id = $1 AND user_id = $2`, [
        locked.id,
        target.user_id,
        role,
      ]);
      await systemMessage(tx, locked, user.id, { event: role === 'admin' ? 'promoted' : 'demoted', targetIds: [target.user_id] });
      await audit(user, 'member.role', { conversationId: locked.id, targetId: target.user_id, meta: { role } }, tx);
    });
    await announceSystem(user, conversation.id);
    return conversationDetail(user, conversation.id);
  }

  /**
   * Leaving. The owner can leave too — a room is not held hostage by the
   * person who made it — and ownership passes to the longest-serving admin,
   * or failing that the longest-serving member. The last person out leaves an
   * empty room behind, which is archived.
   */
  async function leave(user, conversationId) {
    const { conversation, member } = await readable(user, conversationId);
    if (!canLeave(conversation)) fail('cannot_leave');
    await db.transaction(async (tx) => {
      const locked = await loadConversation(user, conversationId, tx, { forUpdate: true });
      await tx.query(`UPDATE ${S}.members SET left_at = now() WHERE conversation_id = $1 AND user_id = $2`, [
        locked.id,
        user.id,
      ]);
      let heir = null;
      if (member.role === 'owner') {
        heir = await tx.row(
          `SELECT user_id FROM ${S}.members WHERE conversation_id = $1 AND left_at IS NULL
            ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at LIMIT 1`,
          [locked.id]
        );
        if (heir) {
          await tx.query(`UPDATE ${S}.members SET role = 'owner' WHERE conversation_id = $1 AND user_id = $2`, [
            locked.id,
            heir.user_id,
          ]);
        } else {
          await tx.query(`UPDATE ${S}.conversations SET archived_at = now() WHERE id = $1`, [locked.id]);
        }
      }
      await systemMessage(tx, locked, user.id, { event: 'left', ...(heir ? { newOwnerId: heir.user_id } : {}) });
      await audit(user, 'member.leave', { conversationId: locked.id, meta: heir ? { newOwnerId: heir.user_id } : {} }, tx);
    });
    await announceSystem(user, conversation.id);
    realtime.publish([user.id], 'conversation.removed', { conversationId: conversation.id });
    return { ok: true };
  }

  /** Personal preferences on one conversation: mute, level, pin, archive, clear. */
  async function updateMyMembership(user, conversationId, patch) {
    const { conversation, member } = await readable(user, conversationId);
    const changes = {};
    if (patch?.notifyLevel !== undefined) {
      if (!NOTIFY_LEVELS.includes(patch.notifyLevel)) fail('invalid_notify_level');
      changes.notify_level = patch.notifyLevel;
    }
    if (patch?.mutedUntil !== undefined) {
      if (patch.mutedUntil === null) changes.muted_until = null;
      else if (patch.mutedUntil === 'forever') changes.muted_until = new Date('9999-12-31T00:00:00Z');
      else {
        const until = new Date(patch.mutedUntil);
        if (Number.isNaN(until.getTime())) fail('invalid_mute');
        changes.muted_until = until;
      }
    }
    if (patch?.pinned !== undefined) changes.pinned_at = patch.pinned ? new Date() : null;
    if (patch?.archived !== undefined) changes.archived_at = patch.archived ? new Date() : null;
    if (patch?.clear === true) changes.cleared_seq = conversation.last_seq;
    if (Object.keys(changes).length === 0) return conversationFor(user, conversation.id);
    if (changes.pinned_at) {
      const pinnedCount = await db.row(
        `SELECT count(*) AS n FROM ${S}.members WHERE org_id = $1 AND user_id = $2 AND pinned_at IS NOT NULL AND left_at IS NULL`,
        [user.orgId, user.id]
      );
      if (!member.pinned_at && pinnedCount.n >= 10) fail('too_many_pinned');
    }
    const keys = Object.keys(changes);
    await db.query(
      `UPDATE ${S}.members SET ${keys.map((key, index) => `${key} = $${index + 3}`).join(', ')}
        ${changes.cleared_seq !== undefined ? ', last_read_seq = GREATEST(last_read_seq, cleared_seq)' : ''}
        WHERE conversation_id = $1 AND user_id = $2`,
      [conversation.id, user.id, ...keys.map((key) => changes[key])]
    );
    realtime.publish([user.id], 'conversation.updated', { conversationId: conversation.id });
    return conversationFor(user, conversation.id);
  }

  /* ── messages ───────────────────────────────────────────────────── */

  async function listMessages(user, conversationId, { before, after, around, aroundId, limit } = {}) {
    const { member } = await readable(user, conversationId);
    // A link names a message, not a position: find its position here.
    if (aroundId && isUuid(aroundId) && (around === undefined || around === null || around === '')) {
      const target = await db.row(`SELECT seq FROM ${S}.messages WHERE id = $1 AND conversation_id = $2`, [aroundId, conversationId]);
      if (target) around = target.seq;
    }
    const size = clampInt(limit, 1, 100, CHAT_LIMITS.pageSize);
    const floor = member.cleared_seq;
    let result;
    if (around !== undefined && around !== null && around !== '') {
      const pivot = Math.max(Number(around) || 0, floor + 1);
      const half = Math.floor(size / 2);
      const older = await db.rows(
        `SELECT * FROM ${S}.messages WHERE conversation_id = $1 AND seq < $2 AND seq > $3 ORDER BY seq DESC LIMIT $4`,
        [conversationId, pivot, floor, half]
      );
      const newer = await db.rows(
        `SELECT * FROM ${S}.messages WHERE conversation_id = $1 AND seq >= $2 ORDER BY seq ASC LIMIT $3`,
        [conversationId, pivot, size - half]
      );
      result = [...older.reverse(), ...newer];
    } else if (after !== undefined && after !== null && after !== '') {
      result = await db.rows(
        `SELECT * FROM ${S}.messages WHERE conversation_id = $1 AND seq > GREATEST($2::bigint, $3::bigint) ORDER BY seq ASC LIMIT $4`,
        [conversationId, Number(after) || 0, floor, size]
      );
    } else {
      const ceiling = before !== undefined && before !== null && before !== '' ? Number(before) || 0 : Number.MAX_SAFE_INTEGER;
      result = (
        await db.rows(
          `SELECT * FROM ${S}.messages WHERE conversation_id = $1 AND seq < $2 AND seq > $3 ORDER BY seq DESC LIMIT $4`,
          [conversationId, ceiling, floor, size]
        )
      ).reverse();
    }
    const messages = await hydrate(result, user);
    const first = messages[0]?.seq ?? null;
    return {
      messages,
      hasOlder: first !== null && first > floor + 1,
      floorSeq: floor,
    };
  }

  /**
   * Post a message. The heart of the module, so in order:
   * lock the room, check the right to post, honour a retried send, validate,
   * number it, store it, attach its files, mark it read for the sender —
   * commit — then tell people.
   */
  async function sendMessage(
    user,
    conversationId,
    input,
    { asAssistant = false, onBehalfOf = null, kind = 'text', meta = {}, internal = false } = {}
  ) {
    // Internal callers (a dispatch to fifty people) are bounded by their own
    // limits; this one is for a person typing, or a script pretending to.
    if (!internal && !sendLimiter(user.id)) fail('rate_limited', 429);
    const body = String(input?.body ?? '').replace(/\r\n/g, '\n');
    const trimmed = body.trim();
    const fileIds = [...new Set(Array.isArray(input?.fileIds) ? input.fileIds.map(String) : [])];
    const clientId = input?.clientId ? String(input.clientId).slice(0, 64) : null;
    if (trimmed.length === 0 && fileIds.length === 0 && kind === 'text' && !meta?.template) fail('empty_message');
    if (body.length > CHAT_LIMITS.messageLength) fail('message_too_long');
    if (fileIds.length > CHAT_LIMITS.filesPerMessage) fail('too_many_files');
    if (fileIds.some((id) => !isUuid(id))) fail('unknown_file');
    const senderId = asAssistant ? ASSISTANT_ID : user.id;

    const outcome = await db.transaction(async (tx) => {
      const conversation = await loadConversation(user, conversationId, tx, { forUpdate: true });
      const member = await loadMember(conversation.id, user.id, tx);
      // The assistant speaks into somebody else's assistant thread on an
      // administrator's behalf; that path is authorised by the caller.
      if (!asAssistant) {
        if (!canRead(conversation, member)) fail('not_found', 404);
        if (!canPost(conversation, member)) fail(conversation.archived_at ? 'conversation_archived' : 'read_only', 403);
        if (conversation.kind === 'direct') {
          const peerRow = await tx.row(
            `SELECT user_id FROM ${S}.members WHERE conversation_id = $1 AND user_id <> $2 LIMIT 1`,
            [conversation.id, user.id]
          );
          if (peerRow) {
            const directory = await people(user.orgId);
            if (!directory.has(peerRow.user_id)) fail('peer_unavailable', 409);
          }
        }
      }

      if (clientId) {
        const existing = await tx.row(
          `SELECT * FROM ${S}.messages WHERE conversation_id = $1 AND sender_id = $2 AND client_id = $3`,
          [conversation.id, senderId, clientId]
        );
        if (existing) return { conversation, row: existing, duplicate: true };
      }

      let replyTo = null;
      if (input?.replyToId) {
        if (!isUuid(input.replyToId)) fail('invalid_reply');
        replyTo = await tx.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2`, [
          input.replyToId,
          conversation.id,
        ]);
        if (!replyTo || replyTo.seq <= (member?.cleared_seq ?? 0)) fail('invalid_reply');
      }

      const parsed = parseMentions(body);
      if (parsed.ids.length > CHAT_LIMITS.mentionsPerMessage) fail('too_many_mentions');
      const members = new Set(await activeMemberIds(conversation.id, tx));
      // Only people in the room are recorded as mentioned: they are the ones
      // who can open it. A colleague named from outside stays a name.
      const mentions = parsed.ids.filter((id) => members.has(id) && id !== user.id);
      const mentionAll = parsed.all && (asAssistant || canMentionAll(conversation, member));

      const next = await tx.row(
        `UPDATE ${S}.conversations SET last_seq = last_seq + 1, last_message_at = now(), updated_at = now()
          WHERE id = $1 RETURNING last_seq`,
        [conversation.id]
      );
      const row = await tx.row(
        `INSERT INTO ${S}.messages (id, conversation_id, org_id, seq, sender_id, kind, body, mentions, mention_all, reply_to_id, meta, client_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [
          newId(),
          conversation.id,
          user.orgId,
          next.last_seq,
          senderId,
          kind,
          body,
          mentions,
          mentionAll,
          replyTo?.id ?? null,
          { ...meta, ...(onBehalfOf ? { onBehalfOf } : {}), ...(input?.forwarded ? { forwarded: true } : {}) },
          clientId,
        ]
      );

      if (fileIds.length) {
        const attached = await tx.rows(
          `UPDATE ${S}.files SET message_id = $1
            WHERE id = ANY($2) AND conversation_id = $3 AND uploader_id = $4 AND message_id IS NULL
          RETURNING id`,
          [row.id, fileIds, conversation.id, user.id]
        );
        if (attached.length !== fileIds.length) fail('unknown_file');
      }

      if (!asAssistant && member) {
        await tx.query(
          `UPDATE ${S}.members SET last_read_seq = GREATEST(last_read_seq, $3), last_delivered_seq = GREATEST(last_delivered_seq, $3),
                  archived_at = NULL
            WHERE conversation_id = $1 AND user_id = $2`,
          [conversation.id, user.id, row.seq]
        );
      }
      return { conversation, row, replyTo, duplicate: false, members: [...members] };
    });

    const [message] = await hydrate([outcome.row], user);
    if (outcome.duplicate) return message;

    realtime.publish(outcome.members, 'message.created', { conversationId: outcome.conversation.id, message }, {
      ref: { messageId: message.id },
    });
    // Notifications and the assistant run after the reply has gone back; a
    // slow phone push service must not hold up the sender's tick.
    setImmediate(() => {
      Promise.resolve(
        hooks.afterMessage?.({ user, conversation: outcome.conversation, message, replyTo: outcome.replyTo, asAssistant })
      ).catch((error) => log.error('[chat] after-message hook failed —', error));
    });
    return message;
  }

  /**
   * Adds fields to a message's meta from the server side (a voice note's
   * transcript, once it is ready) and tells the room. Never from a request.
   */
  async function patchMessageMeta(messageId, patch, viewer) {
    const updated = await db.row(`UPDATE ${S}.messages SET meta = meta || $2::jsonb WHERE id = $1 AND deleted_at IS NULL RETURNING *`, [messageId, JSON.stringify(patch)]);
    if (!updated) return null;
    const [message] = await hydrate([updated], viewer);
    const members = await activeMemberIds(updated.conversation_id);
    realtime.publish(members, 'message.updated', { conversationId: updated.conversation_id, message }, { ref: { messageId: message.id } });
    return message;
  }

  async function editMessage(user, conversationId, messageId, input) {
    const { conversation } = await readable(user, conversationId);
    const found = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2`, [messageId, conversation.id]);
    if (!found) fail('not_found', 404);
    if (!canEditMessage(found, user)) fail('cannot_edit', 403);
    const body = String(input?.body ?? '').replace(/\r\n/g, '\n');
    if (!body.trim()) fail('empty_message');
    if (body.length > CHAT_LIMITS.messageLength) fail('message_too_long');
    if (body === found.body) return (await hydrate([found], user))[0];
    const members = new Set(await activeMemberIds(conversation.id));
    const parsed = parseMentions(body);
    // An edit keeps the mentions it started with and adds new ones for
    // highlighting, but never rings anybody: a ping is an event, not a field.
    const mentions = [...new Set([...found.mentions, ...parsed.ids.filter((id) => members.has(id) && id !== user.id)])];
    const updated = await db.row(
      `UPDATE ${S}.messages SET body = $2, mentions = $3, edited_at = now() WHERE id = $1 RETURNING *`,
      [found.id, body, mentions]
    );
    const [message] = await hydrate([updated], user);
    realtime.publish([...members], 'message.updated', { conversationId: conversation.id, message }, { ref: { messageId: message.id } });
    return message;
  }

  async function deleteMessage(user, conversationId, messageId) {
    const { conversation, member } = await readable(user, conversationId);
    const found = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2`, [messageId, conversation.id]);
    if (!found) fail('not_found', 404);
    if (!canDeleteMessage(conversation, member, found, user)) fail('cannot_delete', 403);
    const updated = await db.transaction(async (tx) => {
      const row = await tx.row(
        `UPDATE ${S}.messages SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING *`,
        [found.id, user.id]
      );
      await tx.query(`DELETE FROM ${S}.pins WHERE message_id = $1`, [found.id]);
      if (row && found.sender_id !== user.id) {
        await audit(user, 'message.delete_other', { conversationId: conversation.id, targetId: found.id, meta: { senderId: found.sender_id } }, tx);
      }
      return row;
    });
    const [message] = await hydrate([updated ?? found], user);
    const members = await activeMemberIds(conversation.id);
    realtime.publish(members, 'message.updated', { conversationId: conversation.id, message }, { ref: { messageId: message.id } });
    return message;
  }

  async function toggleReaction(user, conversationId, messageId, emoji) {
    const { conversation } = await readable(user, conversationId);
    const value = String(emoji || '').trim();
    if (!EMOJI.test(value)) fail('invalid_reaction');
    const found = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2`, [messageId, conversation.id]);
    if (!found || found.deleted_at || found.kind === 'system') fail('not_found', 404);
    const removed = await db.row(
      `DELETE FROM ${S}.reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3 RETURNING 1 AS ok`,
      [found.id, user.id, value]
    );
    if (!removed) {
      const distinct = await db.row(`SELECT count(DISTINCT emoji) AS n FROM ${S}.reactions WHERE message_id = $1`, [found.id]);
      if (distinct.n >= 20) fail('too_many_reactions');
      await db.query(`INSERT INTO ${S}.reactions (message_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
        found.id,
        user.id,
        value,
      ]);
    }
    const [message] = await hydrate([found], user);
    const members = await activeMemberIds(conversation.id);
    realtime.publish(members, 'message.updated', { conversationId: conversation.id, message }, { ref: { messageId: message.id } });
    if (!removed) {
      setImmediate(() => {
        Promise.resolve(hooks.afterReaction?.({ user, conversation, message, emoji: value })).catch(() => {});
      });
    }
    return message;
  }

  async function setPinned(user, conversationId, messageId, pinned) {
    const { conversation, member } = await readable(user, conversationId);
    if (!canPin(conversation, member)) fail('forbidden', 403);
    const found = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2`, [messageId, conversation.id]);
    if (!found || found.deleted_at || found.kind === 'system') fail('not_found', 404);
    if (pinned) {
      const count = await db.row(`SELECT count(*) AS n FROM ${S}.pins WHERE conversation_id = $1`, [conversation.id]);
      if (count.n >= CHAT_LIMITS.pinsPerConversation) fail('too_many_pins');
      await db.query(
        `INSERT INTO ${S}.pins (conversation_id, message_id, pinned_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [conversation.id, found.id, user.id]
      );
    } else {
      await db.query(`DELETE FROM ${S}.pins WHERE conversation_id = $1 AND message_id = $2`, [conversation.id, found.id]);
    }
    const [message] = await hydrate([found], user);
    const members = await activeMemberIds(conversation.id);
    realtime.publish(members, 'message.updated', { conversationId: conversation.id, message }, { ref: { messageId: message.id } });
    realtime.publish(members, 'conversation.updated', { conversationId: conversation.id });
    return message;
  }

  /**
   * Forwarding copies the words and the files into each target the sender can
   * post in. Files are copied inside the database, so nothing is downloaded
   * and re-uploaded, and deleting the original later does not reach the copy.
   */
  async function forwardMessage(user, conversationId, messageId, targetIds) {
    const { conversation } = await readable(user, conversationId);
    const found = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2`, [messageId, conversation.id]);
    if (!found || found.deleted_at || found.kind !== 'text') fail('not_found', 404);
    const targets = [...new Set((Array.isArray(targetIds) ? targetIds : []).map(String))];
    if (targets.length === 0) fail('targets_required');
    if (targets.length > CHAT_LIMITS.forwardTargets) fail('too_many_targets');
    const sourceFiles = await db.rows(`SELECT * FROM ${S}.files WHERE message_id = $1`, [found.id]);
    const results = [];
    for (const target of targets) {
      try {
        const { conversation: destination, member } = await readable(user, target);
        if (!canPost(destination, member)) fail('read_only', 403);
        const copies = [];
        for (const file of sourceFiles) {
          const copyId = newId();
          await db.transaction(async (tx) => {
            await tx.query(
              `INSERT INTO ${S}.files (id, org_id, conversation_id, uploader_id, name, mime, size, sha256)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [copyId, user.orgId, destination.id, user.id, file.name, file.mime, file.size, file.sha256]
            );
            await tx.query(
              `INSERT INTO ${S}.file_blobs (file_id, bytes) SELECT $1, bytes FROM ${S}.file_blobs WHERE file_id = $2`,
              [copyId, file.id]
            );
          });
          copies.push(copyId);
        }
        const message = await sendMessage(user, destination.id, { body: found.body, fileIds: copies, forwarded: true });
        results.push({ conversationId: destination.id, ok: true, messageId: message.id });
      } catch (error) {
        results.push({ conversationId: target, ok: false, error: error.code ?? 'failed' });
      }
    }
    return { results };
  }

  /** When a read or delivered position moved (receipt_marks): a lost one only loses a time, never a receipt. */
  async function markTime(conversationId, userId, kind, seq) {
    await db
      .query(`INSERT INTO ${S}.receipt_marks (conversation_id, user_id, kind, seq) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [conversationId, userId, kind, seq])
      .catch((error) => log.warn('[chat] receipt time not kept —', error.message));
  }

  /** Marks older than the edit-and-info horizon (180 days) go; read state itself lives on `members`. */
  async function sweepReceiptMarks() {
    const result = await db.query(`DELETE FROM ${S}.receipt_marks WHERE at < now() - interval '180 days'`);
    return result.rowCount;
  }

  async function markRead(user, conversationId, seq) {
    const { conversation, member } = await readable(user, conversationId);
    const target = Math.min(Math.max(Number(seq) || 0, 0), conversation.last_seq);
    if (target <= member.last_read_seq) return { lastReadSeq: member.last_read_seq };
    await db.query(
      `UPDATE ${S}.members SET last_read_seq = $3, last_delivered_seq = GREATEST(last_delivered_seq, $3)
        WHERE conversation_id = $1 AND user_id = $2`,
      [conversation.id, user.id, target]
    );
    await markTime(conversation.id, user.id, 'read', target);
    await markTime(conversation.id, user.id, 'delivered', target);
    const settings = await db.row(`SELECT read_receipts FROM ${S}.user_settings WHERE org_id = $1 AND user_id = $2`, [
      user.orgId,
      user.id,
    ]);
    const members = await activeMemberIds(conversation.id);
    if (settings?.read_receipts !== false) {
      realtime.publish(members, 'receipt', { conversationId: conversation.id, userId: user.id, readSeq: target, deliveredSeq: target });
    } else {
      // Their other devices still need to clear the badge.
      realtime.publish([user.id], 'receipt', { conversationId: conversation.id, userId: user.id, readSeq: target, deliveredSeq: target });
    }
    return { lastReadSeq: target };
  }

  async function markUnread(user, conversationId, seq) {
    const { conversation } = await readable(user, conversationId);
    const target = Math.max(Math.min(Number(seq) || 0, conversation.last_seq) - 1, 0);
    await db.query(`UPDATE ${S}.members SET last_read_seq = $3 WHERE conversation_id = $1 AND user_id = $2`, [
      conversation.id,
      user.id,
      target,
    ]);
    realtime.publish([user.id], 'conversation.updated', { conversationId: conversation.id });
    return { lastReadSeq: target };
  }

  async function typing(user, conversationId) {
    const key = `${user.id}|${conversationId}`;
    const last = typingThrottle.get(key) ?? 0;
    if (Date.now() - last < 2000) return { ok: true };
    typingThrottle.set(key, Date.now());
    if (typingThrottle.size > 5000) typingThrottle.clear();
    const { conversation, member } = await readable(user, conversationId);
    if (!canPost(conversation, member)) return { ok: true };
    const members = (await activeMemberIds(conversation.id)).filter((id) => id !== user.id);
    realtime.publish(members, 'typing', { conversationId: conversation.id, userId: user.id });
    return { ok: true };
  }

  /* ── search, mentions, files ────────────────────────────────────── */

  async function search(user, { q, conversationId, limit } = {}) {
    const text = cleanText(q, 120);
    if (text.length < 2) return { results: [] };
    const size = clampInt(limit, 1, CHAT_LIMITS.searchResults, CHAT_LIMITS.searchResults);
    const params = [user.orgId, user.id, likeEscape(text), size];
    let scope = '';
    if (conversationId) {
      if (!isUuid(conversationId)) fail('not_found', 404);
      params.push(conversationId);
      scope = `AND x.conversation_id = $5`;
    }
    const result = await db.rows(
      `SELECT x.* FROM ${S}.messages x
         JOIN ${S}.members m ON m.conversation_id = x.conversation_id AND m.user_id = $2 AND m.left_at IS NULL
        WHERE x.org_id = $1 AND x.deleted_at IS NULL AND x.kind IN ('text', 'task') AND x.seq > m.cleared_seq
          AND x.body ILIKE '%' || $3 || '%' ESCAPE '\\' ${scope}
        ORDER BY x.created_at DESC LIMIT $4`,
      params
    );
    return { results: await hydrate(result, user) };
  }

  async function mentionsFeed(user, { before } = {}) {
    const result = await db.rows(
      `SELECT x.* FROM ${S}.messages x
         JOIN ${S}.members m ON m.conversation_id = x.conversation_id AND m.user_id = $2 AND m.left_at IS NULL
        WHERE x.org_id = $1 AND x.deleted_at IS NULL AND x.seq > m.cleared_seq AND x.sender_id <> $2
          AND ($2 = ANY (x.mentions) OR x.mention_all OR x.reply_to_id IN (
                SELECT id FROM ${S}.messages r WHERE r.conversation_id = x.conversation_id AND r.sender_id = $2))
          AND ($3::timestamptz IS NULL OR x.created_at < $3::timestamptz)
        ORDER BY x.created_at DESC LIMIT 50`,
      [user.orgId, user.id, before ? new Date(before) : null]
    );
    return { results: await hydrate(result, user) };
  }

  async function conversationFiles(user, conversationId, { kind } = {}) {
    const { member } = await readable(user, conversationId);
    const imagesOnly = kind === 'media';
    const docsOnly = kind === 'docs';
    const result = await db.rows(
      `SELECT f.* FROM ${S}.files f JOIN ${S}.messages x ON x.id = f.message_id
        WHERE f.conversation_id = $1 AND x.deleted_at IS NULL AND x.seq > $2
          ${imagesOnly ? `AND f.mime LIKE 'image/%'` : ''} ${docsOnly ? `AND f.mime NOT LIKE 'image/%'` : ''}
        ORDER BY f.created_at DESC LIMIT 200`,
      [conversationId, member.cleared_seq]
    );
    return { files: result.map(publicFile) };
  }

  async function messageInfo(user, conversationId, messageId) {
    const detail = await conversationDetail(user, conversationId);
    const found = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2`, [messageId, conversationId]);
    if (!found) fail('not_found', 404);
    // The sender sees who read their message; in a group or channel, so do its
    // moderators and the workspace's admins, for any message.
    const mine = found.sender_id === user.id;
    const room = detail.conversation?.kind === 'group' || detail.conversation?.kind === 'channel';
    const moderator = detail.members.some((entry) => entry.userId === user.id && (entry.role === 'owner' || entry.role === 'admin'));
    if (!mine && !(room && (user.isAdmin || moderator))) fail('forbidden', 403);
    const others = detail.members.filter((entry) => entry.userId !== found.sender_id);
    // When: the first time each person's position reached this message. Never a read
    // time for someone who hides receipts (their read position is not shown either).
    const marks = await db.rows(
      `SELECT user_id, kind, min(at) AS at FROM ${S}.receipt_marks
        WHERE conversation_id = $1 AND seq >= $2 GROUP BY user_id, kind`,
      [conversationId, found.seq]
    );
    const hides = new Set(others.filter((entry) => entry.lastReadSeq === null).map((entry) => entry.userId));
    const times = {};
    for (const mark of marks) {
      if (mark.user_id === found.sender_id || !others.some((entry) => entry.userId === mark.user_id)) continue;
      if (mark.kind === 'read' && hides.has(mark.user_id)) continue;
      times[mark.user_id] = { ...times[mark.user_id], [mark.kind === 'read' ? 'readAt' : 'deliveredAt']: new Date(mark.at).toISOString() };
    }
    return {
      times,
      sentAt: new Date(found.created_at).toISOString(),
      readBy: others.filter((entry) => entry.lastReadSeq !== null && entry.lastReadSeq >= found.seq).map((entry) => entry.userId),
      deliveredTo: others
        .filter((entry) => entry.lastDeliveredSeq !== null && entry.lastDeliveredSeq >= found.seq && !(entry.lastReadSeq >= found.seq))
        .map((entry) => entry.userId),
      pending: others.filter((entry) => entry.lastDeliveredSeq === null || entry.lastDeliveredSeq < found.seq).map((entry) => entry.userId),
      hidden: others.filter((entry) => entry.lastReadSeq === null).length,
    };
  }

  /* ── settings ───────────────────────────────────────────────────── */

  async function updateSettings(user, patch) {
    const map = {
      desktopAlerts: 'desktop_alerts',
      sound: 'sound',
      previews: 'previews',
      enterToSend: 'enter_to_send',
      readReceipts: 'read_receipts',
    };
    const changes = {};
    for (const [key, column] of Object.entries(map)) {
      if (patch?.[key] !== undefined) changes[column] = Boolean(patch[key]);
    }
    if (patch?.dndUntil !== undefined) {
      if (patch.dndUntil === null) changes.dnd_until = null;
      else {
        const until = new Date(patch.dndUntil);
        if (Number.isNaN(until.getTime())) fail('invalid_dnd');
        changes.dnd_until = until;
      }
    }
    const keys = Object.keys(changes);
    if (keys.length) {
      await db.query(
        `INSERT INTO ${S}.user_settings (org_id, user_id, ${keys.join(', ')}) VALUES ($1, $2, ${keys.map((_, index) => `$${index + 3}`).join(', ')})
         ON CONFLICT (org_id, user_id) DO UPDATE SET ${keys.map((key) => `${key} = EXCLUDED.${key}`).join(', ')}, updated_at = now()`,
        [user.orgId, user.id, ...keys.map((key) => changes[key])]
      );
    }
    const row = await db.row(`SELECT * FROM ${S}.user_settings WHERE org_id = $1 AND user_id = $2`, [user.orgId, user.id]);
    const settings = publicSettings(row);
    realtime.publish([user.id], 'settings.updated', { settings });
    return settings;
  }

  async function auditLog(user, { before, action } = {}) {
    if (!user.isAdmin) fail('forbidden', 403);
    const result = await db.rows(
      `SELECT a.*, c.kind AS conversation_kind, c.visibility,
              CASE WHEN c.kind = 'channel' AND c.visibility = 'public' THEN c.title ELSE NULL END AS conversation_title
         FROM ${S}.audit a LEFT JOIN ${S}.conversations c ON c.id = a.conversation_id
        WHERE a.org_id = $1 AND ($2::bigint IS NULL OR a.id < $2::bigint) AND ($3::text IS NULL OR a.action LIKE $3 || '%')
        ORDER BY a.id DESC LIMIT 100`,
      [user.orgId, before ? Number(before) : null, action ? String(action) : null]
    );
    return {
      entries: result.map((entry) => ({
        id: entry.id,
        actorId: entry.actor_id,
        action: entry.action,
        conversationId: entry.conversation_id,
        conversationKind: entry.conversation_kind ?? null,
        // Groups and private rooms are not named to an auditor who is not in
        // them; "who talks to whom" is the first thing a log leaks.
        conversationTitle: entry.conversation_title ?? null,
        targetId: entry.target_id,
        meta: entry.meta,
        createdAt: new Date(entry.created_at).toISOString(),
      })),
    };
  }

  return {
    audit,
    readable,
    loadConversation,
    loadMember,
    activeMemberIds,
    settingsFor,
    hydrate,
    messageById,
    bootstrap,
    listConversations,
    conversationFor,
    conversationDetail,
    unreadSummary,
    openDirect,
    ensureAssistantConversation,
    assistantConversationOf,
    startAssistantConversation,
    assistantConversations,
    reopenAssistantConversation,
    createRoom,
    browseChannels,
    joinChannel,
    updateConversation,
    addMembers,
    removeMember,
    setRole,
    leave,
    updateMyMembership,
    listMessages,
    sendMessage,
    patchMessageMeta,
    postNotice,
    editMessage,
    deleteMessage,
    toggleReaction,
    setPinned,
    forwardMessage,
    markRead,
    markUnread,
    typing,
    search,
    mentionsFeed,
    conversationFiles,
    messageInfo,
    sweepReceiptMarks,
    updateSettings,
    auditLog,
    people,
    MENTION_ALL,
  };
}

/* ── utilities ────────────────────────────────────────────────────── */

export function isUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function cleanText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

export function likeEscape(value) {
  return String(value).replace(/[\\%_]/g, (character) => `\\${character}`);
}

function clampInt(value, min, max, fallback) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(number, min), max);
}

/** Sliding-window limiter, per key, in memory. Enough to stop a runaway script. */
export function rateLimiter({ limit, windowMs }) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((at) => now - at < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 10_000) hits.clear();
    return true;
  };
}
