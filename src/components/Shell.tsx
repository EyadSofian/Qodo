import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import type { LucideIcon } from 'lucide-react';
import {
  Bell,
  BellRing,
  Briefcase,
  CalendarDays,
  ChevronDown,
  Home,
  KeyRound,
  MonitorSmartphone,
  Languages,
  LayoutGrid,
  ListChecks,
  LogOut,
  Maximize2,
  Mail,
  MessagesSquare,
  Search,
  Send,
  Settings2,
  Sparkles,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useWorkspace } from '../lib/workspace';
import { useOpenApp } from '../lib/useOpenApp';
import { cx } from '../lib/utils';
import {
  currentPushState,
  disablePush,
  enablePush,
  isIos,
  isStandalone,
  sendTestPush,
  type PushState,
} from '../lib/push';
import { PERMISSIONS, canOpenApp, hrWorkspaceOnly } from '@shared/permissions';
import { LogoMark } from './Brand';
import { AppSwitcher } from './AppSwitcher';
import { NotificationsMenu } from './NotificationsMenu';
import { SearchPalette } from './SearchPalette';
import { ChangePasswordModal } from './ChangePasswordModal';
import { DevicesModal } from './DevicesModal';
import { ASK_ASSISTANT, Assistant } from './Assistant';
import { TaskSummaryPopup } from './TaskSummaryPopup';
import { IncomingNotificationPopup } from './IncomingNotificationPopup';
import { ReworkGuard } from './ReworkGuard';
import { Avatar, useToast } from './ui';
import { ChatAlert } from './ChatAlert';
import { useChatUnread } from '../chat/embed';

/**
 * A framed app puts its own controls (back, name, refresh, open in a tab)
 * into the command bar instead of stacking a second bar under it — this is
 * the element they are portalled into, or null outside a framed app.
 */
const ShellSlotContext = createContext<HTMLElement | null>(null);
export const useShellSlot = () => useContext(ShellSlotContext);

/** Whether the workspace bar is out of the way, and the switch — for modules that offer it in their own bar. */
const ShellChromeContext = createContext<{ hidden: boolean; setHidden: (next: boolean) => void } | null>(null);
export const useShellChrome = () => useContext(ShellChromeContext);

const IMMERSIVE_KEY = 'engosoft.frameImmersive';
// E-Learning Production starts without the workspace bar (its own bar
// carries the navigation); the choice is remembered separately from framed
// apps'. "0" means the person asked to keep the bar.
const LP_IMMERSIVE_KEY = 'engosoft.lpImmersive';

function readImmersive(key = IMMERSIVE_KEY, fallback = false) {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : stored === '1';
  } catch {
    return fallback;
  }
}

/**
 * The chrome every screen sits in: brand, app switcher, search, bell, account.
 * It is the "one workspace" layer — whichever module you are in, the same bar
 * is above it and the same grid is one click away.
 */
