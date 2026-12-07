/**
 * The open conversation: header, pinned strip, message stream, composer, and
 * the details panel beside it.
 *
 * Scrolling rules, which are most of what makes a chat feel right:
 *   • opening a conversation lands on the first unread message, or the bottom;
 *   • new messages keep you at the bottom only if you were already there —
 *     otherwise a "latest" button counts them instead of yanking the view;
 *   • loading older messages keeps what you were reading exactly in place;
 *   • it is marked read only while the tab is visible and the bottom is on screen.
 */

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, Bot, Hash, Info, ListTodo, Megaphone, Pin, Search, Sparkles, Users, X } from 'lucide-react';
import { ChatApiError } from '../api';
import { conversationName, dayLabel, personName } from '../format';
import { errorText } from '../i18n';
import { clearFocus, loadAround, loadDetail, loadLatest, loadOlder, markRead, setActive, useChat } from '../store';
import { useChatContext } from '../context';
import type { Message } from '../types';
import { Composer } from './Composer';
import { DetailsPanel } from './DetailsPanel';
import { MessageItem, SystemLine } from './MessageItem';
import { usePlainPreview } from './MessageBody';
import { Avatar, Button, cx, EmptyState, IconButton, Spinner, useToast } from './ui';

const GROUP_GAP_MS = 5 * 60_000;

export function ConversationHeaderAvatar({ id, size = 36 }: { id: string; size?: number }) {
  const conversation = useChat((state) => state.conversations[id]);
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  if (!conversation) return null;
  if (conversation.kind === 'assistant') return <Avatar name="Qodo" color="#1E4B7A" size={size} icon={<Bot size={size * 0.5} />} />;
  if (conversation.kind === 'direct') {
    const peer = conversation.peerId ? people[conversation.peerId] : people[meId];
    return <Avatar person={peer} size={size} online={conversation.peerId && conversation.peerId !== meId ? peer?.online : undefined} />;
  }
  return (
    <Avatar
      name={conversation.title ?? '#'}
      color={conversation.avatarColor}
      size={size}
      square
      icon={conversation.kind === 'channel' ? conversation.posting === 'admins' ? <Megaphone size={size * 0.46} /> : <Hash size={size * 0.46} /> : undefined}
    />
  );
}

