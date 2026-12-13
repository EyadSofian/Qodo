/**
 * Qodo Chat — the application.
 *
 * One component renders the whole chat, embedded in the Qodo workspace or on
 * its own. It owns the layout (rail · list · conversation · details), the live
 * connection, alerts, theme and deep links (`?c=<conversation>&m=<message>`,
 * the shape every notification link uses).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AtSign, CalendarDays, CalendarX2, Fingerprint, ListTodo, MessageSquarePlus, MessagesSquare, Settings as SettingsIcon, ShieldCheck, Users, WifiOff } from 'lucide-react';
import './chat.css';
import { chatApi, onChatUnauthorized } from './api';
import { makeT, useChatLang, type ChatLang } from './i18n';
import { onChatConnectionStatus, subscribeChat } from './realtime';
import { applyEvent, bootstrap, resync, resetChatStore, setActive, useChat } from './store';
import { APP_VIEWS, ChatContext, useChatContext, type ChatContextValue, type ChatView, type DialogRequest } from './context';
import type { NotifyEvent } from './types';
import { ConversationList } from './components/ConversationList';
import { ConversationView } from './components/ConversationView';
import { DialogHost } from './components/dialogs';
import { AdminView, MentionsView, SettingsView, TasksView } from './components/views';
import { AbsencesView, AttendanceView, LeaveView, WorkTasksView, appWords } from './components/AppTabs';
import { Avatar, Button, ConfirmHost, CountBadge, cx, EmptyState, OverlayRootContext, Spinner, ToastHost, useToast } from './components/ui';
import { inFront, routeChatAlert } from './alertClaims';
import { useMotionTier } from './motion';

const THEME_KEY = 'qodo.chat.theme';
const FONT_ID = 'qodo-chat-font';

export interface ChatAppProps {
  embedded?: boolean;
  /** The host's language when embedded; standalone keeps its own. */
  lang?: ChatLang;
  /** Same-origin navigation through the host router (Task Management links). */
  navigate?: (url: string) => void;
  onSignOut?: () => void;
  onSignedOut?: () => void;
  className?: string;
  /** The host router's query string; a `?c=` arriving while open opens that conversation. */
  linkSearch?: string;
  /**
   * Standalone app: offer the Holidays, Attendance, Absences and Tasks tabs
   * when the server is linked to a workspace (GET /api/chat/app says so).
   */
  appTabs?: boolean;
}

function loadFont() {
  if (typeof document === 'undefined' || document.getElementById(FONT_ID)) return;
  const link = document.createElement('link');
  link.id = FONT_ID;
  link.rel = 'stylesheet';
  link.href = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap';
  document.head.appendChild(link);
}

function readTheme(): 'light' | 'dark' | 'system' {
  try {
    const value = localStorage.getItem(THEME_KEY);
    if (value === 'light' || value === 'dark' || value === 'system') return value;
  } catch {
    /* private mode */
  }
  return 'light';
}

/** A short, soft two-tone chime, synthesised so there is no audio asset to ship. */
let audio: AudioContext | null = null;
function chime() {
  try {
    audio ??= new AudioContext();
    const now = audio.currentTime;
    [660, 880].forEach((frequency, index) => {
      const oscillator = audio!.createOscillator();
      const gain = audio!.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, now + index * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.06, now + index * 0.09 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.09 + 0.22);
      oscillator.connect(gain).connect(audio!.destination);
      oscillator.start(now + index * 0.09);
      oscillator.stop(now + index * 0.09 + 0.25);
    });
  } catch {
    /* audio blocked until the first gesture — fine */
  }
}

function readDeepLink() {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const conversation = params.get('c');
  if (!conversation) return null;
  return { id: conversation, messageId: params.get('m') };
}

function writeDeepLink(id: string | null) {
  try {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('c', id);
    else url.searchParams.delete('c');
    url.searchParams.delete('m');
    window.history.replaceState(window.history.state, '', url.toString());
    // replaceState fires nothing; hosts that care (the standalone install
    // card) listen for this instead.
    window.dispatchEvent(new Event('qodo-chat:location'));
  } catch {
    /* sandboxed frame */
  }
}

