/** Qodo Chat — dates, sizes and names, formatted for the reader's language. */

import type { ChatLang, Translate } from './i18n';
import type { Conversation, Person } from './types';

const locale = (lang: ChatLang) => (lang === 'ar' ? 'ar-EG' : 'en-GB');

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function timeOf(iso: string, lang: ChatLang) {
  return new Date(iso).toLocaleTimeString(locale(lang), { hour: 'numeric', minute: '2-digit' });
}

/** The list's right-hand stamp: a time today, a weekday this week, a date otherwise. */
export function listStamp(iso: string | null, lang: ChatLang, t: Translate) {
  if (!iso) return '';
  const date = new Date(iso);
  const now = new Date();
  if (sameDay(date, now)) return timeOf(iso, lang);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return t('yesterday');
  if (now.getTime() - date.getTime() < 6 * 86_400_000) return date.toLocaleDateString(locale(lang), { weekday: 'long' });
  return date.toLocaleDateString(locale(lang), { day: 'numeric', month: 'short', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

export function dayLabel(iso: string, lang: ChatLang, t: Translate) {
  const date = new Date(iso);
  const now = new Date();
  if (sameDay(date, now)) return t('today');
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return t('yesterday');
  return date.toLocaleDateString(locale(lang), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export function dateOnly(value: string, lang: ChatLang) {
  return new Date(`${value}T00:00:00`).toLocaleDateString(locale(lang), { weekday: 'short', day: 'numeric', month: 'short' });
}

export function fullStamp(iso: string, lang: ChatLang) {
  return new Date(iso).toLocaleString(locale(lang), { dateStyle: 'medium', timeStyle: 'short' });
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return [...parts[0]].slice(0, 2).join('').toUpperCase();
  return ([...parts[0]][0] + [...parts[parts.length - 1]][0]).toUpperCase();
}

export function isMuted(conversation: Conversation) {
  const me = conversation.me;
  if (!me) return false;
  if (me.notifyLevel === 'none') return true;
  return Boolean(me.mutedUntil && new Date(me.mutedUntil).getTime() > Date.now());
}

/** What a conversation is called for this reader. */
export function conversationName(
  conversation: Conversation,
  people: Record<string, Person>,
  meId: string,
  t: Translate
) {
  if (conversation.kind === 'assistant') return t('assistant');
  if (conversation.kind === 'direct') {
    if (!conversation.peerId || conversation.peerId === meId) return t('savedMessages');
    return people[conversation.peerId]?.name ?? t('removedUser');
  }
  return conversation.title ?? '';
}

export function personName(id: string, people: Record<string, Person>, meId: string, t: Translate, assistantId: string) {
  if (id === assistantId) return t('assistant');
  if (id === meId) return t('you');
  return people[id]?.name ?? t('removedUser');
}

/** Turns plain URLs in text into safe links. Returns [text|url] segments. */
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;
export function linkify(text: string): { type: 'text' | 'link'; value: string }[] {
  const parts: { type: 'text' | 'link'; value: string }[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    if (match.index! > last) parts.push({ type: 'text', value: text.slice(last, match.index) });
    parts.push({ type: 'link', value: match[0] });
    last = match.index! + match[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) });
  return parts;
}
