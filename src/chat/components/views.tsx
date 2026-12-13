/**
 * Qodo Chat — the views beside the conversation list: mentions, tasks,
 * settings and administration.
 */

import { useEffect, useState } from 'react';
import { AtSign, CalendarDays, ExternalLink, ListTodo, ScrollText, ShieldCheck, UserPlus } from 'lucide-react';
import { ChatApiError, chatApi } from '../api';
import { dateOnly, fullStamp, personName } from '../format';
import { errorText, type ChatLang } from '../i18n';
import { setSettings, useChat } from '../store';
import { useChatContext } from '../context';
import type { ChatTask, Message, Settings, TaskStatus } from '../types';
import { SearchResults } from './DetailsPanel';
import { NotificationsSection, RemindersSection } from './AppTabs';
import { motionChoice, setMotionChoice, type MotionChoice } from '../motion';
import { Avatar, Button, cx, EmptyState, Field, Modal, Pill, Segmented, Spinner, Switch, TextInput, useToast } from './ui';

function ViewHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-16 shrink-0 items-center justify-between gap-2 pe-3 ps-5">
      <h1 className="text-[19px] font-semibold tracking-tight text-qc-text">{title}</h1>
      {children}
    </div>
  );
}

/* ── mentions ──────────────────────────────────────────────────────── */

export function MentionsView() {
  const { t, openConversation } = useChatContext();
  const [results, setResults] = useState<Message[] | null>(null);
  useEffect(() => {
    chatApi
      .get<{ results: Message[] }>('/mentions')
      .then((result) => setResults(result.results))
      .catch(() => setResults([]));
  }, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewHeader title={t('mentions')} />
      <div className="qc-scroll min-h-0 flex-1 overflow-y-auto">
        {results === null ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : results.length === 0 ? (
          <EmptyState icon={<AtSign size={18} />} title={t('noMentions')} body={t('noMentionsBody')} />
        ) : (
          <SearchResults results={results} showConversation onOpen={(message) => openConversation(message.conversationId, { seq: message.seq, messageId: message.id })} />
        )}
      </div>
    </div>
  );
}

/* ── tasks ─────────────────────────────────────────────────────────── */

