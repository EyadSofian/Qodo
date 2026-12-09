/**
 * The conversation list.
 *
 * Pinned first, then by latest activity; archived chats tucked behind one row.
 * Search filters conversations by name and also offers people you have not
 * talked to yet, so "find Sara" and "message Sara" are the same gesture.
 */

import { useMemo, useState } from 'react';
import { Archive, AtSign, BellOff, ChevronLeft, Hash, ListTodo, Megaphone, MessageSquarePlus, Pin, Search, Send, Users, X } from 'lucide-react';
import { ChatApiError, chatApi } from '../api';
import { conversationName, isMuted, listStamp, personName } from '../format';
import { errorText } from '../i18n';
import { upsertConversation, useChat } from '../store';
import { useChatContext } from '../context';
import type { Conversation, Person } from '../types';
import { ConversationHeaderAvatar } from './ConversationView';
import { usePlainPreview } from './MessageBody';
import { Avatar, CountBadge, cx, EmptyState, IconButton, Menu, useToast } from './ui';

type Filter = 'all' | 'unread' | 'direct' | 'groups' | 'channels';

export function ConversationList({ activeId }: { activeId: string | null }) {
  const { t, lang, openConversation, openDialog } = useChatContext();
  const toast = useToast();
  const preview = usePlainPreview();
  const conversations = useChat((state) => state.conversations);
  const people = useChat((state) => state.people);
  const peopleList = useChat((state) => state.peopleList);
  const me = useChat((state) => state.me);
  const typing = useChat((state) => state.typing);
  const assistantId = useChat((state) => state.assistantId);
  const capabilities = useChat((state) => state.capabilities);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [showArchived, setShowArchived] = useState(false);
  const meId = me?.id ?? '';

  const { pinned, regular, archived } = useMemo(() => {
    const list = Object.values(conversations);
    const q = query.trim().toLowerCase();
    const matches = (conversation: Conversation) => {
      if (q && !conversationName(conversation, people, meId, t).toLowerCase().includes(q)) return false;
      switch (filter) {
        case 'unread':
          return conversation.unread > 0 || conversation.unreadMentions > 0;
        case 'direct':
          return conversation.kind === 'direct';
        case 'groups':
          return conversation.kind === 'group';
        case 'channels':
          return conversation.kind === 'channel';
        default:
          return true;
      }
    };
    const recency = (conversation: Conversation) => new Date(conversation.lastMessageAt ?? conversation.createdAt).getTime();
    const visible = list.filter(matches);
    return {
      pinned: visible
        .filter((entry) => entry.me?.pinnedAt && !entry.me?.archivedAt)
        .sort((a, b) => new Date(a.me!.pinnedAt!).getTime() - new Date(b.me!.pinnedAt!).getTime()),
      regular: visible.filter((entry) => !entry.me?.pinnedAt && !entry.me?.archivedAt).sort((a, b) => recency(b) - recency(a)),
      archived: visible.filter((entry) => entry.me?.archivedAt).sort((a, b) => recency(b) - recency(a)),
    };
  }, [conversations, query, filter, people, meId, t]);

  // People matching the search who have no direct chat with me yet.
  const newPeople = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const withChat = new Set(
      Object.values(conversations)
        .filter((entry) => entry.kind === 'direct')
        .map((entry) => entry.peerId)
    );
    return peopleList
      .filter((person) => person.id !== meId && !withChat.has(person.id))
      .filter((person) => `${person.name} ${person.department} ${person.title}`.toLowerCase().includes(q))
      .slice(0, 8);
  }, [query, conversations, peopleList, meId]);

  const startDirect = async (person: Person) => {
    try {
      const { conversation } = await chatApi.post<{ conversation: Conversation }>('/conversations/direct', { userId: person.id });
      upsertConversation(conversation);
      setQuery('');
      openConversation(conversation.id);
    } catch (error) {
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
    }
  };

  const filters: { value: Filter; label: string }[] = [
    { value: 'all', label: t('all') },
    { value: 'unread', label: t('unread') },
    { value: 'direct', label: t('direct') },
    { value: 'groups', label: t('groups') },
    { value: 'channels', label: t('channels') },
  ];

  const row = (conversation: Conversation) => {
    const name = conversationName(conversation, people, meId, t);
    const muted = isMuted(conversation);
    const typers = Object.entries(typing[conversation.id] ?? {}).filter(([userId, until]) => until > Date.now() && userId !== meId);
    const last = conversation.lastMessage;
    let line = '';
    if (typers.length) line = `${people[typers[0][0]]?.name ?? ''} ${t('typing')}`;
    else if (last) {
      const who =
        last.senderId === meId
          ? `${t('you')}: `
          : conversation.kind !== 'direct' && conversation.kind !== 'assistant' && last.kind !== 'system'
            ? `${personName(last.senderId, people, meId, t, assistantId)}: `
            : '';
      const text = last.deletedAt
        ? t('deletedMessage')
        : last.kind === 'system'
          ? '—'
          : last.kind === 'task'
            ? `☑ ${last.task?.title ?? t('task')}`
            : last.meta?.template
              ? t('assistant')
              : last.meta?.voice && !last.body
                ? `🎤 ${t('voiceMessage')}`
                : preview(last.body) || ((last.fileCount ?? last.files?.length ?? 0) > 0 ? `📎 ${t('file')}` : '');
      line = `${who}${text}`;
    } else if (conversation.kind === 'channel' || conversation.kind === 'group') {
      line = conversation.description || '';
    } else if (conversation.kind === 'assistant') {
      line = t('assistantSubtitle');
    }
    const unread = conversation.unread;
    const active = activeId === conversation.id;
    return (
      <li key={conversation.id} className="px-2">
        <button
          type="button"
          onClick={() => openConversation(conversation.id)}
          className={cx(
            'relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-start transition-colors',
            active ? 'bg-qc-primary-soft' : 'hover:bg-qc-hover'
          )}
          aria-current={active ? 'true' : undefined}
        >
          <ConversationHeaderAvatar id={conversation.id} size={44} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className={cx('min-w-0 flex-1 truncate text-[14px]', unread > 0 ? 'font-semibold text-qc-text' : 'font-medium text-qc-text')}>
                {conversation.kind === 'channel' && <Hash size={12} className="me-0.5 inline -translate-y-px text-qc-faint" />}
                {name}
              </span>
              <span className={cx('shrink-0 text-[11px] tabular-nums', unread > 0 && !muted ? 'font-semibold text-qc-primary' : 'text-qc-faint')}>
                {listStamp(conversation.lastMessageAt, lang, t)}
              </span>
            </span>
            <span className="mt-0.5 flex items-center gap-1.5">
              <span className={cx('min-w-0 flex-1 truncate text-[12.5px]', typers.length ? 'text-qc-primary' : unread > 0 ? 'text-qc-text' : 'text-qc-muted')}>{line}</span>
              {muted && <BellOff size={12} className="shrink-0 text-qc-faint" />}
              {conversation.me?.pinnedAt && <Pin size={12} className="shrink-0 text-qc-faint" />}
              {conversation.unreadMentions > 0 && (
                <span className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full bg-qc-mention text-qc-panel">
                  <AtSign size={11} />
                </span>
              )}
              <CountBadge value={unread} muted={muted} />
            </span>
          </span>
        </button>
      </li>
    );
  };

  const empty = pinned.length === 0 && regular.length === 0 && newPeople.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-16 shrink-0 items-center justify-between gap-2 pe-3 ps-5">
        <h1 className="text-[19px] font-semibold tracking-tight text-qc-text">{t('chats')}</h1>
        <div className="flex items-center gap-0.5">
          {capabilities?.canCreateTasks && (
            <IconButton label={t('assignTask')} onClick={() => openDialog({ type: 'task' })}>
              <ListTodo size={18} />
            </IconButton>
          )}
          <Menu
            trigger={({ ref, ...props }) => (
              <IconButton label={t('newChat')} ref={ref as (node: HTMLButtonElement | null) => void} {...props}>
                <MessageSquarePlus size={18} />
              </IconButton>
            )}
            items={[
              { label: t('newChat'), icon: <MessageSquarePlus size={14} />, onSelect: () => openDialog({ type: 'newChat' }) },
              { label: t('newGroup'), icon: <Users size={14} />, onSelect: () => openDialog({ type: 'newGroup' }) },
              { label: t('newChannel'), icon: <Megaphone size={14} />, onSelect: () => openDialog({ type: 'newChannel' }) },
              { label: t('browseChannels'), icon: <Hash size={14} />, onSelect: () => openDialog({ type: 'browseChannels' }) },
              'divider',
              { label: t('sendAnnouncement'), icon: <Send size={14} />, onSelect: () => openDialog({ type: 'dispatch' }) },
            ]}
          />
        </div>
      </div>

      <div className="space-y-2.5 px-4 pb-3">
        <div className="relative">
          <Search size={16} className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-qc-faint" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('searchChats')}
            aria-label={t('searchChats')}
            className="h-10 w-full rounded-full border border-transparent bg-qc-hover pe-9 ps-10 text-[13px] text-qc-text placeholder:text-qc-faint transition-colors focus:border-qc-primary/40 focus:bg-qc-panel focus:outline-none focus:ring-2 focus:ring-qc-primary/15"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="absolute end-3 top-1/2 -translate-y-1/2 text-qc-faint hover:text-qc-text" aria-label={t('close')}>
              <X size={14} />
            </button>
          )}
        </div>
        <div className="qc-scroll flex gap-1 overflow-x-auto pb-0.5">
          {filters.map((entry) => (
            <button
              key={entry.value}
              type="button"
              onClick={() => setFilter(entry.value)}
              className={cx(
                'h-8 shrink-0 rounded-full px-3.5 text-[12.5px] font-medium transition-colors',
                filter === entry.value ? 'bg-qc-primary text-qc-on-primary' : 'bg-qc-hover/70 text-qc-muted hover:bg-qc-hover hover:text-qc-text'
              )}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      <div className="qc-scroll min-h-0 flex-1 space-y-0.5 overflow-y-auto pb-3">
        {archived.length > 0 && !showArchived && (
          <button type="button" onClick={() => setShowArchived(true)} className="mx-2 flex w-[calc(100%-1rem)] items-center gap-3 rounded-xl px-3 py-2.5 text-start text-[13px] text-qc-muted hover:bg-qc-hover">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-qc-hover">
              <Archive size={15} />
            </span>
            <span className="flex-1">{t('archived')}</span>
            <span className="text-[12px] tabular-nums">{archived.length}</span>
          </button>
        )}
        {showArchived ? (
          <>
            <button type="button" onClick={() => setShowArchived(false)} className="mx-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-xl px-3 py-2.5 text-start text-[13px] font-medium text-qc-text hover:bg-qc-hover">
              <ChevronLeft size={16} className="rtl:rotate-180" />
              {t('archived')}
            </button>
            <ul className="space-y-0.5">{archived.map(row)}</ul>
          </>
        ) : (
          <>
            {pinned.length > 0 && (
              <>
                <p className="px-5 pb-1 pt-1 text-[11.5px] font-medium text-qc-faint">{t('pinned')}</p>
                <ul className="space-y-0.5">{pinned.map(row)}</ul>
                {regular.length > 0 && <p className="px-5 pb-1 pt-3 text-[11.5px] font-medium text-qc-faint">{t('chats')}</p>}
              </>
            )}
            <ul className="space-y-0.5">{regular.map(row)}</ul>
          </>
        )}
        {newPeople.length > 0 && !showArchived && (
          <div className="pt-2">
            <p className="px-5 pb-1 pt-1 text-[11.5px] font-medium text-qc-faint">{t('people')}</p>
            <ul className="space-y-0.5">
              {newPeople.map((person) => (
                <li key={person.id} className="px-2">
                  <button type="button" onClick={() => void startDirect(person)} className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-start hover:bg-qc-hover">
                    <Avatar person={person} size={36} online={person.online} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-qc-text">{person.name}</span>
                      <span className="block truncate text-[12px] text-qc-muted">{[person.title, person.department].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {empty && !showArchived && (
          query ? (
            <EmptyState icon={<Search size={18} />} title={t('noResults')} />
          ) : (
            <EmptyState icon={<MessageSquarePlus size={18} />} title={t('noConversations')} body={t('noConversationsBody')} />
          )
        )}
      </div>
    </div>
  );
}
