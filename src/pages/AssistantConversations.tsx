/**
 * محادثات مساعد — administrators only.
 *
 * An inbox: the day's numbers are the filters, people are grouped by whether
 * they spoke, and picking one opens where the day's message got to (sent, read,
 * answered) above the conversation itself, from every place it happened (Qodo,
 * the app, Telegram, the panel) in one line of time. The server decides who may look and logs each look
 * (server/agent/conversations.js).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, CalendarDays, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, Clock, Eye, Loader2, LogIn, MessageCircleReply, MessagesSquare, Mic, Moon, Paperclip, RefreshCw, Search, Send, Smartphone, Sun, UserX, Users, type LucideIcon } from 'lucide-react';
import { ApiError, api, errorMessage } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { EmptyState } from '../components/ui';
import { cx, initials } from '../lib/utils';

type Source = 'qodo' | 'app' | 'telegram' | 'panel';
type Presence = { opened: boolean | null; first: string | null; last: string | null };
type Person = {
  id: string;
  name: string;
  title: string;
  department: string;
  qodo: Presence;
  app: Presence;
  messages: number;
  sent: number;
  wrote: number;
  morningAt: string | null;
  eveningAt: string | null;
  read: boolean | null;
  replied: boolean;
  sources: Source[];
  last: { at: string; fromPerson: boolean; text: string; template: string | null; deleted: boolean } | null;
  said: { at: string; text: string; voice: boolean } | null;
};
type AppStatus = 'ok' | 'off' | 'error';
type Day = {
  day: string;
  today: string;
  departments: { id: string; ar: string; en: string }[];
  people: Person[];
  totals: { people: number; sent: number; replied: number; waiting: number; wrote: number; openedQodo: number | null; openedApp: number | null };
  appStatus: AppStatus;
  telegramSince: string | null;
  presenceSince: string | null;
  truncated: boolean;
  unlinked: string[];
};
type Message = {
  at: string;
  fromPerson: boolean;
  pushed: boolean;
  read: boolean | null;
  text: string;
  cards: string;
  files: string[];
  template: string | null;
  checkin: string | null;
  voice: boolean;
  deleted: boolean;
  sources: Source[];
};
type Thread = {
  person: { id: string; name: string; title: string; department: string };
  from: string;
  to: string;
  messages: Message[];
  truncated: boolean;
  appStatus: AppStatus;
  readers: { name: string; at: string }[];
};
type Filter = 'all' | 'replied' | 'waiting' | 'openedQodo' | 'absent' | 'openedApp';
type Period = '1' | '7' | '30';
type Say = (a: string, e: string) => string;

const ZONE = 'Africa/Cairo';
/** Arabic words with Latin digits, like the rest of the workspace. */
const localeOf = (ar: boolean) => (ar ? 'ar-EG-u-nu-latn' : 'en-GB');
const shiftDay = (day: string, delta: number) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
};
const dayOf = (at: string) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(at));
const timeOf = (at: string, ar: boolean) => new Intl.DateTimeFormat(localeOf(ar), { timeZone: ZONE, hour: 'numeric', minute: '2-digit' }).format(new Date(at));
const dayLabel = (day: string, ar: boolean) =>
  new Intl.DateTimeFormat(localeOf(ar), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));

const SOURCE: Record<Source, [string, string]> = {
  qodo: ['شات كودو', 'Qodo chat'],
  app: ['تطبيق مساعد', 'Mosaed app'],
  telegram: ['تليجرام', 'Telegram'],
  panel: ['لوحة كودو', 'Qodo panel'],
};
const TEMPLATE: Record<string, [string, string]> = {
  rate_limited: ['مساعد طلب منه ينتظر شوية (رسايل كتير)', 'Asked to wait (too many messages)'],
  ai_error: ['مساعد ما قدرش يرد — حصل خطأ', 'Mosaed could not answer — an error'],
};
const templateText = (template: string | null, L: Say) => (template ? L(...(TEMPLATE[template] ?? ['رسالة جاهزة من مساعد', 'A standard message from Mosaed'])) : '');

