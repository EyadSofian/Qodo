/**
 * Qodo Chat — who may do what.
 *
 * Pure functions over plain rows, so every rule here is unit-testable without
 * a database and the services read as "check, then write". The services call
 * these after loading the rows; the router never decides anything itself.
 */

import { CHAT_LIMITS } from '../../shared/chat/protocol.js';

export class ChatError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const fail = (code, status = 400, details) => {
  throw new ChatError(code, status, details);
};

export const isActive = (member) => Boolean(member) && !member.left_at;
export const isModerator = (member) => isActive(member) && (member.role === 'owner' || member.role === 'admin');

/**
 * Reading. Membership is the only key: an organisation administrator does not
 * read a private conversation they are not in. That is the line that makes a
 * chat trustworthy, and an "admin can see everything" exception is exactly
 * the one people find out about later.
 */
export function canRead(conversation, member) {
  return Boolean(conversation) && isActive(member);
}

/** A public channel can be previewed (name, description, size) and joined. */
export function canJoin(conversation, user) {
  return (
    conversation?.kind === 'channel' &&
    conversation.visibility === 'public' &&
    !conversation.archived_at &&
    conversation.org_id === user.orgId
  );
}

export function canPost(conversation, member) {
  if (!canRead(conversation, member)) return false;
  if (conversation.archived_at) return false;
  if (conversation.kind === 'channel' && conversation.posting === 'admins') return isModerator(member);
  return true;
}

/** Rename, describe, change posting rules, add people. */
export function canManage(conversation, member, user) {
  if (!conversation || conversation.kind === 'direct' || conversation.kind === 'assistant') return false;
  if (isModerator(member)) return true;
  // The organisation's chat administrator can step into a *public* channel —
  // which anyone could join anyway — but never into a group or private one.
  return Boolean(user?.isAdmin) && conversation.kind === 'channel' && conversation.visibility === 'public';
}

export function canAddMembers(conversation, member, user) {
  return canManage(conversation, member, user) && !conversation.archived_at;
}

/**
 * Removing someone. Moderators remove members; only the owner removes an
 * admin; nobody removes the owner (the owner leaves, and ownership moves).
 */
export function canRemoveMember(conversation, actorMember, targetMember, user) {
  if (!canManage(conversation, actorMember, user)) return false;
  if (!isActive(targetMember)) return false;
  if (targetMember.role === 'owner') return false;
  if (targetMember.role === 'admin') return actorMember?.role === 'owner' || Boolean(user?.isAdmin && !actorMember);
  return true;
}

export function canChangeRole(conversation, actorMember, targetMember) {
  if (!conversation || conversation.kind === 'direct' || conversation.kind === 'assistant') return false;
  if (!isActive(targetMember) || targetMember.role === 'owner') return false;
  return actorMember?.role === 'owner' || actorMember?.role === 'admin';
}

export function canLeave(conversation) {
  return conversation.kind === 'group' || conversation.kind === 'channel';
}

export function canEditMessage(message, user, now = Date.now()) {
  if (!message || message.deleted_at) return false;
  if (message.kind !== 'text') return false;
  if (message.sender_id !== user.id) return false;
  return now - new Date(message.created_at).getTime() <= CHAT_LIMITS.editWindowMs;
}

/**
 * Deleting for everyone: your own message always; somebody else's only as a
 * moderator of a group or channel. Never in a direct chat — the other person
 * cannot take back what you said either.
 */
export function canDeleteMessage(conversation, member, message, user) {
  if (!message || message.deleted_at) return false;
  if (message.kind === 'system') return false;
  if (message.sender_id === user.id) return true;
  if (conversation.kind === 'direct' || conversation.kind === 'assistant') return false;
  return isModerator(member);
}

export function canPin(conversation, member) {
  if (!canRead(conversation, member)) return false;
  if (conversation.kind === 'direct' || conversation.kind === 'assistant') return true;
  return isModerator(member);
}

/** `@all` rings everybody, so in rooms with more than a handful it is a moderator's tool. */
export function canMentionAll(conversation, member) {
  if (conversation.kind === 'direct' || conversation.kind === 'assistant') return false;
  return isModerator(member) || conversation.kind === 'group';
}

/** Speaking as the assistant is an administrator's act and is audited as one. */
export function canSpeakAsAssistant(user) {
  return Boolean(user?.isAdmin);
}