function Rail({ view, setView }: { view: ChatView; setView: (view: ChatView) => void }) {
  const { t, lang, appTabs, embedded } = useChatContext();
  const w = appWords(lang);
  const me = useChat((state) => state.me);
  const conversations = useChat((state) => state.conversations);
  const capabilities = useChat((state) => state.capabilities);
  const unread = useMemo(
    () =>
      Object.values(conversations).reduce((sum, entry) => {
        const muted = entry.me?.notifyLevel === 'none' || (entry.me?.mutedUntil && new Date(entry.me.mutedUntil).getTime() > Date.now());
        return sum + (muted ? 0 : entry.unread);
      }, 0),
    [conversations]
  );
  const mentions = useMemo(() => Object.values(conversations).reduce((sum, entry) => sum + entry.unreadMentions, 0), [conversations]);
  // With the app tabs on, a phone's bottom bar holds the six the person uses
  // every day; mentions and admin stay on the wider rail and in Settings.
  const items: { view: ChatView; label: string; icon: JSX.Element; badge?: number; wideOnly?: boolean }[] = appTabs
    ? [
        { view: 'chats', label: t('chats'), icon: <MessagesSquare size={19} />, badge: unread + mentions },
        { view: 'leave', label: w.leave, icon: <CalendarDays size={19} /> },
        { view: 'attendance', label: w.attendance, icon: <Fingerprint size={19} /> },
        { view: 'absences', label: w.absences, icon: <CalendarX2 size={19} /> },
        { view: 'work', label: w.tasks, icon: <ListTodo size={19} /> },
        { view: 'mentions', label: t('mentions'), icon: <AtSign size={19} />, badge: mentions, wideOnly: true },
        ...(capabilities?.isAdmin ? [{ view: 'admin' as ChatView, label: t('admin'), icon: <ShieldCheck size={19} />, wideOnly: true }] : []),
        { view: 'settings', label: t('settings'), icon: <SettingsIcon size={19} /> },
      ]
    : [
        { view: 'chats', label: t('chats'), icon: <MessagesSquare size={19} />, badge: unread },
        { view: 'mentions', label: t('mentions'), icon: <AtSign size={19} />, badge: mentions },
        { view: 'tasks', label: t('tasks'), icon: <ListTodo size={19} /> },
        ...(capabilities?.isAdmin ? [{ view: 'admin' as ChatView, label: t('admin'), icon: <ShieldCheck size={19} /> }] : []),
        { view: 'settings', label: t('settings'), icon: <SettingsIcon size={19} /> },
      ];
  // Standalone, a phone gets a floating glass dock with a "liquid" pill that
  // slides to the active tab; inside the workspace the plain bar stays.
  const floating = !embedded;
  const phoneItems = items.filter((item) => !item.wideOnly);
  const activeIndex = phoneItems.findIndex((item) => item.view === view);
  return (
    <nav
      aria-label={t('appName')}
      className={cx(
        'flex shrink-0 md:w-[76px] md:flex-col md:items-center md:gap-1.5 md:border-e md:border-qc-line md:bg-qc-panel md:py-4',
        floating
          ? 'qc-dock max-md:fixed max-md:inset-x-3 max-md:bottom-[calc(env(safe-area-inset-bottom)+10px)] max-md:z-40 max-md:h-[66px] max-md:items-stretch max-md:rounded-[26px] max-md:px-1.5'
          : 'bg-qc-panel max-md:order-last max-md:h-16 max-md:w-full max-md:items-stretch max-md:justify-around max-md:border-t max-md:border-qc-line max-md:pb-[env(safe-area-inset-bottom)]'
      )}
    >
      {floating && activeIndex >= 0 && (
        <span
          aria-hidden="true"
          className="qc-dock-pill md:hidden"
          style={{ width: `calc((100% - 12px) / ${phoneItems.length})`, ['--qc-pill-i' as string]: activeIndex }}
        >
          <span key={activeIndex} />
        </span>
      )}
      {floating ? (
        <img src="/mosaed-icon.svg" alt="" className="mb-4 hidden h-10 w-10 rounded-[22%] md:block" />
      ) : (
        <div className="mb-4 hidden h-10 w-10 place-items-center rounded-[30%] bg-qc-primary text-[15px] font-bold text-qc-on-primary md:grid" aria-hidden="true">
          Q
        </div>
      )}
      {items.map((item) => {
        const active = view === item.view;
        return (
          <button
            key={item.view}
            type="button"
            onClick={() => setView(item.view)}
            aria-current={active ? 'page' : undefined}
            title={item.label}
            className={cx(
              'group/rail relative z-[1] flex min-w-0 flex-col items-center justify-center gap-1 transition-colors max-md:flex-1 md:w-[64px] md:py-1',
              item.wideOnly && 'max-md:hidden',
              active ? 'text-qc-primary' : 'text-qc-muted hover:text-qc-text'
            )}
          >
            <span
              className={cx(
                'grid h-8 w-12 place-items-center rounded-full transition-[background-color,transform] duration-300',
                active ? 'md:bg-qc-primary-soft' : 'md:group-hover/rail:bg-qc-hover',
                !floating && (active ? 'max-md:bg-qc-primary-soft' : 'max-md:group-hover/rail:bg-qc-hover'),
                floating && active && 'max-md:-translate-y-px max-md:scale-110'
              )}
            >
              {item.icon}
            </span>
            <span className={cx('max-w-full truncate px-0.5 text-[10.5px] leading-none', active ? 'font-bold' : 'font-medium')}>{item.label}</span>
            {item.badge ? (
              <span className="absolute end-[calc(50%-26px)] top-0 max-md:top-1 md:end-1 md:top-0">
                <CountBadge value={item.badge} />
              </span>
            ) : null}
          </button>
        );
      })}
      {me && (
        <div className="mt-auto hidden md:block" title={me.name}>
          <Avatar person={me} size={32} online />
        </div>
      )}
    </nav>
  );
}