export function AssistantConversations() {
  const { lang } = useI18n();
  const ar = lang !== 'en';
  const L = useCallback<Say>((a, e) => (ar ? a : e), [ar]);
  const [params, setParams] = useSearchParams();
  const selected = params.get('person');
  const [day, setDay] = useState('');
  const [department, setDepartment] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [data, setData] = useState<Day | null>(null);
  const [error, setError] = useState<{ forbidden: boolean; message: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const dateInput = useRef<HTMLInputElement>(null);
  const latest = useRef(0);
  const [refreshed, setRefreshed] = useState(0);

  const load = useCallback(
    async (quiet = false) => {
      const turn = ++latest.current;
      if (!quiet) setLoading(true);
      try {
        const search = new URLSearchParams();
        if (day) search.set('day', day);
        if (department) search.set('department', department);
        const next = await api.get<Day>(`/assistant-conversations/day?${search}`);
        if (turn !== latest.current) return;
        setData(next);
        setError(null);
      } catch (caught) {
        if (turn !== latest.current) return;
        setError({ forbidden: caught instanceof ApiError && caught.status === 403, message: errorMessage(caught, ar ? 'ar' : 'en') });
      } finally {
        if (turn === latest.current) setLoading(false);
      }
    },
    [day, department, ar]
  );
  useEffect(() => {
    void load();
  }, [load]);

  const isToday = Boolean(data && data.day === data.today);
  useEffect(() => {
    if (!isToday) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [isToday, load]);

  const matches: Record<Filter, (person: Person) => boolean> = useMemo(
    () => ({
      all: () => true,
      waiting: (person) => person.sent > 0 && !person.replied,
      replied: (person) => person.replied,
      openedQodo: (person) => person.qodo.opened === true,
      absent: (person) => person.qodo.opened === false,
      openedApp: (person) => person.app.opened === true,
    }),
    []
  );
  const people = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (data?.people ?? []).filter((person) => matches[filter](person) && (!needle || `${person.name} ${person.title} ${person.department}`.toLowerCase().includes(needle)));
  }, [data, filter, matches, query]);
  const countOf = (key: Filter) => (data?.people ?? []).filter(matches[key]).length;

  // Whoever spoke first: their words are what an administrator comes here for.
  const groups = [
    { key: 'spoke', label: L('اتكلموا', 'Spoke'), people: people.filter((person) => person.wrote > 0) },
    { key: 'waiting', label: L('ما ردّوش', 'No answer'), people: people.filter((person) => person.wrote === 0 && person.sent > 0) },
    { key: 'quiet', label: L('مفيش كلام', 'Nothing said'), people: people.filter((person) => person.wrote === 0 && person.sent === 0) },
  ].filter((group) => group.people.length > 0);

  const open = (id: string | null) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set('person', id);
      else next.delete('person');
      return next;
    });

  if (error?.forbidden) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <div className="card">
          <EmptyState icon={<MessagesSquare size={28} />} title={L('الشاشة دي للأدمن بس', 'This screen is for administrators')} />
        </div>
      </div>
    );
  }

  const Previous = ar ? ChevronRight : ChevronLeft;
  const Next = ar ? ChevronLeft : ChevronRight;
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col px-4 py-4 sm:px-6 lg:-mb-10 lg:h-[calc(100dvh-65px)] lg:min-h-[34rem]">
      <header className={cx('mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-2xl bg-brand-500 px-4 py-3', selected && 'max-lg:hidden')}>
        <h1 className="flex items-center gap-2.5 text-lg font-bold text-white">
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-white text-brand-500">
            <MessagesSquare size={19} />
          </span>
          {L('محادثات مساعد', 'Mosaed conversations')}
        </h1>
        {data && (
          <div className="flex items-center gap-2 max-sm:w-full">
            <select className="field !h-10 !w-auto min-w-0 !py-0 text-[13px] max-sm:flex-1" value={department} onChange={(event) => setDepartment(event.target.value)} aria-label={L('القسم', 'Department')}>
              <option value="">{L('كل الأقسام', 'All departments')}</option>
              {data.departments.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {ar ? entry.ar : entry.en}
                </option>
              ))}
            </select>
            <div className="flex h-10 shrink-0 items-center rounded-xl border border-surface-line bg-white">
              <button type="button" className={ICON_BUTTON} onClick={() => setDay(shiftDay(data.day, -1))} aria-label={L('اليوم اللي قبله', 'Previous day')}>
                <Previous size={16} />
              </button>
              <button type="button" className="relative flex h-full items-center gap-1.5 px-1.5 text-[13px] font-semibold text-ink" onClick={() => dateInput.current?.showPicker?.()}>
                <CalendarDays size={15} className="text-brand-500" />
                <span className="whitespace-nowrap">{isToday ? L('النهارده', 'Today') : shortDay(data.day, ar)}</span>
                <input
                  ref={dateInput}
                  type="date"
                  tabIndex={-1}
                  className="pointer-events-none absolute inset-0 opacity-0"
                  value={data.day}
                  max={data.today}
                  onChange={(event) => event.target.value && setDay(event.target.value)}
                  aria-label={L('اختار اليوم', 'Pick a day')}
                />
              </button>
              <button type="button" className={ICON_BUTTON} disabled={data.day >= data.today} onClick={() => setDay(shiftDay(data.day, 1))} aria-label={L('اليوم اللي بعده', 'Next day')}>
                <Next size={16} />
              </button>
            </div>
            <button
              type="button"
              className={cx(ICON_BUTTON, 'shrink-0 rounded-xl border border-surface-line bg-white')}
              onClick={() => {
                void load();
                setRefreshed((value) => value + 1);
              }}
              disabled={loading}
              aria-label={L('تحديث', 'Refresh')}
              title={L('تحديث', 'Refresh')}
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
            </button>
          </div>
        )}
      </header>

      {error && <p role="alert" className="card mb-3 border-status-bad/30 bg-status-badBg px-4 py-3 text-[13px] text-status-bad">{error.message}</p>}

      {!data ? (
        !error && <div className="skeleton min-h-96 flex-1 rounded-2xl" />
      ) : (
        <>
          <div className={cx('mb-3', selected && 'max-lg:hidden')}>
            <div className="grid grid-cols-3 gap-2 lg:grid-cols-6 lg:gap-3" role="group" aria-label={L('ملخص اليوم، واضغط على رقم عشان تشوف ناسه', 'The day in numbers; pick one to see its people')}>
              {(
                [
                  ['all', L('كل الموظفين', 'Everyone'), data.totals.people],
                  ['replied', L('ردّوا', 'Answered'), data.totals.replied],
                  ['waiting', L('ما ردّوش', 'No answer'), data.totals.waiting],
                  ['openedQodo', L('فتحوا كودو', 'Opened Qodo'), data.totals.openedQodo],
                  ['absent', L('ما فتحوش كودو', 'Not in Qodo'), data.people.some((person) => person.qodo.opened === false) ? countOf('absent') : data.totals.openedQodo === data.totals.people ? 0 : null],
                  ['openedApp', L('فتحوا التطبيق', 'Opened the app'), data.totals.openedApp],
                ] as [Filter, string, number | null][]
              ).map(([key, label, value]) => {
                const tone = TILE[key];
                const active = filter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    disabled={value === null}
                    title={value === null ? L('مش متسجّل لليوم ده', 'Not recorded that day') : undefined}
                    onClick={() => setFilter(active ? 'all' : key)}
                    className={cx('flex min-w-0 items-center gap-3 rounded-2xl border px-3 py-2.5 text-start max-sm:px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2', active ? tone.on : tone.off)}
                  >
                    <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-xl max-sm:hidden', active ? (key === 'waiting' ? 'bg-white text-warning-800' : 'bg-white/20 text-white') : tone.icon)}>
                      <tone.Icon size={18} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-xl font-bold leading-6 tabular-nums">{value ?? '—'}</span>
                      <span className="block truncate text-[12px] font-semibold">{label}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            <Notes data={data} L={L} ar={ar} />
          </div>

        <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="grid min-h-0 flex-1 lg:grid-cols-[21rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
            <section className={cx('flex min-h-0 min-w-0 flex-col border-e border-surface-line max-lg:border-e-0', selected && 'max-lg:hidden')} aria-label={L('الموظفين', 'People')}>
              <label className="relative block border-b border-surface-line">
                <Search size={15} className="pointer-events-none absolute inset-y-0 start-4 my-auto text-ink-faint" />
                <input
                  type="search"
                  className="h-11 w-full bg-transparent pe-4 ps-10 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-400"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={L('دوّر باسم أو قسم', 'Search a name or department')}
                  aria-label={L('دوّر باسم أو قسم', 'Search a name or department')}
                />
              </label>
              <div className="relative min-h-0 flex-1 overflow-y-auto">
                {groups.length === 0 && <EmptyState title={L('مفيش حد هنا', 'Nobody here')} />}
                {groups.map((group) => (
                  <section key={group.key} aria-label={group.label}>
                    <h2 className={cx('sticky top-0 z-10 flex justify-between px-4 py-1.5 text-[12px] font-bold', GROUP[group.key].head)}>
                      {group.label}
                      <span className="tabular-nums">{group.people.length}</span>
                    </h2>
                    <ul>
                      {group.people.map((person) => (
                        <li key={person.id} className="border-b border-surface-line last:border-b-0">
                          <PersonRow person={person} dot={GROUP[group.key].dot} active={person.id === selected} onOpen={() => open(person.id)} L={L} ar={ar} />
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            </section>
            <section className={cx('min-h-0 min-w-0', !selected && 'max-lg:hidden')} aria-label={L('المحادثة', 'Conversation')}>
              {selected ? (
                <Conversation key={`${selected}-${data.day}`} userId={selected} listed={data.people.find((person) => person.id === selected)} day={data.day} refreshed={refreshed} onBack={() => open(null)} L={L} ar={ar} />
              ) : (
                <div className="grid h-full place-items-center bg-brand-50">
                  <EmptyState icon={<MessagesSquare size={26} />} title={L('اختار موظف من القائمة', 'Pick a person')} body={L('هتشوف رسالة مساعد وصلت لفين وكلامهم بالترتيب. فتح أي محادثة بيتسجّل باسمك.', 'See where the message got to and what was said. Opening a conversation is logged under your name.')} />
                </div>
              )}
            </section>
          </div>
        </div>
        </>
      )}
    </div>
  );
}

/** One colour per fact, the same in the tiles, the list and the message's journey. */
const TILE: Record<Filter, { Icon: LucideIcon; off: string; on: string; icon: string }> = {
  all: { Icon: Users, off: 'border-brand-200 bg-brand-100 text-secondary-800 hover:border-brand-400', on: 'border-secondary-700 bg-secondary-700 text-white', icon: 'bg-brand-500 text-white' },
  replied: { Icon: MessageCircleReply, off: 'border-success-200 bg-success-100 text-success-800 hover:border-success-400', on: 'border-success-700 bg-success-700 text-white', icon: 'bg-success-600 text-white' },
  waiting: { Icon: Clock, off: 'border-warning-200 bg-warning-100 text-warning-800 hover:border-warning-400', on: 'border-warning-600 bg-warning-500 text-warning-900', icon: 'bg-warning-500 text-warning-900' },
  openedQodo: { Icon: LogIn, off: 'border-info-200 bg-info-100 text-info-800 hover:border-info-400', on: 'border-info-700 bg-info-700 text-white', icon: 'bg-info-600 text-white' },
  absent: { Icon: UserX, off: 'border-danger-200 bg-danger-100 text-danger-800 enabled:hover:border-danger-400', on: 'border-danger-700 bg-danger-700 text-white', icon: 'bg-danger-500 text-white' },
  openedApp: { Icon: Smartphone, off: 'border-accent-200 bg-accent-100 text-accent-800 enabled:hover:border-accent-400', on: 'border-accent-700 bg-accent-700 text-white', icon: 'bg-accent-600 text-white' },
};
const GROUP: Record<string, { head: string; dot: string }> = {
  spoke: { head: 'bg-success-100 text-success-800', dot: 'bg-success-500' },
  waiting: { head: 'bg-warning-100 text-warning-800', dot: 'bg-warning-500' },
  quiet: { head: 'bg-neutral-100 text-ink-muted', dot: 'bg-neutral-400' },
};
const FACES = ['bg-brand-500', 'bg-success-700', 'bg-accent-700', 'bg-info-700', 'bg-danger-600', 'bg-secondary-700'];

/** The person's initials on a colour that stays theirs, with their state as a dot. */
function Face({ id, name, size, dot, className }: { id: string; name: string; size: number; dot?: string; className?: string }) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return (
    <span aria-hidden className={cx('relative grid shrink-0 place-items-center rounded-full font-bold text-white', FACES[hash % FACES.length], className)} style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}>
      {initials(name)}
      {dot && <span className={cx('absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-white', dot)} />}
    </span>
  );
}

const ICON_BUTTON = 'grid h-10 w-10 place-items-center rounded-xl text-ink-muted transition-colors enabled:hover:bg-surface-sunken enabled:hover:text-ink disabled:opacity-40';
const shortDay = (day: string, ar: boolean) => new Intl.DateTimeFormat(localeOf(ar), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));

/** What this day's picture is missing, so a gap is not read as silence. */
function Notes({ data, L, ar }: { data: Day; L: Say; ar: boolean }) {
  const notes = [
    data.appStatus === 'error' && L('تطبيق مساعد ما ردّش دلوقتي، فمحادثاته مش ظاهرة، وممكن اللي ظاهر إنه ما ردّش يكون رد هناك.', 'The Mosaed app did not answer, so its conversations are missing. Someone shown as silent may have answered there.'),
    data.appStatus === 'off' && L('تطبيق مساعد مش مربوط هنا، فمحادثاته مش ظاهرة.', 'The Mosaed app is not linked here, so its conversations are missing.'),
    data.telegramSince && data.day < data.telegramSince && L(`محادثات تليجرام متسجّلة من ${dayLabel(data.telegramSince, ar)}.`, `Telegram is recorded from ${dayLabel(data.telegramSince, ar)}.`),
    data.presenceSince && data.day <= data.presenceSince && L(`فتح كودو متسجّل من ${dayLabel(data.presenceSince, ar)}، واليوم ده ناقص.`, `Opening Qodo is recorded from ${dayLabel(data.presenceSince, ar)}, and that day is partial.`),
    data.truncated && L('الرسايل كتير في اليوم ده، والأقدم فيها مش ظاهر.', 'Too many messages that day; the oldest are not shown.'),
    data.unlinked.length > 0 && L(`حسابات في التطبيق إيميلها مش موجود في كودو: ${data.unlinked.join('، ')}`, `App accounts whose e-mail is not in Qodo: ${data.unlinked.join(', ')}`),
  ].filter(Boolean) as string[];
  if (!notes.length) return null;
  return (
    <ul className="mt-2 space-y-1 rounded-xl bg-warning-50 px-3 py-1.5 text-[12px] leading-relaxed text-warning-800">
      {notes.map((note) => (
        <li key={note} className="flex items-start gap-2">
          <AlertTriangle size={13} className="mt-1 shrink-0 text-status-warn" />
          {note}
        </li>
      ))}
    </ul>
  );
}

function PersonRow({ person, dot, active, onOpen, L, ar }: { person: Person; dot: string; active: boolean; onOpen: () => void; L: Say; ar: boolean }) {
  const { last, said } = person;
  // Mosaed's own greeting reads the same for everybody, so it is named rather than quoted.
  const status = said
    ? null
    : person.sent > 0
      ? person.read === null
        ? L('الرسالة اتبعتت', 'Message sent')
        : person.read
          ? L('قرأ الرسالة', 'Read the message')
          : L('لسه ما قرأش الرسالة', 'Has not read it')
      : person.qodo.opened
        ? L(`فتح كودو ${timeOf(person.qodo.first!, ar)}`, `Opened Qodo ${timeOf(person.qodo.first!, ar)}`)
        : person.qodo.opened === false
          ? L('ما فتحش كودو', 'Did not open Qodo')
          : null;
  const at = said?.at ?? last?.at;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active || undefined}
      className={cx('flex w-full items-center gap-3 px-4 py-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-400', active ? 'bg-brand-100 shadow-[inset_3px_0_0] shadow-brand-500 rtl:shadow-[inset_-3px_0_0] rtl:shadow-brand-500' : 'hover:bg-brand-50')}
    >
      <Face id={person.id} name={person.name} size={36} dot={dot} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <bdi className="min-w-0 truncate text-[13px] font-semibold text-ink">{person.name}</bdi>
          {at && <span className="shrink-0 text-[11.5px] tabular-nums text-ink-faint">{timeOf(at, ar)}</span>}
        </span>
        {said ? (
          <span className="mt-0.5 flex items-center gap-1 text-[12.5px] text-ink">
            {said.voice && <Mic size={12} className="shrink-0 text-ink-muted" aria-label={L('رسالة صوتية', 'Voice message')} />}
            <bdi className="truncate">{said.text || L('رسالة', 'A message')}</bdi>
          </span>
        ) : (
          <span className="mt-0.5 block truncate text-[12px] text-ink-muted">{[person.department, status].filter(Boolean).join(' · ')}</span>
        )}
      </span>
    </button>
  );
}

function Conversation({ userId, listed, day, refreshed, onBack, L, ar }: { userId: string; listed?: Person; day: string; refreshed: number; onBack: () => void; L: Say; ar: boolean }) {
  const [period, setPeriod] = useState<Period>('1');
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const who = thread?.person ?? listed;

  useEffect(() => {
    let current = true;
    setThread(null);
    setError('');
    api
      .get<Thread>(`/assistant-conversations/people/${encodeURIComponent(userId)}?day=${day}&days=${period}`)
      .then((next) => current && setThread(next))
      .catch((caught) => current && setError(errorMessage(caught, ar ? 'ar' : 'en')));
    return () => {
      current = false;
    };
  }, [userId, day, period, attempt, refreshed, ar]);

  // A long period opens at its end, where the latest words are.
  useEffect(() => {
    if (thread && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [thread]);

  return (
    <article className="flex h-full min-h-[24rem] flex-col">
      <header className="flex items-center gap-3 border-b border-surface-line px-4 py-2.5 max-sm:px-2">
        <button type="button" className={cx(ICON_BUTTON, 'shrink-0 lg:hidden')} onClick={onBack} aria-label={L('رجوع للموظفين', 'Back to people')}>
          {ar ? <ArrowRight size={18} /> : <ArrowLeft size={18} />}
        </button>
        {who && <Face id={who.id} name={who.name} size={38} className="max-sm:!hidden" />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[14px] font-bold text-ink">
            <bdi>{who?.name ?? '…'}</bdi>
          </h2>
          <p className="truncate text-[12px] text-ink-muted">{[who?.title, who?.department].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="flex shrink-0 rounded-lg bg-surface-sunken p-0.5" role="group" aria-label={L('الفترة', 'Period')}>
          {(
            [
              ['1', L('يوم', 'Day')],
              ['7', L('7 أيام', '7 days')],
              ['30', L('30 يوم', '30 days')],
            ] as [Period, string][]
          ).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)} className={cx('min-h-9 rounded-md px-2.5 text-[12px] font-semibold transition-colors', period === value ? 'bg-brand-500 text-white' : 'text-ink-muted hover:text-ink')}>
              {label}
            </button>
          ))}
        </div>
      </header>

      {thread && <Journey messages={thread.messages.filter((message) => dayOf(message.at) === day)} person={listed} L={L} ar={ar} />}

      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto bg-brand-50 px-4 py-4 sm:px-6" aria-busy={!thread && !error}>
        {error ? (
          <div role="alert" className="py-10 text-center text-[13px] text-status-bad">
            <p>{error}</p>
            <button type="button" className="btn-ghost btn-sm mt-3" onClick={() => setAttempt((value) => value + 1)}>
              {L('جرّب تاني', 'Try again')}
            </button>
          </div>
        ) : !thread ? (
          <div className="flex justify-center py-16">
            <Loader2 size={20} className="animate-spin text-ink-muted" />
          </div>
        ) : (
          <>
            {thread.appStatus === 'error' && <p className="mb-3 text-center text-[12px] text-status-warn">{L('تطبيق مساعد ما ردّش، فكلامه هناك مش ظاهر.', 'The Mosaed app did not answer; what was said there is missing.')}</p>}
            {thread.truncated && <p className="mb-3 text-center text-[12px] text-ink-muted">{L('الرسايل الأقدم مش ظاهرة. اختار فترة أقصر.', 'Older messages are not shown. Pick a shorter period.')}</p>}
            {thread.messages.length === 0 && <EmptyState title={L('مفيش كلام مع مساعد في الفترة دي', 'No conversation in this period')} />}
            <ol>
              {thread.messages.map((message, index) => {
                const before = thread.messages[index - 1];
                const messageDay = dayOf(message.at);
                const newDay = !before || dayOf(before.at) !== messageDay;
                return (
                  <li key={`${message.at}-${index}`} className={newDay ? 'mt-5 first:mt-0' : before.fromPerson === message.fromPerson ? 'mt-2' : 'mt-4'}>
                    {newDay && period !== '1' && <p className="mb-3 text-center text-[12px] font-semibold text-ink-muted">{dayLabel(messageDay, ar)}</p>}
                    <Bubble message={message} L={L} ar={ar} />
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>

      {thread && thread.readers.length > 0 && (
        <details className="group border-t border-surface-line text-[12px] text-ink-muted">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-4 py-2 hover:text-ink [&::-webkit-details-marker]:hidden">
            <Eye size={13} className="shrink-0" />
            {L(`مين اطّلع على المحادثة (${thread.readers.length})`, `Who viewed this (${thread.readers.length})`)}
            <ChevronDown size={13} className="transition-transform group-open:rotate-180" />
          </summary>
          <ul className="max-h-32 space-y-1 overflow-y-auto px-4 pb-2.5">
            {thread.readers.map((reader) => (
              <li key={reader.name + reader.at} className="flex justify-between gap-3">
                <bdi className="truncate">{reader.name}</bdi>
                <span className="shrink-0 tabular-nums">{new Intl.DateTimeFormat(localeOf(ar), { timeZone: ZONE, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(reader.at))}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

/** Where the day's first message from Mosaed got to: sent, read, answered; and whether they opened Qodo. */
function Journey({ messages, person, L, ar }: { messages: Message[]; person?: Person; L: Say; ar: boolean }) {
  const sent = messages.find((message) => message.pushed);
  const answer = sent && messages.find((message) => message.fromPerson && message.at > sent.at);
  const steps: { label: string; detail: string; tone: string; Icon: LucideIcon }[] = [];
  if (sent) {
    steps.push({ label: L('اتبعتت', 'Sent'), detail: timeOf(sent.at, ar), tone: 'bg-brand-100 text-secondary-800', Icon: Send });
    // An answer proves it was read, even where reading is not reported.
    if (sent.read || answer) steps.push({ label: L('اتقرت', 'Read'), detail: '', tone: 'bg-info-100 text-info-800', Icon: CheckCheck });
    else if (sent.read === false) steps.push({ label: L('لسه ما اتقرتش', 'Not read yet'), detail: '', tone: 'bg-danger-100 text-danger-800', Icon: Eye });
    steps.push(answer ? { label: L('رد', 'Answered'), detail: timeOf(answer.at, ar), tone: 'bg-success-100 text-success-800', Icon: MessageCircleReply } : { label: L('لسه ما ردّش', 'No answer yet'), detail: '', tone: 'bg-warning-100 text-warning-800', Icon: Clock });
  }
  const opened = [
    person?.qodo.opened ? L(`فتح كودو ${timeOf(person.qodo.first!, ar)}`, `Opened Qodo ${timeOf(person.qodo.first!, ar)}`) : person?.qodo.opened === false ? L('ما فتحش كودو', 'Did not open Qodo') : null,
    person?.app.opened ? L(`فتح التطبيق ${timeOf(person.app.first!, ar)}`, `Opened the app ${timeOf(person.app.first!, ar)}`) : person?.app.opened === false ? L('ما فتحش التطبيق', 'Did not open the app') : null,
  ].filter(Boolean);
  if (!steps.length && !opened.length) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 border-b border-surface-line px-4 py-2.5 text-[12px]">
      {steps.length > 0 && (
        <ol className="flex flex-wrap items-center gap-y-1" aria-label={L('رسالة مساعد وصلت لفين', 'Where the message got to')}>
          {steps.map((step, index) => (
            <li key={step.label} className="flex items-center">
              {index > 0 && <span aria-hidden className="h-0.5 w-2 bg-neutral-300 sm:w-6" />}
              <span className={cx('flex items-center gap-1 rounded-full px-2 py-1 font-semibold sm:gap-1.5 sm:px-2.5', step.tone)}>
                <step.Icon size={13} aria-hidden />
                {step.label}
                {step.detail && <span className="tabular-nums">{step.detail}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
      {opened.length > 0 && <p className="text-ink-muted">{opened.join(' · ')}</p>}
    </div>
  );
}

function Bubble({ message, L, ar }: { message: Message; L: Say; ar: boolean }) {
  const mine = message.fromPerson;
  const kind = message.checkin === 'morning' ? L('رسالة الصبح', 'Morning message') : message.checkin === 'evening' ? L('رسالة آخر اليوم', 'Evening message') : '';
  const KindIcon = message.checkin === 'morning' ? Sun : Moon;
  return (
    <div className={cx('flex flex-col', mine ? 'items-end' : 'items-start')}>
      <div className={cx('max-w-[min(27rem,90%)] overflow-hidden rounded-2xl px-3.5 py-2.5 text-[13px] leading-[1.65]', mine ? 'rounded-ee-md bg-brand-500 text-white' : 'rounded-es-md border border-brand-200 bg-white text-ink')}>
        <span className="sr-only">{mine ? L('الموظف: ', 'Employee: ') : L('مساعد: ', 'Mosaed: ')}</span>
        {kind && (
          <p className={cx('-mx-3.5 -mt-2.5 mb-2 flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-bold', message.checkin === 'morning' ? 'bg-warning-400 text-warning-900' : 'bg-secondary-700 text-white')}>
            <KindIcon size={13} /> {kind}
          </p>
        )}
        {message.deleted ? (
          <p className="italic opacity-80">{L('رسالة محذوفة', 'Deleted message')}</p>
        ) : (
          <>
            {message.voice && (
              <p className={cx('mb-1 flex items-center gap-1 text-[12px]', mine ? 'text-white' : 'text-ink-muted')}>
                <Mic size={13} /> {L('رسالة صوتية', 'Voice message')}
              </p>
            )}
            {message.text && <MessageText text={message.text} mine={mine} L={L} />}
            {!message.text && message.template && <p className="italic">{templateText(message.template, L)}</p>}
            {message.cards && (
              <div className={cx(message.text && 'mt-2 border-t border-surface-line pt-2')}>
                <MessageText text={message.cards} mine={mine} L={L} />
              </div>
            )}
            {message.files.map((file, index) => (
              <p key={`${file}-${index}`} className="mt-1 flex items-center gap-1.5 break-all text-[12px]">
                <Paperclip size={13} className="shrink-0" /> <bdi>{file}</bdi>
              </p>
            ))}
          </>
        )}
      </div>
      <p className="mt-1 flex items-center gap-1 px-1 text-[11.5px] text-ink-muted">
        <span className="tabular-nums">{timeOf(message.at, ar)}</span>
        <span>· {message.sources.map((source) => L(...SOURCE[source])).join(L(' و', ', '))}</span>
        {message.pushed && message.read !== null && (
          <span className="inline-flex items-center gap-1">
            · {message.read ? <CheckCheck size={13} className="text-brand-500" /> : <Check size={13} />}
            {message.read ? L('اتقرت', 'Read') : L('ما اتقرتش', 'Not read')}
          </span>
        )}
      </p>
    </div>
  );
}

const LONG_LINES = 12;
const LONG_TEXT = 700;
const BULLET = /^\s*[•\-*]\s+(.*)$/;
/** «Task — متأخرة» or «Task (متأخرة)»: Mosaed's two ways of saying where a task stands. */
const TASK_STATE = /^(.+?)\s*(?:[—–-]\s*|\()(متأخرة|متأخر|النهارده|اليوم|overdue|today)\)?\s*\.?$/i;

/** Bold where the text marks it; every other character as it was written. */
const withBold = (line: string): ReactNode[] => line.split(/\*\*(.+?)\*\*/g).map((part, index) => (index % 2 ? <strong key={index}>{part}</strong> : part));
const directionOf = (line: string) => (/[\u0600-\u06FF]/.test(line) ? 'rtl' : /[a-z]/i.test(line) ? 'ltr' : undefined);

/** A message as it reads best: tasks as a list with their state at the end, the rest as short paragraphs. */
function MessageText({ text, mine, L }: { text: string; mine: boolean; L: Say }) {
  const [whole, setWhole] = useState(false);
  const lines = text.trim().split('\n');
  const long = lines.length > LONG_LINES + 2 || text.length > LONG_TEXT + 150;
  let shown = lines;
  if (long && !whole) {
    let size = 0;
    shown = lines.slice(0, LONG_LINES).filter((line, index) => (size += line.length) <= LONG_TEXT || index === 0);
    if (shown[0].length > LONG_TEXT) shown = [`${shown[0].slice(0, LONG_TEXT)}…`];
  }
  const blocks: (string | string[])[] = [];
  for (const line of shown) {
    const item = BULLET.exec(line)?.[1];
    const tail = blocks.at(-1);
    if (item === undefined) blocks.push(line);
    else if (Array.isArray(tail)) tail.push(item);
    else blocks.push([item]);
  }
  return (
    <>
      {blocks.map((block, index) =>
        Array.isArray(block) ? (
          <ul key={index} className={cx('my-1.5 divide-y rounded-lg px-2.5 text-[12.5px]', mine ? 'divide-white/20 bg-white/10' : 'divide-brand-100 bg-brand-50')}>
            {block.map((item, at) => {
              const task = TASK_STATE.exec(item);
              const late = task && /متأخر|overdue/i.test(task[2]);
              return (
                <li key={at} className="flex items-baseline justify-between gap-3 py-1.5">
                  <bdi className="min-w-0 break-words">{withBold(task ? task[1] : item)}</bdi>
                  {task && <span className={cx('shrink-0 rounded-full px-2 text-[11.5px] font-bold', mine ? 'bg-white/20 text-white' : late ? 'bg-danger-100 text-danger-700' : 'bg-info-100 text-info-800')}>{task[2]}</span>}
                </li>
              );
            })}
          </ul>
        ) : block.trim() ? (
          <p key={index} dir={directionOf(block)} className={cx('whitespace-pre-wrap break-words', Array.isArray(blocks[index + 1]) && 'mt-1.5 font-semibold')}>
            {withBold(block)}
          </p>
        ) : (
          <div key={index} className="h-1.5" />
        )
      )}
      {long && (
        <button type="button" aria-expanded={whole} className={cx('mt-1 min-h-8 text-[12px] font-semibold underline-offset-2 hover:underline', mine ? 'text-white' : 'text-brand-600')} onClick={() => setWhole(!whole)}>
          {whole ? L('اعرض أقل', 'Show less') : L('اعرض الرسالة كلها', 'Show the whole message')}
        </button>
      )}
    </>
  );
}