export function TasksView() {
  const { t, lang, openConversation, openDialog, navigate } = useChatContext();
  const toast = useToast();
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  const capabilities = useChat((state) => state.capabilities);
  const [scope, setScope] = useState<'assigned' | 'created'>('assigned');
  const [tasks, setTasks] = useState<ChatTask[] | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    setTasks(null);
    chatApi
      .get<{ tasks: ChatTask[] }>(`/tasks?scope=${scope}`)
      .then((result) => setTasks(result.tasks))
      .catch(() => setTasks([]));
  }, [scope, version]);

  const setStatus = async (task: ChatTask, status: TaskStatus) => {
    try {
      await chatApi.patch(`/tasks/${task.id}`, { status });
      setVersion((value) => value + 1);
    } catch (error) {
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewHeader title={t('tasks')}>
        {capabilities?.canCreateTasks && (
          <Button pill size="sm" variant="primary" icon={<ListTodo size={14} />} onClick={() => openDialog({ type: 'task' })}>
            {t('assignTask')}
          </Button>
        )}
      </ViewHeader>
      <div className="px-5 pb-3">
        <Segmented value={scope} onChange={setScope} options={[{ value: 'assigned', label: t('assignedToMe') }, { value: 'created', label: t('createdByMe') }]} />
      </div>
      <div className="qc-scroll min-h-0 flex-1 overflow-y-auto">
        {tasks === null ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : tasks.length === 0 ? (
          <EmptyState icon={<ListTodo size={18} />} title={t('noTasks')} />
        ) : (
          <ul className="space-y-1 px-2 pb-3">
            {tasks.map((task) => {
              const overdue = task.status === 'open' && task.dueDate && task.dueDate < new Date().toISOString().slice(0, 10);
              return (
                <li key={task.id} className="flex items-start gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-qc-hover">
                  <input
                    type="checkbox"
                    checked={task.status === 'done'}
                    disabled={Boolean(task.externalId) || task.status === 'cancelled'}
                    onChange={() => void setStatus(task, task.status === 'done' ? 'open' : 'done')}
                    className="mt-1 h-4 w-4 accent-[rgb(var(--qc-primary))]"
                    aria-label={task.title}
                  />
                  <div className="min-w-0 flex-1">
                    <p className={cx('text-[13.5px] font-medium', task.status === 'done' ? 'text-qc-faint line-through' : 'text-qc-text')}>{task.title}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-qc-muted">
                      <Pill tone={task.status === 'done' ? 'ok' : task.status === 'cancelled' ? 'neutral' : 'primary'}>
                        {task.statusLabel ? task.statusLabel[lang] : t(`status_${task.status}` as const)}
                      </Pill>
                      {task.dueDate && (
                        <Pill tone={overdue ? 'danger' : 'neutral'}>
                          <CalendarDays size={11} />
                          {dateOnly(task.dueDate, lang)}
                        </Pill>
                      )}
                      {task.priority !== 'normal' && <Pill tone={task.priority === 'low' ? 'neutral' : 'warn'}>{t(`priority_${task.priority}` as const)}</Pill>}
                      <span>
                        {scope === 'assigned'
                          ? t(task.viaAssistant ? 'viaAssistantFrom' : 'fromAdmin', { name: personName(task.createdBy, people, meId, t, assistantId) })
                          : t('assignedTo', { name: personName(task.assigneeId, people, meId, t, assistantId) })}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {task.externalUrl && (
                      <Button pill size="sm" variant="ghost" icon={<ExternalLink size={13} />} onClick={() => navigate(task.externalUrl!)}>
                        {task.externalRef ?? t('openTask')}
                      </Button>
                    )}
                    {task.conversationId && task.cardMessageId && (
                      <Button pill size="sm" variant="ghost" onClick={() => openConversation(task.conversationId!)}>
                        {t('open')}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/* ── settings ──────────────────────────────────────────────────────── */

async function urlBase64ToUint8Array(base64: string) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((character) => character.charCodeAt(0)));
}

export function SettingsView() {
  const { t, lang, setLang, theme, setTheme, signOut, appTabs, setView } = useChatContext();
  const toast = useToast();
  const settings = useChat((state) => state.settings);
  const capabilities = useChat((state) => state.capabilities);
  const [permission, setPermission] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'denied');
  const [motion, setMotion] = useState<MotionChoice>(motionChoice);
  if (!settings) return null;

  const update = async (patch: Partial<Settings>) => {
    setSettings({ ...settings, ...patch });
    try {
      const result = await chatApi.patch<{ settings: Settings }>('/settings', patch);
      setSettings(result.settings);
    } catch (error) {
      setSettings(settings);
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
    }
  };

  const dndActive = settings.dndUntil && new Date(settings.dndUntil).getTime() > Date.now();
  const tomorrowNine = () => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
    return date.toISOString();
  };

  const enablePush = async () => {
    try {
      if (!('serviceWorker' in navigator) || !capabilities?.push.publicKey) return;
      const registration = await navigator.serviceWorker.register('/chat-sw.js');
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== 'granted') return;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: await urlBase64ToUint8Array(capabilities.push.publicKey),
      });
      await chatApi.post('/push/subscribe', { subscription: subscription.toJSON() });
      toast({ title: t('phonePushOn'), tone: 'ok' });
    } catch (error) {
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewHeader title={t('settings')} />
      <div className="qc-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="divide-y divide-qc-line px-4">
          <div className="py-3">
            <p className="mb-1 text-[11.5px] font-semibold text-qc-faint">{t('notifications')}</p>
            <Switch checked={settings.desktopAlerts} onChange={(value) => void update({ desktopAlerts: value })} label={t('desktopAlerts')} hint={t('desktopAlertsHint')} />
            {settings.desktopAlerts && permission === 'default' && (
              <Button pill size="sm" className="mb-2" onClick={() => void Notification.requestPermission().then(setPermission)}>
                {t('enableDesktop')}
              </Button>
            )}
            {settings.desktopAlerts && permission === 'denied' && <p className="mb-2 text-[12px] text-qc-warn">{t('desktopBlocked')}</p>}
            <Switch checked={settings.sound} onChange={(value) => void update({ sound: value })} label={t('sound')} />
            <Switch checked={settings.previews} onChange={(value) => void update({ previews: value })} label={t('previews')} />
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-[13px] text-qc-text">
                {t('dnd')}
                <span className="block text-[12px] text-qc-faint">{dndActive ? t('dndUntil', { time: fullStamp(settings.dndUntil!, lang) }) : t('dndOff')}</span>
              </span>
              <div className="flex gap-1.5">
                {dndActive ? (
                  <Button pill size="sm" onClick={() => void update({ dndUntil: null })}>
                    {t('dndOff')}
                  </Button>
                ) : (
                  <>
                    <Button pill size="sm" onClick={() => void update({ dndUntil: new Date(Date.now() + 3600_000).toISOString() })}>
                      {t('dnd1h')}
                    </Button>
                    <Button pill size="sm" onClick={() => void update({ dndUntil: tomorrowNine() })}>
                      {t('dndTomorrow')}
                    </Button>
                  </>
                )}
              </div>
            </div>
            <div className="py-2.5">
              <p className="text-[13px] text-qc-text">{t('phonePush')}</p>
              {capabilities?.push.managedByHost ? (
                <p className="mt-0.5 text-[12px] text-qc-faint">{t('phonePushHost')}</p>
              ) : capabilities?.push.configured ? (
                <Button pill size="sm" className="mt-1.5" onClick={() => void enablePush()}>
                  {t('phonePushOn')}
                </Button>
              ) : (
                <p className="mt-0.5 text-[12px] text-qc-faint">—</p>
              )}
            </div>
          </div>
          {appTabs && <NotificationsSection />}
          {appTabs && <RemindersSection />}
          {appTabs && (
            // The phone's bottom bar has no room for these two; they live here instead.
            <div className="flex flex-wrap gap-2 py-3 md:hidden">
              <Button pill size="sm" icon={<AtSign size={14} />} onClick={() => setView('mentions')}>
                {t('mentions')}
              </Button>
              {capabilities?.isAdmin && (
                <Button pill size="sm" icon={<ShieldCheck size={14} />} onClick={() => setView('admin')}>
                  {t('admin')}
                </Button>
              )}
            </div>
          )}
          <div className="py-3">
            <p className="mb-1 text-[11.5px] font-semibold text-qc-faint">{t('preferences')}</p>
            <Switch checked={settings.enterToSend} onChange={(value) => void update({ enterToSend: value })} label={t('enterToSend')} />
            <Switch checked={settings.readReceipts} onChange={(value) => void update({ readReceipts: value })} label={t('readReceipts')} hint={t('readReceiptsHint')} />
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-[13px] text-qc-text">{t('theme')}</span>
              <Segmented value={theme} onChange={setTheme} options={[{ value: 'light', label: t('themeLight') }, { value: 'dark', label: t('themeDark') }, { value: 'system', label: t('themeSystem') }]} />
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-[13px] text-qc-text">
                {t('motion')}
                <span className="block text-[12px] text-qc-faint">{t('motionHint')}</span>
              </span>
              <Segmented<MotionChoice>
                value={motion}
                onChange={(value) => {
                  setMotion(value);
                  setMotionChoice(value);
                }}
                options={[{ value: 'auto', label: t('motionAuto') }, { value: 'full', label: t('motionFull') }, { value: 'lite', label: t('motionLite') }]}
              />
            </div>
            {setLang && (
              <div className="flex items-center justify-between gap-3 py-2.5">
                <span className="text-[13px] text-qc-text">{t('language')}</span>
                <Segmented<ChatLang> value={lang} onChange={setLang} options={[{ value: 'ar', label: 'العربية' }, { value: 'en', label: 'English' }]} />
              </div>
            )}
          </div>
          {signOut && (
            <div className="py-4">
              <Button pill variant="danger" onClick={signOut}>
                {t('signOut')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── administration ────────────────────────────────────────────────── */

interface AuditEntry {
  id: number;
  actorId: string;
  action: string;
  conversationId: string | null;
  conversationKind: string | null;
  conversationTitle: string | null;
  targetId: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
}

interface Account {
  id: string;
  name: string;
  email: string;
  title: string;
  department: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  avatarColor: string | null;
  lastLoginAt: string | null;
}

function AccountsPanel() {
  const { t } = useChatContext();
  const toast = useToast();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '', title: '', department: '', role: 'member' });
  const load = () =>
    chatApi
      .get<{ accounts: Account[] }>('/admin/accounts')
      .then((result) => setAccounts(result.accounts))
      .catch(() => setAccounts([]));
  useEffect(() => {
    void load();
  }, []);
  const patch = async (account: Account, change: Partial<Account>) => {
    try {
      await chatApi.patch(`/admin/accounts/${account.id}`, change);
      await load();
    } catch (error) {
      toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
    }
  };
  return (
    <div>
      <div className="flex items-center justify-between px-4 py-3">
        <p className="text-[13px] font-semibold text-qc-text">{t('accounts')}</p>
        <Button pill size="sm" icon={<UserPlus size={13} />} onClick={() => setCreating(true)}>
          {t('newAccount')}
        </Button>
      </div>
      {accounts === null ? (
        <div className="flex justify-center py-6"><Spinner /></div>
      ) : (
        <ul className="divide-y divide-qc-line border-y border-qc-line">
          {accounts.map((account) => (
            <li key={account.id} className="flex items-center gap-3 px-4 py-2.5">
              <Avatar name={account.name} color={account.avatarColor} size={32} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-qc-text">{account.name}</p>
                <p className="truncate text-[12px] text-qc-muted" dir="ltr">{account.email}</p>
              </div>
              <select
                value={account.role}
                onChange={(event) => void patch(account, { role: event.target.value as Account['role'] })}
                className="h-8 rounded-lg border border-qc-line bg-qc-panel px-2 text-[12px] text-qc-text"
                aria-label={t('role')}
              >
                <option value="member">member</option>
                <option value="admin">admin</option>
              </select>
              <Button pill size="sm" variant={account.status === 'active' ? 'secondary' : 'primary'} onClick={() => void patch(account, { status: account.status === 'active' ? 'disabled' : 'active' })}>
                {account.status === 'active' ? t('disabled') : t('active')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title={t('newAccount')}
        footer={
          <>
            <Button pill onClick={() => setCreating(false)}>{t('cancel')}</Button>
            <Button pill
              variant="primary"
              onClick={async () => {
                try {
                  await chatApi.post('/admin/accounts', form);
                  setCreating(false);
                  setForm({ name: '', email: '', password: '', title: '', department: '', role: 'member' });
                  await load();
                } catch (error) {
                  toast({ title: errorText(t, (error as ChatApiError).code), tone: 'error' });
                }
              }}
            >
              {t('create')}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 p-4 sm:grid-cols-2">
          <Field label={t('name')}><TextInput value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
          <Field label={t('email')}><TextInput type="email" dir="ltr" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></Field>
          <Field label={t('password')}><TextInput type="password" dir="ltr" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} autoComplete="new-password" /></Field>
          <Field label={t('role')}>
            <select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })} className="h-9 w-full rounded-lg border border-qc-line bg-qc-panel px-2 text-[13px] text-qc-text">
              <option value="member">member</option>
              <option value="admin">admin</option>
            </select>
          </Field>
          <Field label={t('title')}><TextInput value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></Field>
          <Field label={t('department')}><TextInput value={form.department} onChange={(event) => setForm({ ...form, department: event.target.value })} /></Field>
        </div>
      </Modal>
    </div>
  );
}

function AuditPanel() {
  const { t, lang } = useChatContext();
  const people = useChat((state) => state.people);
  const meId = useChat((state) => state.me?.id ?? '');
  const assistantId = useChat((state) => state.assistantId);
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  useEffect(() => {
    chatApi
      .get<{ entries: AuditEntry[] }>('/admin/audit')
      .then((result) => setEntries(result.entries))
      .catch(() => setEntries([]));
  }, []);
  if (entries === null) return <div className="flex justify-center py-6"><Spinner /></div>;
  return (
    <table className="w-full text-[12.5px]">
      <thead className="sticky top-0 bg-qc-sunken text-start text-[11.5px] text-qc-faint">
        <tr>
          <th className="px-4 py-2 text-start font-semibold">{t('status')}</th>
          <th className="px-2 py-2 text-start font-semibold">{t('people')}</th>
          <th className="px-4 py-2 text-start font-semibold">{t('chats')}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-qc-line">
        {entries.map((entry) => (
          <tr key={entry.id} className="align-top">
            <td className="px-4 py-2">
              <code className="text-[11.5px] text-qc-text">{entry.action}</code>
              <p className="text-[11px] text-qc-faint">{fullStamp(entry.createdAt, lang)}</p>
            </td>
            <td className="px-2 py-2 text-qc-text">
              {personName(entry.actorId, people, meId, t, assistantId)}
              {entry.targetId && people[entry.targetId] && <span className="text-qc-faint"> → {people[entry.targetId].name}</span>}
            </td>
            <td className="px-4 py-2 text-qc-muted">{entry.conversationTitle ?? entry.conversationKind ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AdminView() {
  const { t } = useChatContext();
  const capabilities = useChat((state) => state.capabilities);
  const standalone = capabilities?.mode === 'standalone';
  const [tab, setTab] = useState<'audit' | 'accounts'>(standalone ? 'accounts' : 'audit');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewHeader title={t('admin')} />
      {standalone && (
        <div className="border-b border-qc-line px-4 py-2.5">
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: 'accounts', label: t('accounts') },
              { value: 'audit', label: t('auditLog') },
            ]}
          />
        </div>
      )}
      <div className="qc-scroll min-h-0 flex-1 overflow-y-auto">
        {tab === 'accounts' && standalone ? <AccountsPanel /> : (
          <>
            <div className="flex items-center gap-2 px-4 py-3 text-[13px] font-semibold text-qc-text">
              <ScrollText size={15} className="text-qc-muted" />
              {t('auditLog')}
            </div>
            <AuditPanel />
          </>
        )}
      </div>
    </div>
  );
}