/** Lets the alert handler raise toasts from inside the toast host. */
function NotifyBridge({ bind }: { bind: (toast: ReturnType<typeof useToast>) => void }) {
  const toast = useToast();
  bind(toast);
  return null;
}

function Inner({ embedded, navigate, onSignOut, lang, setLang, linkSearch, appTabs: wantsAppTabs = false }: { embedded: boolean; navigate: (url: string) => void; onSignOut?: () => void; lang: ChatLang; setLang?: (lang: ChatLang) => void; linkSearch?: string; appTabs?: boolean }) {
  const t = useMemo(() => makeT(lang), [lang]);
  const motion = useMotionTier();
  const toastRef = useRef<ReturnType<typeof useToast>>(() => {});
  const status = useChat((state) => state.status);
  const error = useChat((state) => state.error);
  const activeId = useChat((state) => state.activeId);
  const conversations = useChat((state) => state.conversations);
  const settings = useChat((state) => state.settings);
  const [view, setView] = useState<ChatView>('chats');
  const [openId, setOpenId] = useState<string | null>(null);
  const [target, setTarget] = useState<{ seq?: number; messageId?: string | null } | null>(null);
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const [theme, setThemeState] = useState(readTheme);
  const [connection, setConnection] = useState<'idle' | 'connecting' | 'open' | 'down'>('idle');
  const notifyRef = useRef<(event: NotifyEvent) => void>(() => {});
  const [appTabs, setAppTabs] = useState(false);
  useEffect(() => {
    if (!wantsAppTabs) return;
    chatApi
      .get<{ enabled: boolean }>('/app')
      .then((result) => setAppTabs(Boolean(result.enabled)))
      .catch(() => setAppTabs(false));
  }, [wantsAppTabs]);

  /* ── lifecycle ─────────────────────────────────────────────────── */

  useEffect(() => {
    loadFont();
    resetChatStore();
    void bootstrap().then(() => {
      const link = readDeepLink();
      if (link) {
        setOpenId(link.id);
        setTarget(link.messageId ? { messageId: link.messageId } : null);
      }
    });
    const offStatus = onChatConnectionStatus(setConnection);
    const offUnauthorized = onChatUnauthorized(() => void bootstrap());
    let first = true;
    const off = subscribeChat((name, data) => {
      if (name === 'ready') {
        if (first) first = false;
        else void resync();
        return;
      }
      if (name === 'notify') notifyRef.current(data as NotifyEvent);
      applyEvent(name, data);
    });
    return () => {
      off();
      offStatus();
      offUnauthorized();
      setActive(null);
    };
  }, []);

  const openConversation = useCallback((id: string, nextTarget?: { seq?: number; messageId?: string | null }) => {
    setView('chats');
    setOpenId(id);
    setTarget(nextTarget ?? null);
    writeDeepLink(id);
  }, []);

  // A notification link followed while the chat is already open.
  const seenLink = useRef(linkSearch);
  useEffect(() => {
    if (linkSearch === seenLink.current) return;
    seenLink.current = linkSearch;
    const params = new URLSearchParams(linkSearch ?? '');
    const id = params.get('c');
    if (id && status === 'ready') openConversation(id, params.get('m') ? { messageId: params.get('m') } : undefined);
  }, [linkSearch, status, openConversation]);

  const closeConversation = useCallback(() => {
    setOpenId(null);
    setTarget(null);
    writeDeepLink(null);
  }, []);

  // A conversation we lost access to (removed, left) closes itself.
  useEffect(() => {
    if (openId && status === 'ready' && !conversations[openId]) {
      const timer = setTimeout(() => {
        if (!conversations[openId]) closeConversation();
      }, 1200);
      return () => clearTimeout(timer);
    }
  }, [openId, conversations, status, closeConversation]);

  /* ── alerts ────────────────────────────────────────────────────── */

  notifyRef.current = (event: NotifyEvent) => {
    if (inFront() && activeId === event.conversationId) return;
    routeChatAlert(
      event.messageId,
      () => {
        if (event.sound && settings?.sound !== false) chime();
        toastRef.current({
          title: event.title,
          body: event.body,
          tone: 'neutral',
          action: { label: t('open'), run: () => openConversation(event.conversationId, { messageId: event.messageId }) },
        });
      },
      () => {
        if (!event.desktop || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
        const notification = new Notification(event.title, { body: event.body, tag: `qodo-chat-${event.messageId}` });
        notification.onclick = () => {
          window.focus();
          openConversation(event.conversationId, { messageId: event.messageId });
          notification.close();
        };
      }
    );
  };

  // Standalone: the tab title carries the unread count.
  useEffect(() => {
    if (embedded) return;
    const total = Object.values(conversations).reduce((sum, entry) => sum + entry.unread, 0);
    document.title = total > 0 ? `(${total > 99 ? '99+' : total}) ${t('appName')}` : t('appName');
  }, [conversations, embedded, t]);

  /* ── theme ─────────────────────────────────────────────────────── */

  const [systemDark, setSystemDark] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!query) return;
    const onChange = () => setSystemDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  const setTheme = (next: 'light' | 'dark' | 'system') => {
    setThemeState(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* private mode */
    }
  };
  const resolvedTheme = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  const context: ChatContextValue = {
    t,
    lang,
    setLang,
    theme,
    setTheme,
    embedded,
    view,
    setView: (next) => {
      setView(next);
      if (next !== 'chats') {
        setOpenId(null);
        writeDeepLink(null);
      }
    },
    openConversation,
    closeConversation,
    openDialog: setDialog,
    signOut: onSignOut,
    navigate,
    appTabs,
  };

  const [root, setRoot] = useState<HTMLDivElement | null>(null);

  /* ── render ────────────────────────────────────────────────────── */

  let body: JSX.Element;
  if (status === 'loading') {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Spinner size={22} />
      </div>
    );
  } else if (status === 'unavailable' || status === 'error') {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState
          icon={<WifiOff size={18} />}
          title={status === 'unavailable' ? t('unavailable') : t('loadFailed')}
          body={status === 'unavailable' ? t('unavailableBody') : error ?? undefined}
          action={<Button onClick={() => void bootstrap()}>{t('retry')}</Button>}
        />
      </div>
    );
  } else if (status === 'signedOut') {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Spinner size={22} />
      </div>
    );
  } else {
    const sidebar =
      view === 'chats' ? <ConversationList activeId={openId} /> : view === 'mentions' ? <MentionsView /> : view === 'tasks' ? <TasksView /> : view === 'admin' ? <AdminView /> : <SettingsView />;
    const appScreen =
      view === 'leave' ? <LeaveView /> : view === 'attendance' ? <AttendanceView /> : view === 'absences' ? <AbsencesView /> : view === 'work' ? <WorkTasksView onChatTasks={() => context.setView('tasks')} /> : null;
    body = appScreen && APP_VIEWS.includes(view) ? (
      <>
        <Rail view={view} setView={context.setView} />
        <div key={view} className="qc-screen flex min-h-0 min-w-0 flex-1">{appScreen}</div>
      </>
    ) : (
      <>
        {/* On a phone an open conversation takes the whole screen, nav included. */}
        <div className={cx('contents', openId && 'max-md:hidden')}>
          <Rail view={view} setView={context.setView} />
        </div>
        <div
          key={view}
          className={cx(
            'qc-screen flex min-h-0 min-w-0 flex-col border-qc-line bg-qc-panel md:w-[340px] md:shrink-0 md:border-e lg:w-[372px]',
            openId ? 'max-md:hidden' : 'max-md:flex-1'
          )}
        >
          {sidebar}
        </div>
        <main key={openId ?? 'none'} className={cx('min-h-0 min-w-0 flex-1', openId ? 'qc-push flex' : 'hidden md:flex')}>
          {openId ? (
            <ConversationView key={openId} id={openId} target={target} onBack={closeConversation} />
          ) : (
            <div className="qc-canvas flex flex-1 items-center justify-center">
              <div className="qc-float flex max-w-sm flex-col items-center rounded-3xl bg-qc-panel px-10 py-9 text-center">
                <span className="mb-4 grid h-14 w-14 place-items-center rounded-full bg-qc-primary-soft text-qc-primary">
                  <MessagesSquare size={24} />
                </span>
                <p className="text-[16px] font-semibold text-qc-text">{t('selectConversation')}</p>
                <p className="mt-1.5 text-[13px] leading-relaxed text-qc-muted">{t('selectConversationBody')}</p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button pill variant="primary" icon={<MessageSquarePlus size={15} />} onClick={() => setDialog({ type: 'newChat' })}>
                    {t('newChat')}
                  </Button>
                  <Button pill icon={<Users size={15} />} onClick={() => setDialog({ type: 'newGroup' })}>
                    {t('newGroup')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </main>
      </>
    );
  }

  return (
    <ChatContext.Provider value={context}>
      <div ref={setRoot} className={cx('qc-root relative flex h-full min-h-0 w-full overflow-hidden max-md:flex-col', !embedded && !openId && status === 'ready' && 'qc-docked')} data-theme={resolvedTheme} data-motion={motion} dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
        <OverlayRootContext.Provider value={root}>
          <ToastHost>
          <NotifyBridge bind={(toast) => (toastRef.current = toast)} />
          <ConfirmHost title={t('confirm')} cancelLabel={t('cancel')} confirmLabel={t('confirm')}>
            {connection === 'down' && status === 'ready' && (
              <div className="qc-float-lg absolute left-1/2 top-3 z-[60] flex -translate-x-1/2 items-center justify-center gap-2 rounded-full bg-qc-text px-4 py-1.5 text-[12px] font-medium text-qc-panel">
                <WifiOff size={13} />
                {t('connectionLost')}
              </div>
            )}
            {body}
            <DialogHost request={dialog} onClose={() => setDialog(null)} />
          </ConfirmHost>
          </ToastHost>
        </OverlayRootContext.Provider>
      </div>
    </ChatContext.Provider>
  );
}

export function ChatApp({ embedded = false, lang: hostLang, navigate, onSignOut, className, linkSearch, appTabs = false }: ChatAppProps) {
  const [ownLang, setOwnLang] = useChatLang();
  const lang = hostLang ?? ownLang;
  const go = useCallback(
    (url: string) => {
      if (navigate) navigate(url);
      // Another site (a task in Qodo, from the «مساعد» app): beside the app, not instead of it.
      else if (/^https?:\/\//i.test(url) && new URL(url).origin !== window.location.origin) window.open(url, '_blank', 'noopener');
      else window.location.assign(url);
    },
    [navigate]
  );
  return (
    <div className={cx('flex min-h-0 w-full', className)}>
      <Inner embedded={embedded} navigate={go} onSignOut={onSignOut} lang={lang} setLang={hostLang ? undefined : setOwnLang} linkSearch={linkSearch} appTabs={appTabs && !embedded} />
    </div>
  );
}