export function ConversationView({ id, onBack, target }: { id: string; onBack: () => void; target: { seq?: number; messageId?: string | null } | null }) {
  const { t, lang, openDialog } = useChatContext();
  const toast = useToast();
  const preview = usePlainPreview();
  const conversation = useChat((state) => state.conversations[id]);
  const window = useChat((state) => state.windows[id]);
  const detail = useChat((state) => state.details[id]);
  const typing = useChat((state) => state.typing[id]);
  const people = useChat((state) => state.people);
  const me = useChat((state) => state.me);
  const assistantId = useChat((state) => state.assistantId);
  const capabilities = useChat((state) => state.capabilities);
  const meId = me?.id ?? '';
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [panel, setPanel] = useState<null | 'details' | 'pins' | 'search'>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  // The read position when the conversation was opened: the "new messages"
  // divider stays where it was even as reading moves the live position on.
  const [unreadFrom, setUnreadFrom] = useState<number | null>(null);

  /* ── open / switch ─────────────────────────────────────────────── */

  useEffect(() => {
    setActive(id);
    setReplyTo(null);
    setEditing(null);
    setFailed(null);
    const current = conversationAt(id);
    setUnreadFrom(current?.me && current.unread > 0 ? current.me.lastReadSeq : null);
    stickToBottom.current = true;
    const load = async () => {
      try {
        if (target?.seq || target?.messageId) await loadAround(id, target.seq, target.messageId ?? null);
        else await loadLatest(id);
      } catch (error) {
        setFailed((error as ChatApiError).code ?? 'error');
      }
    };
    void load();
    void loadDetail(id).catch(() => {});
    return () => setActive(null);
  }, [id, target?.seq, target?.messageId]);

  const items = window?.items ?? [];

  /* ── scroll management ─────────────────────────────────────────── */

  const scrollToBottom = useCallback((smooth = false) => {
    const element = scroller.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // A replaced window (opened, jumped): land on the focus, the unread divider, or the bottom.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !window) return;
    if (window.focusId) return;
    const divider = element.querySelector<HTMLElement>('[data-unread-divider]');
    if (divider && unreadFrom !== null) {
      element.scrollTop = Math.max(0, divider.offsetTop - 80);
      stickToBottom.current = false;
    } else {
      element.scrollTop = element.scrollHeight;
      stickToBottom.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [window?.version]);

  // Keep the reader's place when older messages are prepended; follow new ones only at the bottom.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (anchor.current) {
      element.scrollTop = element.scrollHeight - anchor.current.height + anchor.current.top;
      anchor.current = null;
      return;
    }
    if (stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [items]);

  // Jump-to-message: scroll it into the middle and flash it.
  useEffect(() => {
    if (!window?.focusId) return;
    const element = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${window.focusId}"]`);
    if (element) {
      element.scrollIntoView({ block: 'center' });
      stickToBottom.current = false;
    }
    const timer = setTimeout(() => clearFocus(id), 1900);
    return () => clearTimeout(timer);
  }, [window?.focusId, id]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    const bottom = distance < 48;
    stickToBottom.current = bottom && (window?.atLatest ?? true);
    setAtBottom(bottom);
    if (element.scrollTop < 120 && window?.hasOlder && !window.loading) {
      anchor.current = { height: element.scrollHeight, top: element.scrollTop };
      void loadOlder(id);
    }
  };

  /* ── read state ────────────────────────────────────────────────── */

  const lastSeq = items.filter((entry) => !entry.pending).at(-1)?.seq ?? 0;
  useEffect(() => {
    if (!conversation || !window?.atLatest || !atBottom) return;
    const tryRead = () => {
      if (document.visibilityState === 'visible' && document.hasFocus()) markRead(id, lastSeq);
    };
    tryRead();
    document.addEventListener('visibilitychange', tryRead);
    globalThis.addEventListener('focus', tryRead);
    return () => {
      document.removeEventListener('visibilitychange', tryRead);
      globalThis.removeEventListener('focus', tryRead);
    };
  }, [id, lastSeq, atBottom, window?.atLatest, conversation]);

  /* ── derived ───────────────────────────────────────────────────── */

  const typingNames = useMemo(() => {
    const now = Date.now();
    return Object.entries(typing ?? {})
      .filter(([userId, until]) => until > now && userId !== meId)
      .map(([userId]) => people[userId]?.name ?? '')
      .filter(Boolean);
  }, [typing, people, meId]);

  const unseenBelow = useMemo(() => {
    if (atBottom || !conversation) return 0;
    return conversation.unread;
  }, [atBottom, conversation]);

  if (!conversation) {
    return (
      <div className="flex flex-1 items-center justify-center bg-qc-bg">
        <Spinner />
      </div>
    );
  }

  const name = conversationName(conversation, people, meId, t);
  const peer = conversation.kind === 'direct' && conversation.peerId ? people[conversation.peerId] : null;
  const isRoom = conversation.kind === 'group' || conversation.kind === 'channel';
  const moderator = conversation.me?.role === 'owner' || conversation.me?.role === 'admin';

  let subtitle = '';
  if (typingNames.length === 1) subtitle = `${typingNames[0]} ${t('typing')}`;
  else if (typingNames.length > 1) subtitle = t('severalTyping');
  else if (conversation.kind === 'assistant') subtitle = t('assistantSubtitle');
  else if (peer) subtitle = peer.online ? t('online') : [peer.title, peer.department].filter(Boolean).join(' · ') || t('offline');
  else if (isRoom) subtitle = `${conversation.memberCount ?? detail?.members.length ?? ''} ${t('members')}`;

  const disabledReason = conversation.archivedAt
    ? t('archivedConversation')
    : conversation.kind === 'channel' && conversation.posting === 'admins' && !moderator
      ? t('readOnlyChannel')
      : conversation.kind === 'direct' && conversation.peerId && !people[conversation.peerId]
        ? t('peerUnavailable')
        : null;

  const memberIds = detail ? detail.members.map((member) => member.userId) : conversation.kind === 'direct' ? [meId, conversation.peerId ?? meId] : null;
  const pins = detail?.pins ?? [];

  const onJump = (seq: number, messageId: string) => {
    loadAround(id, seq, messageId).catch((error) => toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' }));
  };

  const jumpToLatest = async () => {
    if (!window?.atLatest) await loadLatest(id).catch(() => {});
    stickToBottom.current = true;
    requestAnimationFrame(() => scrollToBottom(true));
  };

  /* ── render rows ───────────────────────────────────────────────── */

  const rows: JSX.Element[] = [];
  let previous: Message | null = null;
  let lastDay = '';
  let dividerShown = false;
  for (const message of items) {
    const day = new Date(message.createdAt).toDateString();
    if (day !== lastDay) {
      lastDay = day;
      rows.push(
        <div key={`day-${message.id}`} className="sticky top-1 z-[5] flex justify-center py-2">
          <span className="rounded-full border border-qc-line bg-qc-panel/95 px-3 py-0.5 text-[11.5px] font-medium text-qc-muted shadow-sm">
            {dayLabel(message.createdAt, lang, t)}
          </span>
        </div>
      );
      previous = null;
    }
    if (!dividerShown && unreadFrom !== null && !message.pending && message.seq > unreadFrom && message.senderId !== meId && message.kind !== 'system') {
      dividerShown = true;
      rows.push(
        <div key="unread-divider" data-unread-divider className="flex items-center gap-3 px-5 py-2">
          <span className="h-px flex-1 bg-qc-primary/40" />
          <span className="text-[11.5px] font-semibold text-qc-primary">{t('newMessages')}</span>
          <span className="h-px flex-1 bg-qc-primary/40" />
        </div>
      );
      previous = null;
    }
    if (message.kind === 'system') {
      rows.push(<SystemLine key={message.id} message={message} />);
      previous = null;
      continue;
    }
    const grouped = Boolean(
      previous &&
        previous.senderId === message.senderId &&
        previous.kind !== 'system' &&
        new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime() < GROUP_GAP_MS &&
        !message.replyTo
    );
    rows.push(
      <MessageItem
        key={message.clientId && message.pending ? message.clientId : message.id}
        message={message}
        conversation={conversation}
        members={detail?.members}
        grouped={grouped}
        flash={window?.focusId === message.id}
        onReply={setReplyTo}
        onEdit={setEditing}
        onJump={onJump}
      />
    );
    previous = message;
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-qc-bg" aria-label={name}>
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-qc-line bg-qc-panel px-2 sm:px-4">
          <IconButton label={t('back')} onClick={onBack} className="md:hidden">
            <ArrowRight size={18} className="ltr:rotate-180" />
          </IconButton>
          <button type="button" onClick={() => setPanel(panel === 'details' ? null : 'details')} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 py-1 text-start hover:bg-qc-hover">
            <ConversationHeaderAvatar id={id} />
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-semibold text-qc-text">{name}</span>
              <span className={cx('block truncate text-[12px]', typingNames.length ? 'text-qc-primary' : 'text-qc-muted')}>{subtitle}</span>
            </span>
          </button>
          <div className="flex items-center gap-0.5">
            {capabilities?.canCreateTasks && conversation.kind !== 'assistant' && (
              <IconButton
                label={t('assignTask')}
                onClick={() =>
                  openDialog({
                    type: 'task',
                    conversationId: id,
                    assigneeIds: conversation.kind === 'direct' && conversation.peerId ? [conversation.peerId] : [],
                  })
                }
              >
                <ListTodo size={17} />
              </IconButton>
            )}
            {conversation.kind !== 'assistant' && (
              <IconButton label={t('ai')} onClick={() => openDialog({ type: 'ai', conversationId: id, mode: 'summary' })}>
                <Sparkles size={17} />
              </IconButton>
            )}
            <IconButton label={t('searchMessages')} active={panel === 'search'} onClick={() => setPanel(panel === 'search' ? null : 'search')}>
              <Search size={17} />
            </IconButton>
            <IconButton label={t('pinnedMessages')} active={panel === 'pins'} onClick={() => setPanel(panel === 'pins' ? null : 'pins')}>
              <Pin size={17} />
            </IconButton>
            <IconButton label={t('details')} active={panel === 'details'} onClick={() => setPanel(panel === 'details' ? null : 'details')} className="hidden sm:inline-grid">
              {isRoom ? <Users size={17} /> : <Info size={17} />}
            </IconButton>
          </div>
        </header>

        {pins.length > 0 && panel !== 'pins' && (
          <button
            type="button"
            onClick={() => onJump(pins[0].seq, pins[0].id)}
            className="flex h-10 shrink-0 items-center gap-2.5 border-b border-qc-line bg-qc-panel px-4 text-start hover:bg-qc-hover"
          >
            <Pin size={14} className="shrink-0 text-qc-primary" />
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-qc-text">
              <span className="font-semibold">{personName(pins[0].senderId, people, meId, t, assistantId)}: </span>
              {preview(pins[0].body) || t('file')}
            </span>
            {pins.length > 1 && <span className="shrink-0 text-[11.5px] text-qc-faint">+{pins.length - 1}</span>}
          </button>
        )}

        <div className="relative min-h-0 flex-1">
          <div ref={scroller} onScroll={onScroll} className="qc-scroll absolute inset-0 overflow-y-auto pb-3" role="log" aria-live="polite">
            {window?.hasOlder && (
              <div className="flex justify-center py-3">
                {window.loading ? <Spinner /> : (
                  <Button size="sm" variant="ghost" onClick={() => {
                    const element = scroller.current;
                    if (element) anchor.current = { height: element.scrollHeight, top: element.scrollTop };
                    void loadOlder(id);
                  }}>
                    {t('loadOlder')}
                  </Button>
                )}
              </div>
            )}
            {failed && (
              <EmptyState icon={<X size={20} />} title={t('loadFailed')} body={errorText(t, failed)} action={<Button onClick={() => void loadLatest(id).then(() => setFailed(null)).catch(() => {})}>{t('retry')}</Button>} />
            )}
            {!failed && !window && (
              <div className="flex justify-center py-16">
                <Spinner size={20} />
              </div>
            )}
            {rows.map((row, index) => (
              <Fragment key={row.key ?? index}>{row}</Fragment>
            ))}
            {typingNames.length > 0 && (
              <div className="flex items-center gap-2 px-5 pt-2 text-[12px] text-qc-muted">
                <span className="qc-typing" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                {typingNames.length === 1 ? `${typingNames[0]} ${t('typing')}` : t('severalTyping')}
              </div>
            )}
          </div>
          {(!atBottom || !window?.atLatest) && (
            <button
              type="button"
              onClick={() => void jumpToLatest()}
              className="absolute bottom-4 end-5 flex h-9 items-center gap-1.5 rounded-full border border-qc-line bg-qc-panel px-3 text-[12px] font-medium text-qc-text shadow-md hover:bg-qc-hover"
              aria-label={t('jumpToLatest')}
            >
              <ArrowDown size={15} />
              {unseenBelow > 0 ? <span className="tabular-nums text-qc-primary">{unseenBelow}</span> : <span className="hidden sm:inline">{t('jumpToLatest')}</span>}
            </button>
          )}
        </div>

        <Composer
          conversation={conversation}
          memberIds={memberIds}
          replyTo={replyTo}
          editing={editing}
          onCancelReply={() => setReplyTo(null)}
          onCancelEdit={() => setEditing(null)}
          onSent={() => {
            stickToBottom.current = true;
            setUnreadFrom(null);
          }}
          disabledReason={disabledReason}
        />
      </section>

      {panel && (
        <DetailsPanel
          id={id}
          mode={panel}
          onClose={() => setPanel(null)}
          onJump={(seq, messageId) => onJump(seq, messageId)}
        />
      )}
    </div>
  );
}

import { getChatState } from '../store';
function conversationAt(id: string) {
  return getChatState().conversations[id];
}
