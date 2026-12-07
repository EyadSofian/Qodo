/**
 * متابعة الفريق — the manager's view of the daily check-in.
 *
 * For one day: what each person planned, what got done, what is moving and
 * how far, and what is stuck and on whom — blockers first, because those are
 * what a manager can act on. People with no check-in are listed with the
 * reason when it is knowable (HR file not linked to their account, or they
 * turned check-ins off), so the gaps can be closed.
 *
 * Admins see everyone (with a department filter); team managers see their own
 * department. The server decides (GET /api/checkins/team).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, CircleDashed, Clock3, Link2Off, Loader2, RefreshCw, Users } from 'lucide-react';
import { ApiError, api, errorMessage } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { Avatar, EmptyState, Segmented } from '../components/ui';
import { cx } from '../lib/utils';

type ItemStatus = 'planned' | 'done' | 'progress' | 'blocked' | 'not_started' | 'dropped';
type Item = {
  id: string;
  title: string;
  kind: 'task' | 'ongoing' | 'meeting' | 'other';
  expected: 'finish' | 'progress';
  status: ItemStatus;
  progress: number | null;
  todayGoal: string | null;
  note: string | null;
  blocker: string | null;
  waitingOn: string | null;
  nextStep: string | null;
  since: string | null;
  unplanned: boolean;
};
type Person = {
  id: string;
  name: string;
  title: string;
  department: string;
  departmentId: string;
  state: string;
  firstPunch: string | null;
  morningAt: string | null;
  eveningAt: string | null;
  summary: string | null;
  items: Item[];
  counts: { done: number; progress: number; blocked: number; open: number };
};
type Missing = { id: string; name: string; title: string; department: string; reason: 'not_linked' | 'no_checkin' | 'opted_out' };
type TeamDay = {
  day: string;
  today: string;
  reach: 'everyone' | 'department';
  department: string | null;
  departments: { id: string; ar: string; en: string }[];
  people: Person[];
  missing: Missing[];
  totals: { people: number; waitingForPlan: number; closed: number; done: number; progress: number; blocked: number; missing: number; notLinked: number };
};
type Filter = 'all' | 'blocked' | 'waiting' | 'closed';

const shiftDay = (day: string, delta: number) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
};

const STATUS: Record<ItemStatus, { ar: string; en: string; tone: string }> = {
  done: { ar: 'خلص', en: 'Done', tone: 'bg-status-goodBg text-status-good' },
  progress: { ar: 'شغال', en: 'In progress', tone: 'bg-status-infoBg text-status-info' },
  blocked: { ar: 'واقف', en: 'Blocked', tone: 'bg-status-badBg text-status-bad' },
  not_started: { ar: 'ما بدأش', en: 'Not started', tone: 'bg-status-warnBg text-status-warn' },
  planned: { ar: 'في الخطة', en: 'Planned', tone: 'bg-surface-sunken text-ink-muted' },
  dropped: { ar: 'اتلغى', en: 'Dropped', tone: 'bg-surface-sunken text-ink-faint line-through' },
};

const STATE: Record<string, { ar: string; en: string; tone: string }> = {
  awaiting_plan: { ar: 'مستني خطته', en: 'Waiting for the plan', tone: 'bg-status-warnBg text-status-warn' },
  morning_failed: { ar: 'رسالة الصبح ما وصلتش', en: 'Morning message failed', tone: 'bg-status-badBg text-status-bad' },
  morning_sending: { ar: 'بيتبعت…', en: 'Sending…', tone: 'bg-surface-sunken text-ink-muted' },
  planned: { ar: 'الخطة متسجّلة', en: 'Plan recorded', tone: 'bg-status-infoBg text-status-info' },
  evening_sending: { ar: 'بيتبعت…', en: 'Sending…', tone: 'bg-surface-sunken text-ink-muted' },
  awaiting_update: { ar: 'مستني تحديث آخر اليوم', en: 'Waiting for the update', tone: 'bg-status-warnBg text-status-warn' },
  closed: { ar: 'اليوم اتقفل', en: 'Day closed', tone: 'bg-status-goodBg text-status-good' },
};

const MISSING: Record<Missing['reason'], { ar: string; en: string; hintAr: string; hintEn: string }> = {
  not_linked: {
    ar: 'ملف الـ HR مش مربوط بحسابه',
    en: 'HR file not linked',
    hintAr: 'المتابعة مش هتوصله لحد ما ملفه في HR يتربط بحسابه (أو يبقى إيميل الشغل في الملف هو إيميل حسابه).',
    hintEn: 'Check-ins cannot reach them until their HR file is linked to their account (or carries their account e-mail).',
  },
  no_checkin: {
    ar: 'مفيش متابعة',
    en: 'No check-in',
    hintAr: 'ما بصمش اليوم ده، أو بصم متأخر عن ساعتين من بدء المتابعة.',
    hintEn: 'No punch that day, or the punch came too late for the morning message.',
  },
  opted_out: { ar: 'قفل المتابعة', en: 'Turned off', hintAr: 'هو اللي طلب يوقف المتابعة اليومية.', hintEn: 'They turned the daily check-in off.' },
};

export function TeamCheckins() {
  const { lang } = useI18n();
  const ar = lang !== 'en';
  const L = (a: string, e: string) => (ar ? a : e);
  const [day, setDay] = useState<string | null>(null);
  const [department, setDepartment] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [data, setData] = useState<TeamDay | null>(null);
  const [error, setError] = useState<{ forbidden: boolean; message: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const dateInput = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const query = new URLSearchParams();
        if (day) query.set('day', day);
        if (department) query.set('department', department);
        const qs = query.toString();
        const next = await api.get<TeamDay>(`/checkins/team${qs ? `?${qs}` : ''}`);
        setData(next);
        setError(null);
        if (!day) setDay(next.day);
      } catch (caught) {
        setError({ forbidden: caught instanceof ApiError && caught.status === 403, message: errorMessage(caught, ar ? 'ar' : 'en') });
      } finally {
        setLoading(false);
      }
    },
    [day, department, ar]
  );

  useEffect(() => {
    load();
  }, [load]);

  // Today moves while you watch: refresh every minute.
  const isToday = Boolean(data && data.day === data.today);
  useEffect(() => {
    if (!isToday) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [isToday, load]);

  const people = useMemo(() => {
    const rows = data?.people ?? [];
    if (filter === 'blocked') return rows.filter((row) => row.counts.blocked > 0);
    if (filter === 'waiting') return rows.filter((row) => ['awaiting_plan', 'morning_failed', 'awaiting_update'].includes(row.state));
    if (filter === 'closed') return rows.filter((row) => row.state === 'closed');
    return rows;
  }, [data, filter]);

  const blockers = useMemo(
    () => (data?.people ?? []).flatMap((row) => row.items.filter((item) => item.status === 'blocked').map((item) => ({ person: row, item }))),
    [data]
  );

  const dayLabel = (value: string) =>
    new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`));

  if (error?.forbidden) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <div className="card">
          <EmptyState
            icon={<Users size={28} />}
            title={L('الشاشة دي للمديرين', 'This screen is for managers')}
            body={L('بتظهر لمديري الفرق والأدمن. متابعتك أنت موجودة في محادثتك مع Qodo Assistant.', 'It is for team managers and admins. Your own check-in lives in your Qodo Assistant chat.')}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-ink">{L('متابعة الفريق', 'Team check-ins')}</h1>
          <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-ink-muted">
            {L(
              'Qodo بيسأل كل واحد عن خطته بعد البصمة بـ 5 دقايق، وآخر اليوم عن اللي حصل. هنا تشوف يوم فريقك: اللي خلص، اللي شغال، واللي واقف وعلى مين.',
              'Qodo asks each person for their plan five minutes after they punch in, and how it went at the end of the day. Here is your team’s day.'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data && data.reach === 'everyone' && (
            <select className="field !w-auto !py-2 text-[13px]" value={department} onChange={(event) => setDepartment(event.target.value)} aria-label={L('القسم', 'Department')}>
              <option value="">{L('كل الأقسام', 'All departments')}</option>
              {data.departments.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {ar ? entry.ar : entry.en}
                </option>
              ))}
            </select>
          )}
          {data && (
            <div className="flex items-center gap-1 rounded-full border border-surface-line bg-white p-1">
              <button type="button" className="btn-quiet !min-h-8 !px-2" onClick={() => setDay(shiftDay(data.day, -1))} aria-label={L('اليوم اللي قبله', 'Previous day')}>
                {ar ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
              </button>
              <button
                type="button"
                className="relative flex items-center gap-1.5 rounded-full px-2 py-1 text-[13px] font-semibold text-ink hover:bg-surface-sunken"
                onClick={() => dateInput.current?.showPicker?.()}
              >
                <CalendarDays size={15} className="text-brand-500" />
                <span>{isToday ? L('النهارده', 'Today') : dayLabel(data.day)}</span>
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
              <button
                type="button"
                className="btn-quiet !min-h-8 !px-2"
                disabled={data.day >= data.today}
                onClick={() => setDay(shiftDay(data.day, 1))}
                aria-label={L('اليوم اللي بعده', 'Next day')}
              >
                {ar ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
              </button>
            </div>
          )}
          <button type="button" className="btn-ghost btn-sm gap-1.5" onClick={() => load()} disabled={loading}>
            {loading ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
            {L('تحديث', 'Refresh')}
          </button>
        </div>
      </header>

      {error && !error.forbidden && <div className="card mb-4 border-status-bad/30 bg-status-badBg px-4 py-3 text-[13px] text-status-bad">{error.message}</div>}

      {!data ? (
        <div className="space-y-3">
          <div className="skeleton h-24 rounded-2xl" />
          <div className="skeleton h-64 rounded-2xl" />
        </div>
      ) : (
        <>
          <section className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5" aria-label={L('ملخص اليوم', 'The day in numbers')}>
            <Stat className="col-span-2 sm:col-span-1" label={L('في المتابعة', 'Checked in')} value={data.totals.people} hint={data.totals.closed ? L(`${data.totals.closed} قفلوا يومهم`, `${data.totals.closed} closed their day`) : undefined} />
            <Stat label={L('بنود خلصت', 'Items done')} value={data.totals.done} tone="good" />
            <Stat label={L('شغالين عليها', 'In progress')} value={data.totals.progress} tone="info" />
            <Stat label={L('واقفة', 'Blocked')} value={data.totals.blocked} tone={data.totals.blocked ? 'bad' : undefined} />
            <Stat label={L('مستنيين ردّهم', 'Waiting for a reply')} value={data.totals.waitingForPlan} tone={data.totals.waitingForPlan ? 'warn' : undefined} />
          </section>

          {blockers.length > 0 && (
            <section className="card mb-4 border-s-[3px] border-s-status-bad p-4" aria-label={L('حاجات واقفة', 'Blockers')}>
              <h2 className="flex items-center gap-2 text-[14px] font-bold text-ink">
                <AlertTriangle size={16} className="text-status-bad" />
                {L('حاجات واقفة ومحتاجة تدخّل', 'Stuck and waiting on someone')}
              </h2>
              <ul className="mt-3 divide-y divide-surface-line">
                {blockers.map(({ person, item }) => (
                  <li key={`${person.id}-${item.id}`} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5">
                    <span className="w-full text-[13px] font-bold text-ink sm:w-auto sm:min-w-[8rem]">{person.name}</span>
                    <span className="min-w-[12rem] flex-1 text-[13px] text-ink">
                      {item.title}
                      {item.blocker && <span className="text-ink-muted"> — {item.blocker}</span>}
                    </span>
                    {item.waitingOn && (
                      <span className="chip bg-status-badBg text-status-bad">
                        {L('مستني', 'Waiting on')}: {item.waitingOn}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <Segmented<Filter>
            className="mb-3"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: L('الكل', 'Everyone'), count: data.people.length },
              { value: 'blocked', label: L('عندهم حاجة واقفة', 'Blocked'), count: data.people.filter((row) => row.counts.blocked > 0).length },
              { value: 'waiting', label: L('مستنيين ردّهم', 'Waiting'), count: data.people.filter((row) => ['awaiting_plan', 'morning_failed', 'awaiting_update'].includes(row.state)).length },
              { value: 'closed', label: L('قفلوا يومهم', 'Day closed'), count: data.totals.closed },
            ]}
          />

          {people.length === 0 ? (
            <div className="card">
              <EmptyState
                icon={<Users size={26} />}
                title={data.people.length ? L('مفيش حد هنا', 'Nobody here') : L('مفيش متابعات في اليوم ده', 'No check-ins on this day')}
                body={
                  data.people.length
                    ? undefined
                    : L('المتابعة بتبدأ بعد بصمة كل واحد بـ 5 دقايق. لو الفريق بصم ومحدش ظاهر، بص على القائمة اللي تحت.', 'Check-ins start five minutes after each punch. If the team punched in and nobody shows, see the list below.')
                }
              />
            </div>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {people.map((person) => (
                <PersonCard key={person.id} person={person} L={L} ar={ar} />
              ))}
            </div>
          )}

          {data.missing.length > 0 && (
            <details className="card mt-4 p-4" open={data.people.length === 0}>
              <summary className="cursor-pointer text-[13.5px] font-bold text-ink">
                {L(`مفيش متابعة لـ ${data.missing.length}`, `No check-in for ${data.missing.length}`)}
                {data.totals.notLinked > 0 && (
                  <span className="ms-2 chip bg-status-warnBg text-status-warn">
                    <Link2Off size={12} /> {L(`${data.totals.notLinked} ملفهم مش مربوط`, `${data.totals.notLinked} not linked`)}
                  </span>
                )}
              </summary>
              {(['not_linked', 'no_checkin', 'opted_out'] as const).map((reason) => {
                const rows = data.missing.filter((row) => row.reason === reason);
                if (!rows.length) return null;
                return (
                  <div key={reason} className="mt-3">
                    <p className="text-[12.5px] font-bold text-ink">
                      {L(MISSING[reason].ar, MISSING[reason].en)} · {rows.length}
                    </p>
                    <p className="mt-0.5 text-[12px] text-ink-muted">{L(MISSING[reason].hintAr, MISSING[reason].hintEn)}</p>
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {rows.map((row) => (
                        <li key={row.id} className="chip bg-surface-sunken text-ink-muted">
                          {row.name}
                          {data.reach === 'everyone' && row.department ? <span className="text-ink-faint">· {row.department}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </details>
          )}
        </>
      )}
    </div>
  );
}

function Stat({ label, value, tone, hint, className }: { label: string; value: number; tone?: 'good' | 'info' | 'bad' | 'warn'; hint?: string; className?: string }) {
  const color = tone === 'good' ? 'text-status-good' : tone === 'info' ? 'text-status-info' : tone === 'bad' ? 'text-status-bad' : tone === 'warn' ? 'text-status-warn' : 'text-ink';
  return (
    <div className={cx('card px-4 py-3', className)}>
      <p className="text-[12px] font-semibold text-ink-muted">{label}</p>
      <p className={cx('mt-0.5 text-2xl font-bold tabular-nums', color)}>{value}</p>
      {hint && <p className="text-[11.5px] text-ink-faint">{hint}</p>}
    </div>
  );
}

function PersonCard({ person, L, ar }: { person: Person; L: (a: string, e: string) => string; ar: boolean }) {
  const state = STATE[person.state] ?? { ar: person.state, en: person.state, tone: 'bg-surface-sunken text-ink-muted' };
  const times = [
    person.firstPunch && `${L('بصم', 'In')} ${person.firstPunch}`,
    person.morningAt && `${L('الصبح', 'Morning')} ${person.morningAt}`,
    person.eveningAt && `${L('آخر اليوم', 'Evening')} ${person.eveningAt}`,
  ].filter(Boolean);
  return (
    <article className={cx('card p-4', person.counts.blocked > 0 && 'border-status-bad/40')}>
      <header className="flex items-start gap-3">
        <Avatar name={person.name} size={38} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-[14px] font-bold text-ink">{person.name}</h3>
            <span className={cx('chip !py-0.5 text-[11px]', state.tone)}>{L(state.ar, state.en)}</span>
          </div>
          <p className="truncate text-[12px] text-ink-muted">{[person.title, person.department].filter(Boolean).join(' · ')}</p>
          {times.length > 0 && (
            <p className="mt-0.5 flex items-center gap-1 text-[11.5px] text-ink-faint">
              <Clock3 size={12} /> <span dir="ltr" className="tabular-nums">{times.join('  ·  ')}</span>
            </p>
          )}
        </div>
      </header>

      {person.items.length === 0 ? (
        <p className="mt-3 rounded-xl bg-surface-sunken px-3 py-2.5 text-[12.5px] text-ink-muted">
          {person.state === 'awaiting_plan' ? L('لسه ما قالش خطته النهارده.', 'Has not shared a plan yet.') : L('مفيش بنود متسجّلة.', 'No items recorded.')}
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {person.items.map((item) => (
            <ItemRow key={item.id} item={item} L={L} ar={ar} />
          ))}
        </ul>
      )}

      {person.summary && (
        <p className="mt-3 border-t border-surface-line pt-2.5 text-[12.5px] leading-relaxed text-ink-muted">
          <CheckCircle2 size={13} className="me-1 inline text-status-good" />
          {person.summary}
        </p>
      )}
    </article>
  );
}

function ItemRow({ item, L, ar }: { item: Item; L: (a: string, e: string) => string; ar: boolean }) {
  const status = STATUS[item.status] ?? STATUS.planned;
  const ongoing = item.kind === 'ongoing' || item.expected === 'progress';
  const sinceLabel = item.since
    ? new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${item.since}T12:00:00Z`))
    : null;
  return (
    <li className="rounded-xl border border-surface-line px-3 py-2.5">
      <div className="flex items-start gap-2">
        <span className={cx('chip mt-0.5 shrink-0 !px-2 !py-0.5 text-[11px]', status.tone)}>{L(status.ar, status.en)}</span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold leading-snug text-ink">
            {item.title}
            {item.unplanned && <span className="ms-1.5 text-[11px] font-normal text-ink-faint">({L('مش في الخطة', 'unplanned')})</span>}
          </p>
          {(ongoing || sinceLabel) && (
            <div className="mt-1.5 flex items-center gap-2">
              {item.progress !== null && (
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuenow={item.progress} aria-valuemin={0} aria-valuemax={100}>
                  <div className={cx('h-full rounded-full', item.status === 'blocked' ? 'bg-status-bad' : 'bg-brand-500')} style={{ width: `${item.progress}%` }} />
                </div>
              )}
              <span className="shrink-0 text-[11.5px] tabular-nums text-ink-muted">
                {item.progress !== null ? `${item.progress}%` : <CircleDashed size={12} className="inline" />}
                {sinceLabel && ` · ${L('من', 'since')} ${sinceLabel}`}
              </span>
            </div>
          )}
          {item.todayGoal && item.status !== 'done' && <p className="mt-1 text-[12px] text-ink-muted">{L('هدف النهارده', 'Today')}: {item.todayGoal}</p>}
          {item.blocker && (
            <p className="mt-1 text-[12px] text-status-bad">
              {L('واقف على', 'Blocked by')}: {item.blocker}
              {item.waitingOn ? ` — ${L('مستني', 'waiting on')} ${item.waitingOn}` : ''}
            </p>
          )}
          {item.nextStep && <p className="mt-1 text-[12px] text-ink-muted">{L('الخطوة الجاية', 'Next')}: {item.nextStep}</p>}
          {item.note && <p className="mt-1 text-[12px] text-ink-faint">{item.note}</p>}
        </div>
      </div>
    </li>
  );
}