export function Shell({ children }: { children: ReactNode }) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  // A page may open the assistant with the start of a request already written.
  const [assistantDraft, setAssistantDraft] = useState('');
  useEffect(() => {
    const onAsk = (event: Event) => {
      setAssistantDraft(String((event as CustomEvent<string>).detail ?? ''));
      setAssistantOpen(true);
    };
    window.addEventListener(ASK_ASSISTANT, onAsk);
    return () => window.removeEventListener(ASK_ASSISTANT, onAsk);
  }, []);
  const [push, setPush] = useState<PushState>('unsupported');
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [immersiveChoice, setImmersiveChoice] = useState(() => readImmersive());
  const [lpImmersiveChoice, setLpImmersiveChoice] = useState(() => readImmersive(LP_IMMERSIVE_KEY, true));

  const { user, signOut, can } = useAuth();
  const hrOnly = hrWorkspaceOnly(user);
  const { t, lang, setLang } = useI18n();
  const { unread, taskCounts, reloadNotifications, showIncomingNotification } = useWorkspace();
  const { push: toast } = useToast();
  // Qodo Chat's unread count for the dock and the phone tab bar. One live
  // connection serves this, the corner alerts and the chat page itself.
  const chatUnread = useChatUnread(Boolean(user) && !hrOnly);
  const openApp = useOpenApp();
  const location = useLocation();
  const navigate = useNavigate();
  const menuRef = useRef<HTMLDivElement>(null);

  // Every panel closes on navigation — otherwise the switcher stays open behind
  // the page you just asked it for.
  useEffect(() => {
    setSwitcherOpen(false);
    setBellOpen(false);
    setMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    currentPushState().then(setPush).catch(() => setPush('unsupported'));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (hrOnly) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [hrOnly]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current && !menuRef.current.contains(target)) {
        if (!(target instanceof Element && target.closest('[data-account-trigger]'))) {
          setMenuOpen(false);
        }
      }
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [menuOpen]);

  const togglePush = async () => {
    setMenuOpen(false);
    try {
      if (push === 'on') {
        setPush(await disablePush());
        toast(t('push.disabled'));
        return;
      }
      const next = await enablePush();
      setPush(next);
      if (next === 'on') toast(t('push.enabled'));
      else if (next === 'denied') toast(t('push.denied'), 'bad');
      else if (next === 'unconfigured') toast(t('push.notConfigured'), 'bad');
      else toast(t('push.failed'), 'bad');
    } catch {
      toast(t('push.failed'), 'bad');
    }
  };

  const testPush = async () => {
    setMenuOpen(false);
    try {
      const notification = await sendTestPush(lang);
      if (notification) showIncomingNotification(notification);
      await reloadNotifications();
      toast(t('push.testSent'));
    } catch {
      toast(t('push.testFailed'), 'bad');
    }
  };

  const isFramed = location.pathname.startsWith('/app/');
  // Its own module (dark sidebar + internally-scrolling pane), not a guest
  // app — kept as a second flag rather than folded into `isFramed` so that
  // name keeps meaning only "/app/*".
  const isLearningProduction = location.pathname.startsWith('/learning-production');
  // HR V2 carries its own phone navigation for its nine areas.
  const isHR = location.pathname === '/hr' || location.pathname.startsWith('/hr/');
  // A framed app brings its own header, so ours shrinks to one compact bar —
  // or, in full-screen mode, gets out of the way entirely until asked back.
  const immersive = (isFramed && immersiveChoice) || (isLearningProduction && lpImmersiveChoice);
  const setImmersive = (next: boolean) => {
    const key = isLearningProduction ? LP_IMMERSIVE_KEY : IMMERSIVE_KEY;
    (isLearningProduction ? setLpImmersiveChoice : setImmersiveChoice)(next);
    try {
      localStorage.setItem(key, next ? '1' : '0');
    } catch {
      // Private mode: the choice just lasts for this visit.
    }
  };
  const isChat = location.pathname === '/chat' || location.pathname.startsWith('/chat/');
  const isFullHeight = isFramed || isLearningProduction || isChat || location.pathname.startsWith('/mail');
  // On iPhone, web push only exists once the site is on the home screen — so a
  // plain Safari tab reports unsupported and the row is hidden rather than
  // offering a button that cannot work. Every desktop browser that matters
  // supports it outright, which is why nothing here is phone-specific.
  const showPushRow = push === 'off' || push === 'on' || (isIos() && !isStandalone() ? false : push === 'denied');

  // `unconfigured` means the server has no VAPID keys, so the button would do
  // nothing for anybody. Silently hiding the row left the one person who can
  // fix that with no way to discover it — they see a disabled row saying so,
  // and everybody else still sees nothing to be confused by.
  const showPushMissingKeys = push === 'unconfigured' && can(PERMISSIONS.SETTINGS_MANAGE);

  return (
    <ShellSlotContext.Provider value={isFramed ? slot : null}>
    <ShellChromeContext.Provider value={{ hidden: immersive, setHidden: setImmersive }}>
    <div
      className="flex min-h-[100dvh] flex-col"
      style={isFramed ? ({ '--topbar-h': immersive ? '0px' : '52px' } as CSSProperties) : undefined}
    >
      {/*
        No backdrop-filter here on purpose: an element with one becomes the
        containing block for its `position: fixed` descendants, which would trap
        the app-switcher and notification sheets inside the bar on phones. The
        bar is an opaque gradient, so it has no need of one.
      */}
      <header className={cx('sh-bar sticky top-0 z-30 pt-safe', immersive && 'hidden')}>
        <div
          className={cx(
            'mx-auto flex h-[var(--topbar-h)] w-full items-center gap-2 px-3 sm:gap-3 sm:px-5',
            isFramed ? 'max-w-none sm:!gap-2' : 'max-w-[1600px]'
          )}
        >
          <Link
            to="/"
            className={cx('flex shrink-0 items-center rounded-lg px-1 py-1', isFramed && 'max-md:hidden')}
            aria-label={t('common.home')}
          >
            {/* The brand's UI examples carry the mark alone in the bar; the
                full lockup belongs to the sign-in and splash screens. */}
            <LogoMark size={isFramed ? 28 : 32} />
          </Link>

          <span className="hidden h-7 w-px shrink-0 bg-surface-line md:block" aria-hidden="true" />

          {/* The wrapper stays on phones: the tab bar opens the same switcher,
              which renders as a bottom sheet there. */}
          <div className="relative shrink-0">
            <button
              type="button"
              data-app-switcher-trigger
              onClick={() => {
                setSwitcherOpen((v) => !v);
                setBellOpen(false);
              }}
              aria-expanded={switcherOpen}
              aria-label={t('shell.apps')}
              title={t('shell.apps')}
              className="sh-icon-btn !hidden md:!inline-grid"
            >
              <LayoutGrid size={18} className={cx('transition-transform duration-300', switcherOpen && 'rotate-45')} />
            </button>
            <AppSwitcher open={switcherOpen} onClose={() => setSwitcherOpen(false)} onOpenApp={openApp} />
          </div>

          {isFramed && <div ref={setSlot} className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2" />}

          <nav className={cx('sh-dock hidden', !isFramed && 'md:flex')} aria-label={t('shell.apps')}>
            <DockLink to="/" end icon={Home} label={t('common.home')} />
            {can(PERMISSIONS.TASKS_VIEW) && canOpenApp(user, 'tasks') && (
              <DockLink
                to="/tasks"
                icon={ListChecks}
                label={t('tasks.title')}
                badge={taskCounts.mine + taskCounts.awaitingMyReview}
                urgent={taskCounts.overdue > 0}
              />
            )}
            {!hrOnly && canOpenApp(user, 'chat') && (
              <DockLink to="/chat" icon={MessagesSquare} label={t('chat.title')} badge={chatUnread.total} />
            )}
            {!hrOnly && canOpenApp(user, 'mail') && <DockLink to="/mail" icon={Mail} label={t('mail.title')} />}
            {!hrOnly && canOpenApp(user, 'calendar') && <DockLink to="/calendar" icon={CalendarDays} label={t('calendar.title')} />}
            {/* Only the people actually on the management desk ever see this —
                no role carries the key, it is granted one person at a time. */}
            {can(PERMISSIONS.MANAGEMENT_VIEW) && (
              <DockLink to="/management" icon={Briefcase} label={t('management.title')} />
            )}
          </nav>

          {!isFramed && <div className="min-w-0 flex-1" />}

          {/* Desktop gets a real search field; the phone gets an icon that opens
              the same sheet, because a text input here would crowd the bar. */}
          {!hrOnly && <>
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className={cx('sh-search hidden w-52 md:flex lg:w-64 xl:w-80', isFramed && '!hidden')}
          >
            <Search size={16} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{t('shell.searchPlaceholder')}</span>
            <kbd className="ltr hidden rounded-md border border-surface-line bg-white px-1.5 py-0.5 font-display text-[10px] font-medium text-ink-faint lg:inline">
              Ctrl K
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className={cx('sh-icon-btn', isFramed ? 'max-md:!hidden' : 'md:hidden')}
            aria-label={t('common.search')}
          >
            <Search size={19} />
          </button>

          <button
            type="button"
            onClick={() => setAssistantOpen(true)}
            className={cx(
              'sh-ai max-sm:w-10 max-sm:justify-center max-sm:px-0',
              isFramed && 'w-10 justify-center !px-0 max-md:!hidden'
            )}
            aria-label={t('shell.assistant')}
            title={t('shell.assistant')}
          >
            <Sparkles size={16} />
            <span className={cx('hidden', !isFramed && 'sm:inline')}>{t('shell.assistant')}</span>
          </button>
          </>}

          {(isFramed || isLearningProduction) && (
            <button
              type="button"
              onClick={() => setImmersive(true)}
              className="sh-icon-btn"
              aria-label={t('shell.focusMode')}
              title={t('shell.focusMode')}
            >
              <Maximize2 size={17} />
            </button>
          )}
          <div className="relative shrink-0">
            <button
              type="button"
              data-notifications-trigger
              onClick={() => {
                setBellOpen((v) => !v);
                setSwitcherOpen(false);
              }}
              aria-label={unread > 0 ? t('shell.notificationsWithCount', { n: unread }) : t('shell.notifications')}
              aria-expanded={bellOpen}
              className="sh-icon-btn"
            >
              <Bell size={19} className={cx(unread > 0 && 'origin-top animate-[sh-ring_2.4s_ease-in-out_infinite]')} />
              {unread > 0 && (
                <span className="absolute end-1 top-1 grid min-w-[17px] place-items-center rounded-full bg-accent-500 px-1 text-[10px] font-bold leading-[17px] text-white ring-2 ring-white">
                  {unread > 9 ? '9+' : unread}
                </span>
              )}
            </button>
            <NotificationsMenu
              open={bellOpen}
              onClose={() => setBellOpen(false)}
              showPushSetup={push === 'off'}
              onEnablePush={togglePush}
            />
          </div>

          <div className="relative shrink-0">
            <button
              type="button"
              data-account-trigger
              onClick={() => setMenuOpen((v) => !v)}
              className="flex items-center gap-2.5 rounded-full p-1 transition-colors hover:bg-surface-sunken xl:pe-3"
              aria-label={t('shell.account')}
            >
              <Avatar name={user?.name ?? '?'} color={user?.avatarColor} size={32} />
              <span className={cx('hidden text-start', !isFramed && 'xl:block')}>
                <span className="block max-w-[9rem] truncate font-display text-[13px] font-semibold leading-tight text-ink">
                  {user?.name}
                </span>
                <span className="block text-[11px] leading-tight text-ink-faint">
                  {t(`role.${user?.role ?? 'member'}` as 'role.member')}
                </span>
              </span>
            </button>

            {menuOpen && (
              <div
                ref={menuRef}
                className="absolute end-0 top-[calc(100%+10px)] z-50 w-64 overflow-hidden rounded-2xl border border-surface-line bg-white shadow-panel animate-fade-up"
              >
                <div className="flex items-center gap-3 border-b border-surface-line px-4 py-3">
                  <Avatar name={user?.name ?? '?'} color={user?.avatarColor} size={38} />
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-bold text-ink">{user?.name}</p>
                    <p className="ltr truncate text-[11.5px] text-ink-faint">{user?.email}</p>
                  </div>
                </div>

                <div className="p-1.5">
                  <span className="flex items-center gap-2 rounded-lg px-3 py-2 text-[12.5px] text-ink-muted">
                    <ShieldCheck size={15} className="text-brand-500" />
                    {t(`role.${user?.role ?? 'member'}` as 'role.member')}
                  </span>

                  <button
                    type="button"
                    onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-[13px] font-semibold text-ink transition-colors hover:bg-surface-sunken"
                  >
                    <Languages size={15} />
                    {lang === 'ar' ? 'English' : 'العربية'}
                  </button>

                  {showPushRow && (
                    <button
                      type="button"
                      onClick={togglePush}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-[13px] font-semibold text-ink transition-colors hover:bg-surface-sunken"
                    >
                      <BellRing size={15} className={push === 'on' ? 'text-status-ok' : undefined} />
                      {push === 'on' ? t('shell.notificationsEnabled') : t('shell.enableNotifications')}
                    </button>
                  )}

                  {showPushMissingKeys && (
                    <span className="flex w-full items-start gap-2 rounded-lg px-3 py-2.5 text-[12px] leading-relaxed text-ink-faint">
                      <BellRing size={15} className="mt-0.5 shrink-0" />
                      {t('shell.notificationsNoKeys')}
                    </span>
                  )}

                  {/* Normal alerts skip the person who caused them, so this is
                      the only way to confirm delivery without a colleague. */}
                  {push === 'on' && (
                    <button
                      type="button"
                      onClick={testPush}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-[13px] font-semibold text-ink-muted transition-colors hover:bg-surface-sunken"
                    >
                      <Send size={15} />
                      {t('shell.testNotification')}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setPasswordOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-[13px] font-semibold text-ink transition-colors hover:bg-surface-sunken"
                  >
                    <KeyRound size={15} />
                    {t('auth.changePassword')}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setDevicesOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-[13px] font-semibold text-ink transition-colors hover:bg-surface-sunken"
                  >
                    <MonitorSmartphone size={15} />
                    {t('devices.menu')}
                  </button>

                  {can(PERMISSIONS.SETTINGS_MANAGE) && (
                    <button
                      type="button"
                      onClick={() => navigate('/settings')}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-[13px] font-semibold text-ink transition-colors hover:bg-surface-sunken"
                    >
                      <Settings2 size={15} />
                      {t('shell.workspaceSettings')}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => signOut()}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-[13px] font-semibold text-status-bad transition-colors hover:bg-status-badBg"
                  >
                    <LogOut size={15} />
                    {t('auth.signOut')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* A framed app manages its own height; normal pages scroll the document. */}
      <main className={cx('flex-1', isFullHeight ? 'flex min-h-0 flex-col' : isHR ? '' : 'pb-28 md:pb-10')}>
        {children}
      </main>

      {/* The module's own mobile drawer (its Layout) replaces this with all
          five destinations, so the global bar would only duplicate it. */}
      {/* Qodo Chat brings its own phone navigation (chats, mentions, tasks…). */}
      {!isFramed && !isLearningProduction && !isHR && !isChat && (
        <BottomNav onOpenSwitcher={() => setSwitcherOpen(true)} chatBadge={chatUnread.total} />
      )}
      <ChatAlert enabled={chatUnread.available} label={t('chat.title')} />

      {immersive && !isLearningProduction && (
        <button type="button" onClick={() => setImmersive(false)} className="sh-peek">
          <ChevronDown size={14} />
          <span className="sh-peek-label">{t('shell.showBar')}</span>
        </button>
      )}

      {!hrOnly && <SearchPalette open={searchOpen} onClose={() => setSearchOpen(false)} />}
      <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
      <DevicesModal open={devicesOpen} onClose={() => setDevicesOpen(false)} />
      {!hrOnly && <Assistant open={assistantOpen} initialDraft={assistantDraft} onClose={() => (setAssistantOpen(false), setAssistantDraft(''))} />}
      {!hrOnly && <TaskSummaryPopup />}
      <IncomingNotificationPopup />
      {!hrOnly && <ReworkGuard />}
    </div>
    </ShellChromeContext.Provider>
    </ShellSlotContext.Provider>
  );
}

/**
 * One stop on the desktop dock. The lit pill is shared across every stop
 * (`layoutId`), so moving between them slides it rather than blinking it.
 */
function DockLink({
  to,
  end = false,
  icon: Icon,
  label,
  badge = 0,
  urgent = false,
}: {
  to: string;
  end?: boolean;
  icon: LucideIcon;
  label: string;
  badge?: number;
  urgent?: boolean;
}) {
  return (
    <NavLink to={to} end={end} className="sh-dock-item" title={label}>
      {({ isActive }) => (
        <>
          {isActive && (
            <motion.span
              layoutId="sh-dock-pill"
              className="sh-dock-pill"
              transition={{ type: 'spring', stiffness: 460, damping: 36 }}
            />
          )}
          <span className="relative z-10 flex items-center gap-2">
            <span className="relative">
              <Icon size={17} />
              {badge > 0 && <CountBadge value={badge} urgent={urgent} />}
            </span>
            <span className="hidden lg:inline">{label}</span>
          </span>
        </>
      )}
    </NavLink>
  );
}

/**
 * The count that rides on an icon. Capped at 99 — past that the exact figure
 * stops being information and the badge just needs to say "a lot".
 */
export function CountBadge({
  value,
  urgent = false,
}: {
  value: number;
  urgent?: boolean;
}) {
  return (
    <span
      className={cx(
        'absolute -end-1.5 -top-1.5 grid h-[17px] min-w-[17px] place-items-center rounded-full',
        'px-1 text-[10px] font-extrabold leading-none tabular-nums text-white ring-2 ring-white',
        urgent ? 'bg-status-bad' : 'bg-brand-500'
      )}
    >
      {value > 99 ? '99+' : value}
    </span>
  );
}

/** Phone-only tab bar — a floating dock, so the workspace feels like an app. */
function BottomNav({ onOpenSwitcher, chatBadge }: { onOpenSwitcher: () => void; chatBadge: number }) {
  const { can, user } = useAuth();
  const { t } = useI18n();
  const { taskCounts } = useWorkspace();
  const taskBadge = taskCounts.mine + taskCounts.awaitingMyReview;

  const items = [
    { to: '/', label: t('shell.homeShort'), icon: Home, end: true, badge: 0, urgent: false },
    ...(!hrWorkspaceOnly(user) && canOpenApp(user, 'chat') ? [{ to: '/chat', label: t('chat.short'), icon: MessagesSquare, end: false, badge: chatBadge, urgent: false }] : []),
    ...(!hrWorkspaceOnly(user) && canOpenApp(user, 'mail') ? [{ to: '/mail', label: t('mail.title'), icon: Mail, end: false, badge: 0, urgent: false }] : []),
    ...(can(PERMISSIONS.TASKS_VIEW) && canOpenApp(user, 'tasks')
      ? [
          {
            to: '/tasks',
            label: t('tasks.title'),
            icon: ListChecks,
            end: false,
            badge: taskBadge,
            urgent: taskCounts.overdue > 0,
          },
        ]
      : []),
    ...(can(PERMISSIONS.MANAGEMENT_VIEW)
      ? [
          {
            to: '/management',
            label: t('management.title'),
            icon: Briefcase,
            end: false,
            badge: 0,
            urgent: false,
          },
        ]
      : []),
    ...(can(PERMISSIONS.USERS_VIEW)
      ? [
          {
            to: '/users',
            label: t('shell.team'),
            icon: ShieldCheck,
            end: false,
            badge: 0,
            urgent: false,
          },
        ]
      : []),
  ];

  return (
    <nav className="sh-tabbar">
      {items.map(({ to, label, icon: Icon, end, badge, urgent }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          className={({ isActive }) =>
            cx(
              'relative flex min-w-0 flex-1 flex-col items-center gap-1 rounded-2xl py-2 font-display text-[10.5px] font-medium transition-colors',
              isActive ? 'text-brand-600' : 'text-ink-faint'
            )
          }
        >
          {({ isActive }) => (
            <>
              {isActive && (
                <motion.span
                  layoutId="sh-tab-pill"
                  className="absolute inset-0 rounded-2xl bg-brand-50"
                  transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                />
              )}
              <span className="relative">
                <Icon size={19} />
                {badge > 0 && <CountBadge value={badge} urgent={urgent} />}
              </span>
              <span className="relative max-w-full truncate px-0.5">{label}</span>
            </>
          )}
        </NavLink>
      ))}
      <button
        type="button"
        onClick={onOpenSwitcher}
        className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-2xl py-2 font-display text-[10.5px] font-medium text-ink-faint"
      >
        <LayoutGrid size={19} />
        <span className="max-w-full truncate px-0.5">{t('shell.apps')}</span>
      </button>
    </nav>
  );
}
