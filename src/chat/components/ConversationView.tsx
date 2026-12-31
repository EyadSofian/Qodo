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
import { ArrowDown, ArrowRight, AtSign, Bot, ChevronRight, Hash, History, Info, ListChecks, ListTodo, Megaphone, MessageSquareText, MoreVertical, Pin, Search, Send, Sparkles, SquarePen, Users, X } from 'lucide-react';
import { ASSISTANT_ID } from '@shared/chat/protocol';
import { ChatApiError, chatApi } from '../api';
import { conversationName, dayLabel, personName } from '../format';
import { errorText, makeT } from '../i18n';
import { clearFocus, loadAround, loadDetail, loadLatest, loadOlder, markRead, sendMessage, setActive, useChat } from '../store';
import { useChatContext } from '../context';
import type { Message } from '../types';
import { Composer } from './Composer';
import { DetailsPanel } from './DetailsPanel';
import { AssistantHistory } from './AssistantHistory';
import { MessageItem, SystemLine } from './MessageItem';
import { usePlainPreview } from './MessageBody';
import { Avatar, Button, CountBadge, cx, EmptyState, IconButton, Menu, Spinner, useToast } from './ui';

const GROUP_GAP_MS = 5 * 60_000;

export function ConversationHeaderAvatar({ id, size = 36 }: { id: string; size?: number }) {
  const conversation = useChat((state) => state.conversations[id]);
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  if (!conversation) return null;
  if (conversation.kind === 'assistant') return <Avatar name="Qodo" color="#00168F" size={size} icon={<Bot size={size * 0.5} />} />;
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

/** The first thing in the assistant thread: a greeting with the things it can do, as choices. */
function AssistantIntro() {
  const { t, openDialog, setView } = useChatContext();
  const me = useChat((state) => state.me);
  const capabilities = useChat((state) => state.capabilities);
  const firstName = (me?.name ?? '').split(' ')[0];
  const actions = [
    ...(capabilities?.canCreateTasks
      ? [{ key: 'assign', icon: <ListTodo size={16} />, label: t('quickAssign'), run: () => openDialog({ type: 'task', prefill: { asAssistant: Boolean(capabilities?.canSpeakAsAssistant) } }) }]
      : []),
    ...(capabilities?.canSpeakAsAssistant ? [{ key: 'dispatch', icon: <Send size={16} />, label: t('sendAnnouncement'), run: () => openDialog({ type: 'dispatch' }) }] : []),
    { key: 'tasks', icon: <ListChecks size={16} />, label: t('quickMyTasks'), run: () => setView('tasks') },
    { key: 'mentions', icon: <AtSign size={16} />, label: t('quickMentions'), run: () => setView('mentions') },
    { key: 'channels', icon: <Hash size={16} />, label: t('browseChannels'), run: () => openDialog({ type: 'browseChannels' }) },
  ];
  return (
    <div className="flex items-end gap-2 px-3 pt-5 sm:px-6">
      <Avatar name="Qodo" color="#00168F" size={32} icon={<Bot size={16} />} />
      <div className="flex min-w-0 max-w-[min(400px,88%)] flex-col items-start">
        <p className="mb-1 px-1 text-[11.5px] font-medium text-qc-muted">{t('assistant')}</p>
        <div className="qc-float w-full rounded-[18px] rounded-es-md bg-qc-panel px-3.5 pb-3 pt-2.5">
          <p className="text-[14px] font-semibold text-qc-text">{t('assistantHello', { name: firstName })}</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-qc-muted">
            {capabilities?.canSpeakAsAssistant ? t('assistantHelloBody') : t('assistantHelloBodyMember')}
          </p>
          <div className="mt-3 space-y-1.5">
            {actions.map((action) => (
              <button
                key={action.key}
                type="button"
                onClick={action.run}
                className="group/choice flex w-full items-center gap-3 rounded-xl bg-qc-sunken px-3 py-2.5 text-start text-[13px] font-medium text-qc-text transition-colors hover:bg-qc-primary-soft"
              >
                <span className="text-qc-muted group-hover/choice:text-qc-primary">{action.icon}</span>
                <span className="min-w-0 flex-1 truncate">{action.label}</span>
                <ChevronRight size={15} className="shrink-0 text-qc-faint rtl:rotate-180" />
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ConversationView({ id, onBack, target }: { id: string; onBack: () => void; target: { seq?: number; messageId?: string | null } | null }) {
  const { t, lang, openDialog, openConversation } = useChatContext();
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
  const [panel, setPanel] = useState<null | 'details' | 'pins' | 'search' | 'history'>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [startingNew, setStartingNew] = useState(false);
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
      .map(([userId]) => (userId === ASSISTANT_ID ? t('assistant') : people[userId]?.name ?? ''))
      .filter(Boolean);
  }, [typing, people, meId, t]);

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

  // Qodo Assistant: a fresh thread on demand, and a few things worth asking —
  // shown while the assistant has the last word (or nothing was said yet).
  const lastMessage = items[items.length - 1];
  // The assistant waits for «موافق» on its latest message only: answered or overtaken, the buttons go.
  const pendingActionId = conversation?.kind === 'assistant' && lastMessage && lastMessage.senderId === assistantId && lastMessage.meta.pendingAction ? lastMessage.id : null;
  const showSuggestions = !lastMessage || lastMessage.senderId === assistantId;
  // The assistant answers in Arabic whatever the app language, so its suggestions are Arabic too.
  const ar = makeT('ar');
  const suggestions = me?.isAdmin
    ? [ar('suggestCompany'), ar('suggestSales'), ar('suggestLate'), ar('suggestBlocked')]
    : [ar('suggestMyTasks'), ar('suggestMyPlan'), ar('suggestBlocked')];
  const startNewConversation = async () => {
    setStartingNew(true);
    try {
      // A conversation of its own: the current one is kept in the history list.
      const { conversationId } = await chatApi.post<{ conversationId: string }>('/assistant/new');
      stickToBottom.current = true;
      if (conversationId && conversationId !== id) openConversation(conversationId);
    } catch {
      toast({ title: t('newConversationFailed'), tone: 'error' });
    } finally {
      setStartingNew(false);
    }
  };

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

  // First pass: what goes where (day chips, the unread divider, runs of one sender).
  type Row =
    | { type: 'day'; message: Message }
    | { type: 'divider' }
    | { type: 'system'; message: Message }
    | { type: 'message'; message: Message; grouped: boolean };
  const plan: Row[] = [];
  let previous: Message | null = null;
  let lastDay = '';
  let dividerShown = false;
  for (const message of items) {
    const day = new Date(message.createdAt).toDateString();
    if (day !== lastDay) {
      lastDay = day;
      plan.push({ type: 'day', message });
      previous = null;
    }
    if (!dividerShown && unreadFrom !== null && !message.pending && message.seq > unreadFrom && message.senderId !== meId && message.kind !== 'system') {
      dividerShown = true;
      plan.push({ type: 'divider' });
      previous = null;
    }
    if (message.kind === 'system' || message.meta.template === 'new_conversation') {
      plan.push({ type: 'system', message });
      previous = null;
      continue;
    }
    const grouped = Boolean(
      previous &&
        previous.senderId === message.senderId &&
        new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime() < GROUP_GAP_MS &&
        !message.replyTo
    );
    plan.push({ type: 'message', message, grouped });
    previous = message;
  }

  const rows: JSX.Element[] = plan.map((row, index) => {
    if (row.type === 'day') {
      return (
        <div key={`day-${row.message.id}`} className="pointer-events-none sticky top-2 z-[5] flex justify-center py-2">
          <span className="qc-float rounded-full bg-qc-panel/95 px-3 py-1 text-[11.5px] font-medium text-qc-muted backdrop-blur">
            {dayLabel(row.message.createdAt, lang, t)}
          </span>
        </div>
      );
    }
    if (row.type === 'divider') {
      return (
        <div key="unread-divider" data-unread-divider className="flex items-center gap-3 px-6 pb-1 pt-4">
          <span className="h-px flex-1 bg-qc-primary/25" />
          <span className="rounded-full bg-qc-primary-soft px-3 py-0.5 text-[11.5px] font-semibold text-qc-primary">{t('newMessages')}</span>
          <span className="h-px flex-1 bg-qc-primary/25" />
        </div>
      );
    }
    if (row.type === 'system') return <SystemLine key={row.message.id} message={row.message} />;
    const next = plan[index + 1];
    const tail = !(next && next.type === 'message' && next.grouped);
    const message = row.message;
    return (
      <MessageItem
        key={message.clientId && message.pending ? message.clientId : message.id}
        message={message}
        conversation={conversation}
        members={detail?.members}
        grouped={row.grouped}
        tail={tail}
        flash={window?.focusId === message.id}
        onReply={setReplyTo}
        onEdit={setEditing}
        onJump={onJump}
        actionable={message.id === pendingActionId}
      />
    );
  });

  const atBeginning = Boolean(window && !window.hasOlder);
  const showIntro = conversation.kind === 'assistant' && atBeginning;
  const showEmpty = !showIntro && atBeginning && !failed && items.length === 0;

  const headerActions = [
    ...(capabilities?.canCreateTasks && conversation.kind !== 'assistant'
      ? [
          {
            key: 'task',
            label: t('assignTask'),
            icon: <ListTodo size={17} />,
            run: () =>
              openDialog({
                type: 'task',
                conversationId: id,
                assigneeIds: conversation.kind === 'direct' && conversation.peerId ? [conversation.peerId] : [],
              }),
          },
        ]
      : []),
    ...(conversation.kind !== 'assistant'
      ? [{ key: 'ai', label: t('ai'), icon: <Sparkles size={17} />, run: () => openDialog({ type: 'ai', conversationId: id, mode: 'summary' }) }]
      : []),
    { key: 'pins', label: t('pinnedMessages'), icon: <Pin size={17} />, run: () => setPanel(panel === 'pins' ? null : 'pins'), active: panel === 'pins' },
    { key: 'details', label: t('details'), icon: isRoom ? <Users size={17} /> : <Info size={17} />, run: () => setPanel(panel === 'details' ? null : 'details'), active: panel === 'details' },
  ];

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <section className="qc-canvas flex min-h-0 min-w-0 flex-1 flex-col" aria-label={name}>
        <header className="relative z-10 flex h-16 shrink-0 items-center gap-2 border-b border-qc-line/80 bg-qc-panel px-2 sm:px-4">
          <IconButton label={t('back')} onClick={onBack} className="md:hidden">
            <ArrowRight size={18} className="ltr:rotate-180" />
          </IconButton>
          <button type="button" onClick={() => setPanel(panel === 'details' ? null : 'details')} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1.5 py-1 text-start transition-colors hover:bg-qc-hover">
            <ConversationHeaderAvatar id={id} size={40} />
            <span className="min-w-0">
              <span className="block truncate text-[15px] font-semibold text-qc-text">{name}</span>
              <span className={cx('flex items-center gap-1.5 truncate text-[12px]', typingNames.length ? 'text-qc-primary' : 'text-qc-muted')}>
                {peer?.online && !typingNames.length && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-qc-ok" />}
                <span className="truncate">{subtitle}</span>
              </span>
            </span>
          </button>
          <div className="flex items-center gap-0.5">
            {conversation.kind === 'assistant' && (
              <button
                type="button"
                onClick={startNewConversation}
                disabled={startingNew}
                className="me-1 inline-flex h-9 items-center gap-1.5 rounded-full bg-qc-primary-soft px-3 text-[13px] font-semibold text-qc-primary transition-colors hover:bg-qc-primary hover:text-white disabled:opacity-60"
                aria-label={t('newConversation')}
              >
                <SquarePen size={15} />
                <span className="max-sm:hidden">{t('newConversation')}</span>
              </button>
            )}
            {conversation.kind === 'assistant' && (
              <IconButton label={t('conversationHistory')} active={panel === 'history'} onClick={() => setPanel(panel === 'history' ? null : 'history')}>
                <History size={17} />
              </IconButton>
            )}
            <IconButton label={t('searchMessages')} active={panel === 'search'} onClick={() => setPanel(panel === 'search' ? null : 'search')}>
              <Search size={17} />
            </IconButton>
            {headerActions.map((action) => (
              <IconButton key={action.key} label={action.label} active={action.active} onClick={action.run} className="max-sm:hidden">
                {action.icon}
              </IconButton>
            ))}
            <div className="sm:hidden">
              <Menu
                trigger={({ ref, ...props }) => (
                  <IconButton label={t('more')} ref={ref as (node: HTMLButtonElement | null) => void} {...props}>
                    <MoreVertical size={18} />
                  </IconButton>
                )}
                items={headerActions.map((action) => ({ label: action.label, icon: action.icon, onSelect: action.run }))}
              />
            </div>
          </div>
        </header>

        <div className="relative min-h-0 flex-1">
          {pins.length > 0 && panel !== 'pins' && (
            <button
              type="button"
              onClick={() => onJump(pins[0].seq, pins[0].id)}
              className="qc-float absolute inset-x-3 top-2 z-[6] flex h-10 items-center gap-2.5 rounded-xl bg-qc-panel/95 px-3.5 text-start backdrop-blur transition-colors hover:bg-qc-panel sm:inset-x-6"
            >
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-qc-primary-soft text-qc-primary">
                <Pin size={12} />
              </span>
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-qc-text">
                <span className="font-semibold">{personName(pins[0].senderId, people, meId, t, assistantId)}: </span>
                {preview(pins[0].body) || t('file')}
              </span>
              {pins.length > 1 && <span className="shrink-0 text-[11.5px] text-qc-faint">+{pins.length - 1}</span>}
            </button>
          )}
          <div ref={scroller} onScroll={onScroll} className={cx('qc-scroll absolute inset-0 overflow-y-auto pb-4', pins.length > 0 && panel !== 'pins' && 'pt-12')} role="log" aria-live="polite">
            {window?.hasOlder && (
              <div className="flex justify-center py-3">
                {window.loading ? <Spinner /> : (
                  <Button size="sm" pill className="qc-float bg-qc-panel" onClick={() => {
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
              <EmptyState icon={<X size={20} />} title={t('loadFailed')} body={errorText(t, failed)} action={<Button pill onClick={() => void loadLatest(id).then(() => setFailed(null)).catch(() => {})}>{t('retry')}</Button>} />
            )}
            {!failed && !window && (
              <div className="flex justify-center py-16">
                <Spinner size={20} />
              </div>
            )}
            {showIntro && <AssistantIntro />}
            {showEmpty && (
              <div className="flex h-full items-center justify-center">
                <EmptyState icon={<MessageSquareText size={20} />} title={t('emptyConversation')} body={t('emptyConversationBody')} />
              </div>
            )}
            {rows.map((row, index) => (
              <Fragment key={row.key ?? index}>{row}</Fragment>
            ))}
            {typingNames.length > 0 && (
              <div className="flex items-end gap-2 px-3 pt-3 sm:px-6">
                <span className="w-8 shrink-0" />
                <span className="qc-float inline-flex h-8 items-center gap-2 rounded-[18px] rounded-es-md bg-qc-panel px-3 text-[12px] text-qc-muted">
                  <span className="qc-typing" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  {typingNames.length === 1 ? typingNames[0] : t('severalTyping')}
                </span>
              </div>
            )}
          </div>
          {(!atBottom || !window?.atLatest) && (
            <button
              type="button"
              onClick={() => void jumpToLatest()}
              className="qc-float-lg absolute bottom-4 end-5 grid h-10 w-10 place-items-center rounded-full bg-qc-panel text-qc-text transition-colors hover:bg-qc-hover"
              aria-label={t('jumpToLatest')}
              title={t('jumpToLatest')}
            >
              <ArrowDown size={17} />
              {unseenBelow > 0 && (
                <span className="absolute -top-1.5 end-0">
                  <CountBadge value={unseenBelow} />
                </span>
              )}
            </button>
          )}
        </div>

        {conversation.kind === 'assistant' && !disabledReason && showSuggestions && (
          <div className="no-scrollbar flex gap-2 overflow-x-auto bg-qc-bg px-3 pb-1 pt-2 sm:px-6" role="list" aria-label={t('assistant')}>
            {suggestions.map((text) => (
              <button
                key={text}
                type="button"
                role="listitem"
                onClick={() => {
                  stickToBottom.current = true;
                  sendMessage(id, { body: text }).catch(() => {});
                }}
                className="shrink-0 rounded-full border border-qc-line bg-qc-panel px-3.5 py-1.5 text-[12.5px] font-medium text-qc-text transition-colors hover:border-qc-primary/40 hover:bg-qc-primary-soft hover:text-qc-primary"
              >
                {text}
              </button>
            ))}
          </div>
        )}
        {conversation.kind === 'assistant' && <p className="bg-qc-bg px-4 pb-0.5 pt-1.5 text-center text-[11.5px] leading-snug text-qc-muted">{t('assistantReviewNotice')}</p>}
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

      {panel === 'history' && <AssistantHistory openId={id} version={items.length} onClose={() => setPanel(null)} onNew={() => void startNewConversation()} starting={startingNew} />}
      {panel && panel !== 'history' && (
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
