/**
 * محادثات مساعد — administrators only.
 *
 * For one day: who Mosaed wrote to, who answered and what they said, and who
 * opened Qodo or the app. Picking a person opens the conversation itself, from
 * every place it happened (Qodo, the app, Telegram, the panel) in one line of
 * time. The server decides who may look and logs each look
 * (server/agent/conversations.js).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, CalendarDays, ChevronLeft, ChevronRight, Eye, Loader2, MessagesSquare, Mic, Paperclip, RefreshCw, Search } from 'lucide-react';
import { ApiError, api, errorMessage } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { Avatar, EmptyState, Segmented } from '../components/ui';
import { cx } from '../lib/utils';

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
type Filter = 'all' | 'waiting' | 'replied' | 'absent';
type Period = '1' | '7' | '30';
type Say = (a: string, e: string) => string;

const ZONE = 'Africa/Cairo';
const shiftDay = (day: string, delta: number) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
};
const dayOf = (at: string) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(at));
const timeOf = (at: string, ar: boolean) => new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' }).format(new Date(at));
const dayLabel = (day: string, ar: boolean) =>
  new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));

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
      absent: (person) => person.qodo.opened === false,
    }),
    []
  );
  const people = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (data?.people ?? []).filter((person) => matches[filter](person) && (!needle || `${person.name} ${person.title} ${person.department}`.toLowerCase().includes(needle)));
  }, [data, filter, matches, query]);
  const countOf = (key: Filter) => (data?.people ?? []).filter(matches[key]).length;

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

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-5 sm:px-6">
      <header className={cx('mb-4 flex flex-wrap items-end justify-between gap-3', selected && 'max-lg:hidden')}>
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-ink">{L('محادثات مساعد', 'Mosaed conversations')}</h1>
          <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-ink-muted">
            {L('مساعد كلّم مين، ومين رد وقال إيه، ومين فتح كودو. فتح أي محادثة بيتسجّل باسمك.', 'Who Mosaed wrote to, who answered and what they said, and who opened Qodo. Opening a conversation is logged under your name.')}
          </p>
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-2">
            <select className="field !w-auto !py-2 text-[13px]" value={department} onChange={(event) => setDepartment(event.target.value)} aria-label={L('القسم', 'Department')}>
              <option value="">{L('كل الأقسام', 'All departments')}</option>
              {data.departments.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {ar ? entry.ar : entry.en}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1 rounded-full border border-surface-line bg-white p-1">
              <button type="button" className="btn-quiet !min-h-8 !px-2" onClick={() => setDay(shiftDay(data.day, -1))} aria-label={L('اليوم اللي قبله', 'Previous day')}>
                {ar ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
              </button>
              <button type="button" className="relative flex items-center gap-1.5 rounded-full px-2 py-1 text-[13px] font-semibold text-ink hover:bg-surface-sunken" onClick={() => dateInput.current?.showPicker?.()}>
                <CalendarDays size={15} className="text-brand-500" />
                <span>{isToday ? L('النهارده', 'Today') : dayLabel(data.day, ar)}</span>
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
              <button type="button" className="btn-quiet !min-h-8 !px-2" disabled={data.day >= data.today} onClick={() => setDay(shiftDay(data.day, 1))} aria-label={L('اليوم اللي بعده', 'Next day')}>
                {ar ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
              </button>
            </div>
            <button type="button" className="btn-ghost btn-sm gap-1.5" onClick={() => void load()} disabled={loading}>
              {loading ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
              {L('تحديث', 'Refresh')}
            </button>
          </div>
        )}
      </header>

      {error && <p role="alert" className="card mb-4 border-status-bad/30 bg-status-badBg px-4 py-3 text-[13px] text-status-bad">{error.message}</p>}

      {!data ? (
        !error && (
          <div className="space-y-3">
            <div className="skeleton h-24 rounded-2xl" />
            <div className="skeleton h-96 rounded-2xl" />
          </div>
        )
      ) : (
        <>
          <div className={cx(selected && 'max-lg:hidden')}>
            <Notes data={data} L={L} ar={ar} />
            <section className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5" aria-label={L('ملخص اليوم', 'The day in numbers')}>
              <Stat className="col-span-2 sm:col-span-1" label={L('مساعد بعت لهم', 'Mosaed wrote to')} value={data.totals.sent} hint={L(`من ${data.totals.people} موظف`, `of ${data.totals.people} people`)} />
              <Stat label={L('ردّوا', 'Answered')} value={data.totals.replied} tone="text-status-good" />
              <Stat label={L('ما ردّوش', 'No answer')} value={data.totals.waiting} tone={data.totals.waiting ? 'text-status-warn' : undefined} />
              <Stat label={L('فتحوا كودو', 'Opened Qodo')} value={data.totals.openedQodo} hint={data.totals.openedQodo === null ? L('مش متسجّل لليوم ده', 'Not recorded that day') : undefined} />
              <Stat label={L('فتحوا التطبيق', 'Opened the app')} value={data.totals.openedApp} hint={data.totals.openedApp === null ? L('مش متسجّل لليوم ده', 'Not recorded that day') : undefined} />
            </section>
          </div>

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,25rem)_minmax(0,1fr)]">
            <section className={cx('min-w-0', selected && 'max-lg:hidden')} aria-label={L('الموظفين', 'People')}>
              <label className="relative mb-2.5 block">
                <Search size={15} className="pointer-events-none absolute inset-y-0 start-3 my-auto text-ink-faint" />
                <input type="search" className="field !ps-9 text-[13px]" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={L('دوّر باسم أو قسم', 'Search a name or department')} aria-label={L('دوّر باسم أو قسم', 'Search a name or department')} />
              </label>
              <Segmented<Filter>
                className="mb-2.5"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: L('الكل', 'All'), count: countOf('all') },
                  { value: 'waiting', label: L('ما ردّوش', 'No answer'), count: countOf('waiting') },
                  { value: 'replied', label: L('ردّوا', 'Answered'), count: countOf('replied') },
                  { value: 'absent', label: L('ما فتحوش كودو', 'Not in Qodo'), count: countOf('absent') },
                ]}
              />
              {people.length === 0 ? (
                <div className="card">
                  <EmptyState icon={<MessagesSquare size={24} />} title={L('مفيش حد هنا', 'Nobody here')} />
                </div>
              ) : (
                <ul className="card divide-y divide-surface-line overflow-y-auto lg:max-h-[calc(100dvh-13rem)]">
                  {people.map((person) => (
                    <li key={person.id}>
                      <PersonRow person={person} active={person.id === selected} onOpen={() => open(person.id)} L={L} ar={ar} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className={cx('min-w-0', !selected && 'max-lg:hidden')} aria-label={L('المحادثة', 'Conversation')}>
              {selected ? (
                <Conversation key={`${selected}-${data.day}`} userId={selected} day={data.day} onBack={() => open(null)} L={L} ar={ar} />
              ) : (
                <div className="card py-10">
                  <EmptyState icon={<MessagesSquare size={26} />} title={L('اختار موظف', 'Pick a person')} body={L('هتشوف كلامه مع مساعد بالترتيب.', 'Their conversation with Mosaed opens here.')} />
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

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
    <ul className="card mb-4 space-y-1.5 px-4 py-3 text-[12.5px] leading-relaxed text-ink-muted">
      {notes.map((note) => (
        <li key={note} className="flex items-start gap-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-status-warn" />
          {note}
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value, tone, hint, className }: { label: string; value: number | null; tone?: string; hint?: string; className?: string }) {
  return (
    <div className={cx('card px-4 py-3', className)}>
      <p className="text-[12px] font-semibold text-ink-muted">{label}</p>
      <p className={cx('mt-0.5 text-2xl font-bold tabular-nums', tone ?? 'text-ink')}>{value ?? '—'}</p>
      {hint && <p className="text-[11.5px] text-ink-muted">{hint}</p>}
    </div>
  );
}

function PersonRow({ person, active, onOpen, L, ar }: { person: Person; active: boolean; onOpen: () => void; L: Say; ar: boolean }) {
  const state = person.replied
    ? { text: L('رد', 'Answered'), tone: 'bg-status-goodBg text-status-good' }
    : person.sent > 0
      ? { text: person.read ? L('قرأ وما ردّش', 'Read, no answer') : L('ما ردّش', 'No answer'), tone: 'bg-status-warnBg text-status-warn' }
      : person.wrote > 0
        ? { text: L('هو اللي كلّم مساعد', 'Wrote first'), tone: 'bg-status-infoBg text-status-info' }
        : null;
  const facts = [
    person.morningAt && L(`الصبح ${timeOf(person.morningAt, ar)}`, `Morning ${timeOf(person.morningAt, ar)}`),
    person.eveningAt && L(`آخر اليوم ${timeOf(person.eveningAt, ar)}`, `Evening ${timeOf(person.eveningAt, ar)}`),
    person.qodo.opened ? L(`فتح كودو ${timeOf(person.qodo.first!, ar)}`, `Opened Qodo ${timeOf(person.qodo.first!, ar)}`) : person.qodo.opened === false ? L('ما فتحش كودو', 'Did not open Qodo') : null,
    person.app.opened && L(`فتح التطبيق ${timeOf(person.app.first!, ar)}`, `Opened the app ${timeOf(person.app.first!, ar)}`),
  ].filter(Boolean);
  const last = person.last;
  return (
    <button type="button" onClick={onOpen} aria-current={active || undefined} className={cx('flex w-full items-start gap-3 px-3.5 py-3 text-start transition-colors hover:bg-surface-sunken', active && 'bg-brand-50')}>
      <Avatar name={person.name} size={38} />
      <span className="min-w-0 flex-1">
        <span className="flex items-start justify-between gap-2">
          <span className="min-w-0 truncate text-[13.5px] font-bold text-ink">{person.name}</span>
          {state && <span className={cx('chip shrink-0 !py-0.5 text-[11px]', state.tone)}>{state.text}</span>}
        </span>
        {person.department && <span className="block truncate text-[12px] text-ink-muted">{person.department}</span>}
        <span className="mt-1 block truncate text-[12.5px] text-ink">
          {last ? (
            <>
              <span className="text-ink-muted">{last.fromPerson ? '' : L('مساعد: ', 'Mosaed: ')}</span>
              <span dir="auto">{last.deleted ? L('رسالة محذوفة', 'Deleted message') : last.text || templateText(last.template, L)}</span>
            </>
          ) : (
            <span className="text-ink-muted">{L('مفيش كلام في اليوم ده', 'Nothing said that day')}</span>
          )}
        </span>
        {facts.length > 0 && <span className="mt-1 block text-[11.5px] leading-relaxed text-ink-muted">{facts.join(' · ')}</span>}
      </span>
    </button>
  );
}

function Conversation({ userId, day, onBack, L, ar }: { userId: string; day: string; onBack: () => void; L: Say; ar: boolean }) {
  const [period, setPeriod] = useState<Period>('1');
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);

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
  }, [userId, day, period, attempt, ar]);

  // A long period opens at its end, where the latest words are.
  useEffect(() => {
    if (thread && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [thread]);

  return (
    <article className="card flex min-h-[20rem] flex-col overflow-hidden lg:h-[calc(100dvh-7rem)]">
      <header className="flex flex-wrap items-center gap-3 border-b border-surface-line px-4 py-3">
        <button type="button" className="btn-quiet !min-h-10 !px-2 lg:hidden" onClick={onBack} aria-label={L('رجوع للموظفين', 'Back to people')}>
          {ar ? <ArrowRight size={18} /> : <ArrowLeft size={18} />}
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-bold text-ink">{thread?.person.name ?? '…'}</h2>
          <p className="truncate text-[12px] text-ink-muted">{[thread?.person.title, thread?.person.department].filter(Boolean).join(' · ')}</p>
        </div>
        <Segmented<Period>
          value={period}
          onChange={setPeriod}
          options={[
            { value: '1', label: L('اليوم', 'Day') },
            { value: '7', label: L('٧ أيام', '7 days') },
            { value: '30', label: L('٣٠ يوم', '30 days') },
          ]}
        />
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-surface-sunken px-3 py-4 sm:px-5" aria-busy={!thread && !error}>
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
            {thread.messages.length === 0 && <EmptyState icon={<MessagesSquare size={24} />} title={L('مفيش كلام مع مساعد في الفترة دي', 'No conversation in this period')} />}
            <ol className="space-y-2.5">
              {thread.messages.map((message, index) => {
                const messageDay = dayOf(message.at);
                const newDay = index === 0 || dayOf(thread.messages[index - 1].at) !== messageDay;
                return (
                  <li key={`${message.at}-${index}`}>
                    {newDay && <p className="py-2 text-center text-[12px] font-semibold text-ink-muted">{dayLabel(messageDay, ar)}</p>}
                    <Bubble message={message} L={L} ar={ar} />
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>

      {thread && thread.readers.length > 0 && (
        <footer className="flex items-start gap-2 border-t border-surface-line px-4 py-2.5 text-[12px] leading-relaxed text-ink-muted">
          <Eye size={14} className="mt-0.5 shrink-0" />
          <span>
            {L('اطّلع عليها: ', 'Viewed by: ')}
            {thread.readers.map((reader) => `${reader.name} (${new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', { timeZone: ZONE, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(reader.at))})`).join(ar ? '، ' : ', ')}
          </span>
        </footer>
      )}
    </article>
  );
}

function Bubble({ message, L, ar }: { message: Message; L: Say; ar: boolean }) {
  const words = message.text.replace(/\*\*(.+?)\*\*/g, '$1');
  const details = [
    timeOf(message.at, ar),
    message.sources.map((source) => L(...SOURCE[source])).join(L(' و', ', ')),
    message.checkin === 'morning' && L('رسالة الصبح', 'Morning message'),
    message.checkin === 'evening' && L('رسالة آخر اليوم', 'Evening message'),
    message.pushed && message.read !== null && (message.read ? L('اتقرت', 'Read') : L('لسه ما اتقرتش', 'Not read')),
  ].filter(Boolean);
  return (
    <div className={cx('flex flex-col', message.fromPerson ? 'items-end' : 'items-start')}>
      <div className={cx('max-w-[min(36rem,88%)] rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-relaxed', message.fromPerson ? 'bg-brand-500 text-white' : 'border border-surface-line bg-white text-ink')}>
        <span className="sr-only">{message.fromPerson ? L('الموظف: ', 'Employee: ') : L('مساعد: ', 'Mosaed: ')}</span>
        {message.deleted ? (
          <p className="italic opacity-80">{L('رسالة محذوفة', 'Deleted message')}</p>
        ) : (
          <>
            {message.voice && <Mic size={14} className="me-1.5 inline" aria-label={L('رسالة صوتية', 'Voice message')} />}
            {words && <span dir="auto" className="block whitespace-pre-wrap break-words">{words}</span>}
            {!words && message.template && <p className="italic">{templateText(message.template, L)}</p>}
            {message.cards && <p dir="auto" className="mt-2 whitespace-pre-wrap break-words border-t border-surface-line pt-2 text-[12.5px]">{message.cards}</p>}
            {message.files.map((file, index) => (
              <p key={`${file}-${index}`} className="mt-1 flex items-center gap-1.5 break-all text-[12.5px]">
                <Paperclip size={13} className="shrink-0" /> <span dir="auto">{file}</span>
              </p>
            ))}
          </>
        )}
      </div>
      <p className="mt-1 px-1 text-[11.5px] text-ink-muted">{details.join(' · ')}</p>
    </div>
  );
}
