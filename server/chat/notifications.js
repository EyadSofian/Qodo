/**
 * Qodo Chat — who gets alerted, and how.
 *
 * Every new message is counted as unread for everyone in the room; that part
 * is just arithmetic over read positions. An *alert* is a separate decision,
 * made here and only here, so the toast, the desktop notification and the
 * phone push can never disagree about whether something was worth a sound.
 *
 * The rule, per recipient (never the sender):
 *
 *   1. Room set to "none" → never.
 *   2. Mentioned by name, by @all, or replied to → yes, even in a muted room
 *      (muting a busy group is not asking to miss your own name).
 *   3. Muted room → no.
 *   4. Direct and assistant chats → yes.
 *   5. Groups and channels → only when the room is set to "all".
 *   6. Do-not-disturb → the alert is dropped everywhere; the unread stays.
 *
 * Delivery: a person with the app open gets a live `notify` event and their
 * own browser decides between a toast and a desktop notification depending
 * on what they are looking at. A person with nothing open gets a phone push.
 * Never both — the same message buzzing a phone while it is already on screen
 * is the fastest way to get notifications switched off for good.
 */

import { ASSISTANT_ID, plainText } from '../../shared/chat/protocol.js';

const S = 'qodo_chat';

export function decideAlert({ conversation, member, message, replyToSenderId, recipientId, now = Date.now() }) {
  if (!member || member.left_at) return null;
  if (member.notify_level === 'none') return null;
  const mentioned = message.mentions.includes(recipientId) || message.mentionAll;
  const repliedTo = replyToSenderId === recipientId;
  if (mentioned) return 'mention';
  if (repliedTo) return 'reply';
  const muted = member.muted_until && new Date(member.muted_until).getTime() > now;
  if (muted) return null;
  if (conversation.kind === 'direct' || conversation.kind === 'assistant') return 'message';
  if (member.notify_level === 'all') return 'message';
  return null;
}

export function createNotifier({ db, adapter, realtime, log = console }) {
  async function afterMessage({ user, conversation, message, replyTo }) {
    if (message.kind === 'system') return;
    const members = await db.rows(
      `SELECT * FROM ${S}.members WHERE conversation_id = $1 AND left_at IS NULL AND user_id <> $2`,
      [conversation.id, message.senderId]
    );
    if (members.length === 0) return;
    const ids = members.map((entry) => entry.user_id);
    const settingsRows = await db.rows(`SELECT * FROM ${S}.user_settings WHERE org_id = $1 AND user_id = ANY($2)`, [
      user.orgId,
      ids,
    ]);
    const settings = new Map(settingsRows.map((entry) => [entry.user_id, entry]));
    const directory = new Map((await adapter.directory(user.orgId)).map((person) => [person.id, person]));
    const nameOf = (id) => (id === ASSISTANT_ID ? 'Qodo Assistant' : directory.get(id)?.name ?? '…');
    const senderName =
      message.senderId === ASSISTANT_ID && message.meta?.onBehalfOf
        ? `Qodo Assistant · ${nameOf(message.meta.onBehalfOf)}`
        : nameOf(message.senderId);
    const roomName = conversation.kind === 'group' || conversation.kind === 'channel' ? conversation.title : null;
    const preview = previewOf(message, nameOf);
    const link = `${adapter.chatPath ?? '/chat'}?c=${conversation.id}&m=${message.id}`;
    const now = Date.now();

    for (const member of members) {
      const reason = decideAlert({
        conversation,
        member,
        message,
        replyToSenderId: replyTo?.sender_id ?? null,
        recipientId: member.user_id,
        now,
      });
      if (!reason) continue;
      const prefs = settings.get(member.user_id);
      if (prefs?.dnd_until && new Date(prefs.dnd_until).getTime() > now) continue;
      const showPreview = prefs?.previews !== false;
      const title = roomName ? `${senderName} · ${roomName}` : senderName;
      const body = showPreview ? preview : reason === 'mention' ? '@' : '•••';
      const payload = {
        conversationId: conversation.id,
        messageId: message.id,
        reason,
        title,
        body,
        senderId: message.senderId,
        link,
        sound: prefs?.sound !== false,
        desktop: prefs?.desktop_alerts !== false,
      };

      if (realtime.isOnline(member.user_id)) {
        realtime.publish([member.user_id], 'notify', payload);
        continue;
      }
      // Offline: the phone. A task card whose task system already pushed the
      // assignee stays quiet here rather than buzzing twice for one task.
      if (!message.meta?.silentPush) {
        try {
          await adapter.push?.({ id: member.user_id, orgId: user.orgId }, {
            title,
            body,
            link,
            tag: `qodo-chat-${conversation.id}`,
          });
        } catch (error) {
          log.warn('[chat] push failed —', error.message);
        }
      }
      // A mention also leaves a record in the host's notification centre, so
      // it is still there tomorrow after the push was swiped away.
      if (reason === 'mention') {
        try {
          await adapter.inbox?.({ id: member.user_id, orgId: user.orgId }, {
            type: 'chat.mention',
            actorId: message.senderId === ASSISTANT_ID ? message.meta?.onBehalfOf ?? null : message.senderId,
            title: { ar: `${senderName} ذكرك في المحادثة`, en: `${senderName} mentioned you` },
            body: showPreview ? preview : '',
            link,
          });
        } catch (error) {
          log.warn('[chat] inbox notification failed —', error.message);
        }
      }
    }
  }

  /** Being added to a room is worth a line in the host's notification centre. */
  async function addedToRoom(actor, conversation, userIds) {
    for (const id of userIds) {
      if (id === actor.id) continue;
      try {
        await adapter.inbox?.({ id, orgId: actor.orgId }, {
          type: 'chat.added',
          actorId: actor.id,
          title: {
            ar: `${actor.name} أضافك إلى «${conversation.title}»`,
            en: `${actor.name} added you to “${conversation.title}”`,
          },
          body: '',
          link: `${adapter.chatPath ?? '/chat'}?c=${conversation.id}`,
        });
      } catch (error) {
        log.warn('[chat] inbox notification failed —', error.message);
      }
    }
  }

  return { afterMessage, addedToRoom };
}

export function previewOf(message, nameOf) {
  if (message.kind === 'task' && message.task) return `☑ ${message.task.title}`;
  const text = plainText(message.body, nameOf).replace(/\s+/g, ' ').trim();
  if (text) return text.length > 140 ? `${text.slice(0, 139)}…` : text;
  const files = message.files ?? [];
  if (message.meta?.voice) return `🎤 رسالة صوتية${message.meta.voice.seconds ? ` (${Math.floor(message.meta.voice.seconds / 60)}:${String(message.meta.voice.seconds % 60).padStart(2, '0')})` : ''}`;
  if (files.length === 0) return '';
  const images = files.filter((file) => file.mime.startsWith('image/')).length;
  if (images === files.length) return images === 1 ? '📷' : `📷 × ${images}`;
  return files.length === 1 ? `📎 ${files[0].name}` : `📎 × ${files.length}`;
}
