/**
 * خطة السنة — the planning agent's proposal for the year, as a page to send.
 *
 * Built for a phone first: one column, a month strip under the thumb, and a
 * bottom sheet for the details; wider screens get the same parts side by side.
 * Every filter lives in the address, so "ابعت اللينك" sends exactly the view on
 * screen. Dates change by asking Mosaed, from here or from chat; the page picks
 * the new plan up when the answer ends or when somebody comes back to it.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CalendarDays, CalendarRange, ChevronRight, ListChecks, RefreshCw, Share2, Sparkles, Upload, Users, X } from 'lucide-react';
import { filterRounds, holidaysInMonth, movedCourses, packLanes, roundsByMonth, yearSpan } from '@shared/trainingPlan';
import { PillSelect, SearchField } from '../components/events/EventsFilters';
import { TONE, type Tone } from '../components/events/tones';
import { ASSISTANT_DONE, askAssistant } from '../components/Assistant';
import { EmptyState, Modal, Segmented, Spinner, useToast } from '../components/ui';
import { errorMessage } from '../lib/api';
import {
  STATUS_LABEL,
  countLabel,
  dayMonthYear,
  daysLabel,
  fetchPlan,
  monthName,
  planDay,
  publishPlan,
  rebuildPlan,
  timeLabel,
  weekday,
  type PlanCourse,
  type PlanHoliday,
  type PlanResponse,
  type PlanRound,
  type PlanStatus,
  type TrainingPlan as Plan,
} from '../lib/trainingPlan';
import { cx } from '../lib/utils';

type View = 'months' | 'year' | 'people' | 'review';
/** On a phone the four tabs are words only, so all of them fit without scrolling. */
const TAB_ICON = 'hidden sm:block';
const VIEWS: Array<{ value: View; label: string; icon: JSX.Element }> = [
  { value: 'months', label: 'الشهور', icon: <CalendarDays size={15} className={TAB_ICON} /> },
  { value: 'year', label: 'السنة', icon: <CalendarRange size={15} className={TAB_ICON} /> },
  { value: 'people', label: 'المحاضرين', icon: <Users size={15} className={TAB_ICON} /> },
  { value: 'review', label: 'للمراجعة', icon: <ListChecks size={15} className={TAB_ICON} /> },
];
const STATUS_TONE: Record<PlanStatus, Tone> = { existing: 'slate', proposed: 'blue', confirm: 'amber', missing: 'coral' };
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

const rounds = (n: number) => countLabel(n, 'دورة واحدة', 'دورتين', 'دورات', 'دورة');
const lectures = (n: number) => countLabel(n, 'محاضرة واحدة', 'محاضرتين', 'محاضرات', 'محاضرة');
const daysCount = (n: number) => countLabel(n, 'يوم واحد', 'يومين', 'أيام', 'يوم');

export function TrainingPlan() {
  const { push } = useToast();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<PlanResponse | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const year = params.get('year');

  useEffect(() => {
    let cancelled = false;
    setError('');
    fetchPlan(year)
      .then((result) => !cancelled && setData(result))
      .catch((err) => !cancelled && setError(errorMessage(err, 'ar')));
    return () => {
      cancelled = true;
    };
  }, [year, attempt]);

  // Somebody changed the plan through Mosaed, here or on another screen.
  useEffect(() => {
    const refresh = () => document.visibilityState === 'visible' && setAttempt((n) => n + 1);
    window.addEventListener(ASSISTANT_DONE, refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener(ASSISTANT_DONE, refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  const view = (VIEWS.some((v) => v.value === params.get('view')) ? params.get('view') : 'months') as View;
  const month = MONTHS.includes(Number(params.get('month'))) ? Number(params.get('month')) : 0;
  const series = params.get('series') ?? '';
  const instructor = params.get('instructor') ?? '';
  const q = params.get('q') ?? '';
  const set = (patch: Record<string, string>) =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        for (const [key, value] of Object.entries(patch)) value ? next.set(key, value) : next.delete(key);
        return next;
      },
      { replace: true }
    );

  const plan = data?.plan ?? null;
  const shown = useMemo(() => (plan ? (filterRounds(plan.rounds, { q, series, instructor }) as PlanRound[]) : []), [plan, q, series, instructor]);
  const open = plan?.rounds.find((round) => round.id === params.get('round')) ?? null;
  const openRound = (round: PlanRound) => set({ round: round.id });

  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share && window.matchMedia('(pointer: coarse)').matches) await navigator.share({ title: document.title, url });
      else {
        await navigator.clipboard.writeText(url);
        push('اللينك اتنسخ. اللي هيفتحه هيشوف نفس اللي قدامك.', 'ok');
      }
    } catch (err) {
      // Closing the phone's own share sheet is not a failure.
      if ((err as Error)?.name !== 'AbortError') push('المتصفح منع النسخ. انسخ اللينك من شريط العنوان.', 'bad');
    }
  };

  if (error && !plan) {
    return (
      <Frame>
        <EmptyState
          icon={<AlertTriangle size={28} />}
          title="الخطة ماتحمّلتش"
          body={error}
          action={
            <button type="button" className="btn-primary" onClick={() => setAttempt((n) => n + 1)}>
              جرّب تاني
            </button>
          }
        />
      </Frame>
    );
  }
  if (!data) {
    return (
      <Frame>
        <div className="skeleton h-[420px] rounded-2xl" aria-busy="true" />
      </Frame>
    );
  }
  const uploaded = (result: PlanResponse) => {
    setData(result);
    // A plan for another year than the one in the address must not be hidden by it.
    set({ year: String(result.plan?.year ?? ''), round: '' });
  };
  if (!plan) {
    return (
      <Frame>
        <EmptyState
          icon={<CalendarRange size={28} />}
          title={year ? `مفيش خطة منشورة لسنة ${year}` : 'لسه مفيش خطة منشورة'}
          body={data.canManage ? 'احسبها من بيانات أودو الحالية. بتاخد أقل من دقيقة.' : 'هتظهر هنا أول ما فريق العمليات ينشرها.'}
          action={
            data.canManage ? (
              <div className="flex flex-wrap justify-center gap-2">
                <RebuildButton year={Number(year) || undefined} onDone={uploaded} />
                <UploadButton onDone={uploaded} quiet />
              </div>
            ) : undefined
          }
        />
      </Frame>
    );
  }

  const filtered = Boolean(q || series || instructor);
  const review = plan.clashes.length + plan.rounds.filter((r) => r.status === 'confirm' || r.status === 'missing').length + movedCourses(plan.rounds).length;

  return (
    <Frame>
      <header className="card mb-3 p-4 pt-2 sm:mb-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <Link to="/events" className="inline-flex min-h-[32px] items-center gap-1 text-[12.5px] font-bold text-brand-600">
              <ChevronRight size={14} /> الإيفينتات
            </Link>
            <h1 className="text-[24px] font-extrabold leading-tight text-ink sm:text-[30px]">خطة الدورات {plan.year}</h1>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-muted">
              اقتراح لسه ماتعتمدش، والدورات المقترحة مش موجودة في أودو. البيانات لحد {dayMonthYear(plan.dataAsOf)}.
            </p>
          </div>
          <div className="flex w-full gap-2 sm:w-auto">
            <button type="button" className="btn-primary flex-1 whitespace-nowrap max-sm:px-3 sm:flex-none" onClick={share}>
              <Share2 size={16} /> ابعت اللينك
            </button>
            <button type="button" aria-label="اطلب من مساعد" className="btn-ghost flex-1 whitespace-nowrap max-sm:px-3 sm:flex-none" onClick={() => askAssistant('بخصوص خطة الدورات: ')}>
              <Sparkles size={16} /> <span className="hidden sm:inline">اطلب من</span> مساعد
            </button>
            {data.canManage && <RebuildButton year={plan.year} onDone={uploaded} quiet />}
          </div>
        </div>
        <Summary plan={plan} />
      </header>

      <div className="mb-3 space-y-2 sm:mb-4">
        <Segmented
          value={view}
          onChange={(next) => set({ view: next === 'months' ? '' : next })}
          options={VIEWS.map((v) => (v.value === 'review' ? { ...v, count: review } : v))}
          className="[&>button]:min-h-[44px] [&>button]:grow [&>button]:justify-center max-sm:[&>button]:px-2"
        />
        {(view === 'months' || view === 'year') && (
          <div className="flex flex-col gap-2 lg:flex-row">
            <SearchField value={q} onChange={(value) => set({ q: value })} />
            <div className="grid grid-cols-2 gap-2 lg:flex [&_select]:w-full [&_select]:max-w-none">
              <PillSelect label="كل التخصصات" value={series} onChange={(value) => set({ series: value })} options={plan.series.map((s) => ({ value: s, label: s }))} />
              <PillSelect
                label="كل المحاضرين"
                value={instructor}
                onChange={(value) => set({ instructor: value })}
                options={[...new Set(plan.rounds.flatMap((r) => r.instructor ?? []))].sort().map((name) => ({ value: name, label: name }))}
              />
            </div>
          </div>
        )}
        {filtered && (view === 'months' || view === 'year') && (
          <button type="button" className="btn-quiet btn-sm !min-h-[44px]" onClick={() => set({ q: '', series: '', instructor: '' })}>
            <X size={14} /> {rounds(shown.length)} من {plan.rounds.length} — شيل الفلاتر
          </button>
        )}
      </div>

      {view === 'months' && <Months plan={plan} shown={shown} month={month} onMonth={(m) => set({ month: m ? String(m) : '' })} onOpen={openRound} />}
      {view === 'year' && <Year plan={plan} shown={shown} onOpen={openRound} />}
      {view === 'people' && <People plan={plan} onPick={(name) => set({ view: '', month: '', q: '', series: '', instructor: name })} />}
      {view === 'review' && <Review plan={plan} onOpen={openRound} />}

      <Modal open={open !== null} onClose={() => set({ round: '' })} title={open ? <bdi>{open.series}</bdi> : ''} width="md">
        {open && <Details round={open} plan={plan} />}
        {open && (
          <button
            type="button"
            className="btn-primary mt-4 w-full"
            onClick={() => {
              set({ round: '' });
              askAssistant(`${open.id} (${open.series}): `);
            }}
          >
            <Sparkles size={16} /> عدّلها مع مساعد
          </button>
        )}
      </Modal>
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div dir="rtl" className="mx-auto w-full max-w-[1280px] px-3 py-3 sm:px-6 sm:py-6">
      {children}
    </div>
  );
}

/** Computes the plan again from Odoo as it is now; the changes people asked for stay. */
function RebuildButton({ year, onDone, quiet = false }: { year?: number; onDone: (result: PlanResponse) => void; quiet?: boolean }) {
  const { push } = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      onDone(await rebuildPlan(year));
      push('الخطة اتحسبت من بيانات أودو دلوقتي.', 'ok');
    } catch (err) {
      push(errorMessage(err, 'ar'), 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" disabled={busy} onClick={() => void run()} className={cx(quiet ? 'btn-ghost max-sm:w-11 max-sm:px-0' : 'btn-primary')}>
      {busy ? <Spinner size={15} /> : <RefreshCw size={16} />} <span className={cx(quiet && 'sr-only sm:not-sr-only')}>{quiet ? 'حدّث من أودو' : 'احسب الخطة من أودو'}</span>
    </button>
  );
}

function UploadButton({ onDone, quiet = false }: { onDone: (result: PlanResponse) => void; quiet?: boolean }) {
  const { push } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const read = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const result = await publishPlan(JSON.parse(await file.text()));
      onDone(result);
      push(`خطة ${result.plan?.year} اتنشرت.`, 'ok');
    } catch (err) {
      push(err instanceof SyntaxError ? 'ده مش ملف خطة. اختار ملف ‎.json اللي طلع من وكيل التخطيط.' : errorMessage(err, 'ar'), 'bad');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <>
      <input ref={input} type="file" accept="application/json,.json" className="hidden" onChange={(event) => void read(event.target.files?.[0])} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className={cx(quiet ? 'btn-ghost max-sm:w-11 max-sm:px-0' : 'btn-primary')}>
        {busy ? <Spinner size={15} /> : <Upload size={16} />} <span className={cx(quiet && 'sr-only sm:not-sr-only')}>{quiet ? 'ارفع نسخة' : 'ارفع الخطة'}</span>
      </button>
    </>
  );
}

function Summary({ plan }: { plan: Plan }) {
  const fresh = plan.rounds.filter((r) => r.status !== 'existing');
  const items = [
    { value: fresh.length, label: 'دورة مقترحة' },
    { value: fresh.reduce((sum, r) => sum + r.courses.length, 0), label: 'إيفنت هيتعمل' },
    { value: plan.rounds.length - fresh.length, label: 'دورة في أودو' },
    { value: plan.clashes.filter((c) => c.certain).length, label: 'تعارض مؤكد' },
  ];
  return (
    <dl className="mt-3 grid grid-cols-4 gap-x-2 border-t border-surface-line pt-3 sm:mt-4 sm:gap-x-4 sm:pt-4">
      {items.map((item) => (
        <div key={item.label} className="flex flex-col-reverse justify-end">
          <dt className="text-[11.5px] leading-snug text-ink-muted sm:text-[12.5px]">{item.label}</dt>
          <dd className="text-[22px] font-extrabold leading-tight tabular-nums text-ink">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ── الشهور ──────────────────────────────────────────────────────── */

function Months({ plan, shown, month, onMonth, onOpen }: { plan: Plan; shown: PlanRound[]; month: number; onMonth: (month: number) => void; onOpen: (round: PlanRound) => void }) {
  const buckets = useMemo(() => roundsByMonth(shown, plan.year) as PlanRound[][], [shown, plan.year]);
  const strip = useRef<HTMLDivElement>(null);
  // A link to October must not open with October's chip off-screen.
  useEffect(() => {
    const box = strip.current;
    const chip = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (box && chip) box.scrollBy({ left: chip.getBoundingClientRect().left + chip.offsetWidth / 2 - (box.getBoundingClientRect().left + box.clientWidth / 2) });
  }, [month]);

  const months = month ? [month] : MONTHS.filter((m) => buckets[m - 1].length);
  return (
    <>
      <div ref={strip} role="group" aria-label="الشهر" className="no-scrollbar -mx-3 mb-3 flex gap-1.5 overflow-x-auto px-3 py-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {[0, ...MONTHS].map((m) => {
          const on = m === month;
          return (
            <button
              key={m}
              type="button"
              aria-pressed={on}
              onClick={() => onMonth(m)}
              className={cx(
                'flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[13.5px] font-bold transition-colors',
                on ? 'border-brand-500 bg-brand-500 text-white' : 'border-surface-line bg-white text-ink-muted hover:border-brand-300'
              )}
            >
              {m ? monthName(m) : 'السنة كلها'}
              <span className={cx('text-[12px] tabular-nums', on ? 'text-white' : 'text-ink-faint')}>{m ? buckets[m - 1].length : shown.length}</span>
            </button>
          );
        })}
      </div>

      {months.length === 0 && <EmptyState title="مفيش دورات بالفلاتر دي" body="غيّر البحث أو شيل الفلاتر." />}
      <div className="space-y-6">
        {months.map((m) => (
          <section key={m} aria-labelledby={`month-${m}`}>
            <div className="mb-2 flex items-baseline justify-between gap-3 px-1">
              <h2 id={`month-${m}`} className="text-[17px] font-extrabold text-ink">
                {monthName(m)}
              </h2>
              <p className="text-[12.5px] text-ink-muted">{buckets[m - 1].length ? `${rounds(buckets[m - 1].length)} ${m === 1 && buckets[0].some((r) => r.start < `${plan.year}-01-01`) ? 'بتبدأ أو شغّالة من قبلها' : 'بتبدأ'}` : ''}</p>
            </div>
            <Holidays holidays={holidaysInMonth(plan.holidays, plan.year, m) as PlanHoliday[]} year={plan.year} />
            {buckets[m - 1].length ? (
              <ul className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
                {buckets[m - 1].map((round) => (
                  <li key={round.id}>
                    <RoundCard round={round} year={plan.year} onOpen={onOpen} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="card px-4 py-6 text-center text-[13.5px] text-ink-muted">مفيش دورات بتبدأ في {monthName(m)}.</p>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

function Holidays({ holidays, year }: { holidays: PlanHoliday[]; year: number }) {
  if (!holidays.length) return null;
  // Eid is one holiday to the reader even when two countries give it different days.
  const merged = new Map<string, { name: string; start: string; end: string; countries: string[]; closed: boolean }>();
  for (const h of holidays) {
    const row = merged.get(h.name) ?? { name: h.name, start: h.start, end: h.end, countries: [], closed: h.closed };
    row.start = h.start < row.start ? h.start : row.start;
    row.end = h.end > row.end ? h.end : row.end;
    row.closed ||= h.closed;
    if (h.country) row.countries.push(h.country === 'SA' ? 'السعودية' : 'مصر');
    merged.set(h.name, row);
  }
  return (
    <ul className="mb-2 flex flex-wrap gap-1.5">
      {[...merged.values()].map((h) => (
        <li key={h.name} className={cx('chip', h.closed ? 'bg-status-warnBg text-status-warn' : 'border border-surface-line bg-white text-ink-muted')}>
          {h.name}
          <span className="font-normal">
            {planDay(h.start, year)}
            {h.end !== h.start && ` – ${planDay(h.end, year)}`}
            {h.countries.length === 1 && ` · ${h.countries[0]}`}
            {h.closed && ' · مفيش محاضرات'}
          </span>
        </li>
      ))}
    </ul>
  );
}

function StatusTag({ status }: { status: PlanStatus }) {
  const tone = TONE[STATUS_TONE[status]];
  return <span className={cx('chip shrink-0 !px-2 !py-0.5 !text-[11.5px]', tone.soft, tone.text)}>{STATUS_LABEL[status]}</span>;
}

const Range = ({ start, end, year }: { start: string; end: string; year: number }) => (
  <span className="whitespace-nowrap">
    {planDay(start, year)} <span className="text-ink-faint">←</span> {planDay(end, year)}
  </span>
);

function RoundCard({ round, year, onOpen }: { round: PlanRound; year: number; onOpen: (round: PlanRound) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(round)}
      className="card flex h-full w-full gap-3 p-3 text-start transition-colors hover:border-brand-300 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100"
    >
      <span className="flex w-14 shrink-0 flex-col items-center justify-center self-stretch rounded-xl bg-surface-bg py-2">
        <span className="text-[11.5px] text-ink-muted">{weekday(round.start)}</span>
        <span className="text-[22px] font-extrabold leading-none tabular-nums text-ink">{Number(round.start.slice(8))}</span>
        <span className="mt-0.5 text-[11.5px] text-ink-muted">{monthName(Number(round.start.slice(5, 7)))}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <bdi className="text-[14.5px] font-bold leading-snug text-ink">{round.series}</bdi>
          <StatusTag status={round.status} />
        </span>
        <bdi className="mt-1 block truncate text-right text-[13px] text-ink-muted">{round.instructor ?? 'لسه من غير محاضر'}</bdi>
        <span className="mt-1 block text-[12.5px] text-ink-muted">
          {daysLabel(round.days)}
          {round.time && ` · ${timeLabel(round.time)}`} · لحد {planDay(round.end, year)}
        </span>
      </span>
    </button>
  );
}

/* ── التفاصيل ────────────────────────────────────────────────────── */

function Details({ round, plan }: { round: PlanRound; plan: Plan }) {
  const facts: Array<[string, React.ReactNode]> = [
    ['المحاضر', <bdi key="i">{round.instructor ?? 'لسه من غير محاضر'}</bdi>],
    ['المدة', <Range key="r" start={round.start} end={round.end} year={plan.year} />],
    ['المواعيد', `${daysLabel(round.days)}${round.time ? ` · ${timeLabel(round.time)}` : ''}`],
  ];
  if (round.gap !== null) facts.push(['من بداية الدورة اللي قبلها', daysCount(round.gap)]);
  if (round.registered !== null) facts.push(['المسجّلين', round.registered]);
  if (round.expected !== null) facts.push(['المتوقع يسجّلوا', `حوالي ${round.expected}`]);
  return (
    // The sheet is a portal outside the page's own direction.
    <div dir="rtl" className="pb-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <StatusTag status={round.status} />
        <bdi className="text-[12.5px] font-semibold text-ink-faint">{round.id}</bdi>
      </div>
      <dl className="divide-y divide-surface-line rounded-xl border border-surface-line">
        {facts.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 px-3.5 py-2.5 text-[13.5px]">
            <dt className="shrink-0 text-ink-muted">{label}</dt>
            <dd className="text-end font-semibold text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      {round.note && <p className="mt-3 rounded-xl bg-status-warnBg px-3.5 py-2.5 text-[13px] leading-relaxed text-status-warn">{round.note}</p>}
      {Boolean(round.remarks?.length) && (
        <div className="mt-3 rounded-xl bg-surface-sunken px-3.5 py-2.5 text-[13px] leading-relaxed text-ink">
          <h3 className="mb-0.5 font-bold text-ink">ملاحظات</h3>
          {round.remarks!.map((remark) => (
            <p key={remark} dir="auto">{remark}</p>
          ))}
        </div>
      )}
      <h3 className="mb-1 mt-5 text-[14px] font-bold text-ink">{round.courses.length === 1 ? 'الكورس' : `${countLabel(round.courses.length, '', 'كورسين', 'كورسات', 'كورس')} ورا بعض`}</h3>
      <ol className="divide-y divide-surface-line">
        {round.courses.map((course, i) => (
          <li key={`${course.code ?? course.name}-${i}`} className="py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <bdi className="text-[13.5px] font-semibold text-ink">{course.name}</bdi>
              <span className="shrink-0 text-[12px] text-ink-faint">{lectures(course.lectures)}</span>
            </div>
            <p className="mt-0.5 text-[12.5px] text-ink-muted">
              <Range start={course.start} end={course.end} year={plan.year} />
              {course.code && (
                <>
                  {' · '}
                  <bdi>{course.code}</bdi>
                </>
              )}
            </p>
            <OldDates course={course} year={plan.year} />
          </li>
        ))}
      </ol>
    </div>
  );
}

function OldDates({ course, year }: { course: PlanCourse; year: number }) {
  if (course.unscheduled) return <p className="mt-0.5 text-[12.5px] text-status-warn">في أودو دلوقتي: من غير محاضرات</p>;
  if (!course.oldStart || !course.oldEnd || (course.oldStart === course.start && course.oldEnd === course.end)) return null;
  return (
    <p className="mt-0.5 text-[12.5px] text-status-warn">
      في أودو دلوقتي: <Range start={course.oldStart} end={course.oldEnd} year={year} />
    </p>
  );
}

/* ── السنة ───────────────────────────────────────────────────────── */

function Year({ plan, shown, onOpen }: { plan: Plan; shown: PlanRound[]; onOpen: (round: PlanRound) => void }) {
  const rows = plan.series.map((name) => ({ name, lanes: packLanes(shown.filter((r) => r.series === name)) as PlanRound[][] })).filter((row) => row.lanes.length);
  if (!rows.length) return <EmptyState title="مفيش دورات بالفلاتر دي" body="غيّر البحث أو شيل الفلاتر." />;
  const closed = plan.holidays.filter((h) => h.closed);
  return (
    <div className="card px-3 py-3 sm:px-5">
      <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-muted">
        {(['proposed', 'existing', 'confirm', 'missing'] as PlanStatus[])
          .filter((status) => shown.some((r) => r.status === status))
          .map((status) => (
            <span key={status} className="inline-flex items-center gap-1.5">
              <span aria-hidden className={cx('h-2.5 w-2.5 rounded-sm', TONE[STATUS_TONE[status]].dot)} /> {STATUS_LABEL[status]}
            </span>
          ))}
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-sm bg-warning-100" /> إجازة من غير محاضرات
        </span>
      </div>
      <div className="lg:grid lg:grid-cols-[190px_1fr]">
        <span className="hidden lg:block" />
        <div aria-hidden className="grid grid-cols-12 border-b border-surface-line pb-1 text-center text-[11.5px] tabular-nums text-ink-muted">
          {MONTHS.map((m) => (
            <span key={m}>
              <span className="lg:hidden">{m}</span>
              <span className="hidden lg:inline">{monthName(m)}</span>
            </span>
          ))}
        </div>
      </div>
      {rows.map((row) => (
        <section key={row.name} className="border-b border-surface-line py-2 last:border-0 lg:grid lg:grid-cols-[190px_1fr] lg:items-center">
          <h2 className="mb-1 text-[13px] font-bold text-ink lg:mb-0">
            <bdi>{row.name}</bdi>
          </h2>
          <div className="relative space-y-1">
            <div aria-hidden className="absolute inset-0 grid grid-cols-12">
              {MONTHS.map((m) => (
                <span key={m} className="border-s border-surface-line first:border-0" />
              ))}
            </div>
            {closed.map((h) => {
              const at = yearSpan(h.start, h.end, plan.year);
              return <span key={`${h.name}${h.country}`} aria-hidden className="absolute inset-y-0 !mt-0 bg-warning-100" style={{ insetInlineStart: `${at.offset}%`, width: `${at.width}%` }} />;
            })}
            {row.lanes.map((lane, i) => (
              <div key={i} className="relative h-8">
                {lane.map((round) => {
                  const at = yearSpan(round.start, round.end, plan.year);
                  const label = `${round.series}، ${STATUS_LABEL[round.status]}، من ${dayMonthYear(round.start)} لحد ${dayMonthYear(round.end)}، ${round.instructor ?? 'من غير محاضر'}`;
                  return (
                    <button
                      key={round.id}
                      type="button"
                      title={label}
                      aria-label={label}
                      onClick={() => onOpen(round)}
                      className={cx(
                        'absolute inset-y-0.5 flex items-center justify-center overflow-hidden rounded border border-white text-[11px] font-bold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-700',
                        TONE[STATUS_TONE[round.status]].dot,
                        round.status === 'proposed' ? 'text-white' : 'text-ink'
                      )}
                      style={{ insetInlineStart: `${at.offset}%`, width: `${at.width}%` }}
                    >
                      {/* The start day, where the bar is wide enough to carry it. */}
                      {at.width > 6 && round.start >= `${plan.year}-01-01` && (
                        <bdi>
                          {Number(round.start.slice(8))}/{Number(round.start.slice(5, 7))}
                        </bdi>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/* ── المحاضرين ───────────────────────────────────────────────────── */

function People({ plan, onPick }: { plan: Plan; onPick: (name: string) => void }) {
  const top = Math.max(1, ...plan.instructors.flatMap((p) => p.months));
  return (
    <>
      <p className="mb-3 px-1 text-[13px] leading-relaxed text-ink-muted">
        عدد المحاضرات في كل شهر. الخطة ماشية على نفس نمط آخر 12 شهر: مفيش محاضر بيشيل باقات في نفس الوقت أكتر من المعتاد.
      </p>
      <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {plan.instructors.map((person) => {
          const total = person.months.reduce((a, b) => a + b, 0);
          const hasRounds = plan.rounds.some((r) => r.instructor === person.name);
          return (
            <li key={person.name} className="card p-3.5">
              <div className="flex items-start justify-between gap-3">
                <bdi className="text-[14.5px] font-bold leading-snug text-ink">{person.name}</bdi>
                <span className="shrink-0 text-[13px] font-bold tabular-nums text-ink">{lectures(total)}</span>
              </div>
              <ol className="mt-3 grid grid-cols-12 gap-0.5" aria-label={`محاضرات ${person.name} بالشهر`}>
                {person.months.map((n, i) => (
                  <li key={i} className="text-center" title={`${monthName(i + 1)}: ${lectures(n)}`}>
                    <span className="flex h-16 flex-col items-center justify-end">
                      <span className="text-[11px] tabular-nums text-ink-muted">{n || ''}</span>
                      <span aria-hidden className="w-full max-w-[24px] rounded-t bg-brand-500" style={{ height: `${(n / top) * 46}px` }} />
                    </span>
                    <span className="block border-t border-surface-line pt-0.5 text-[11px] tabular-nums text-ink-faint">{i + 1}</span>
                  </li>
                ))}
              </ol>
              <div className="mt-2 flex items-center justify-between gap-2">
                <p className="text-[12.5px] text-ink-muted">
                  أقصى باقات في نفس الوقت: <b className="text-ink">{person.parallel}</b> · المعتاد لحد {person.usual}
                </p>
                {hasRounds && (
                  <button type="button" className="btn-quiet -me-2 shrink-0 !px-3 !text-[13px] !text-brand-600" onClick={() => onPick(person.name)}>
                    دوراته <ArrowLeft size={14} />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/* ── للمراجعة ────────────────────────────────────────────────────── */

function Review({ plan, onOpen }: { plan: Plan; onOpen: (round: PlanRound) => void }) {
  const people = plan.rounds.filter((r) => r.status === 'confirm' || r.status === 'missing');
  const moved = movedCourses(plan.rounds) as Array<{ round: PlanRound; course: PlanCourse }>;
  const byCode = new Map(plan.rounds.flatMap((r) => [[r.id, r] as const, ...r.courses.flatMap((c) => (c.code ? [[c.code, r] as const] : []))]));
  const names = (code: string) => byCode.get(code)?.series;
  return (
    <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
      <Panel title="محاضرين محتاجين تأكيد" count={people.length} empty="كل الدورات ليها محاضر.">
        {people.map((round) => (
          <Row key={round.id} onClick={() => onOpen(round)}>
            <bdi className="text-right font-semibold text-ink">{round.series}</bdi>
            <span className="text-ink-muted">
              <bdi>{round.instructor ?? 'لسه من غير محاضر'}</bdi> · تبدأ {planDay(round.start, plan.year)}
            </span>
            {round.note && <Note>{round.note}</Note>}
          </Row>
        ))}
      </Panel>
      <Panel title="تعارض محاضر" count={plan.clashes.length} empty="مفيش تعارضات.">
        {plan.clashes.map((clash) => (
          <Row key={`${clash.a}-${clash.b}`} onClick={byCode.has(clash.a) ? () => onOpen(byCode.get(clash.a)!) : undefined}>
            <span className="flex flex-wrap items-center justify-between gap-2">
              <bdi className="font-semibold text-ink">{clash.instructor}</bdi>
              <span className={cx('chip !px-2 !py-0.5 !text-[11.5px]', clash.certain ? 'bg-status-badBg text-status-bad' : 'bg-status-warnBg text-status-warn')}>
                {clash.certain ? 'مؤكد' : 'محتمل'}
              </span>
            </span>
            {[clash.a, clash.b].map((code) => (
              <span key={code} className="text-ink-muted">
                <bdi>{code}</bdi>
                {names(code) && (
                  <>
                    {' · '}
                    <bdi>{names(code)}</bdi>
                  </>
                )}
              </span>
            ))}
            <span className="text-ink-muted">
              {lectures(clash.sessions)}، أولها {planDay(clash.first, plan.year)}
            </span>
            {clash.note && <Note>{clash.note}</Note>}
          </Row>
        ))}
        {plan.clashes.some((c) => !c.certain) && (
          <li className="px-4 py-3 text-[12.5px] leading-relaxed text-ink-muted">«محتمل»: مدة المحاضرة مش مسجّلة في أودو، فاتحسبت 3 ساعات.</li>
        )}
      </Panel>
      <Panel title="مواعيد في أودو مقترح تتغيّر" count={moved.length} empty="مفيش مواعيد هتتغيّر.">
        {moved.map(({ round, course }) => (
          <Row key={course.code ?? course.name} onClick={() => onOpen(round)}>
            <span className="flex items-baseline justify-between gap-2">
              <bdi className="font-semibold text-ink">{course.name}</bdi>
              <bdi className="shrink-0 text-[12px] text-ink-faint">{course.code}</bdi>
            </span>
            <span className="text-ink-muted">
              الجديد: <Range start={course.start} end={course.end} year={plan.year} />
            </span>
            <OldDates course={course} year={plan.year} />
          </Row>
        ))}
      </Panel>
      <Panel title="الفترة بين كل دورة واللي بعدها" count={plan.gaps.length} empty="مفيش بيانات.">
        {plan.gaps.map((gap) => (
          <li key={gap.series} className="px-4 py-3 text-[13px]">
            <span className="flex items-baseline justify-between gap-2">
              <bdi className="font-semibold text-ink">{gap.series}</bdi>
              <span className="shrink-0 font-bold text-ink">الخطة: {daysCount(gap.target)}</span>
            </span>
            <span className="mt-0.5 block text-[12.5px] text-ink-muted">
              في {plan.year - 1}: من {gap.min} لـ {daysCount(gap.max)}، والوسط {gap.median}
            </span>
          </li>
        ))}
        {plan.notPlanned.length > 0 && (
          <li className="px-4 py-3 text-[12.5px] leading-relaxed text-ink-muted">
            من غير دورات جديدة عشان تاريخها قليل: <bdi>{plan.notPlanned.join('، ')}</bdi>
          </li>
        )}
      </Panel>
      {Boolean(plan.rates?.length) && (
        <Panel title="كل كام شهر دورة: الخطة وشيت العمليات" count={plan.rates!.length} empty="">
          {plan.rates!.map((row) => (
            <Row key={row.department}>
              <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                <bdi className="font-semibold text-ink">{row.department}</bdi>
                <span className="font-bold text-ink">الخطة {row.plan} · الشيت {row.suggested}</span>
              </span>
              <span className="text-ink-muted">بيسجّل حوالي {row.rate} عميل في الشهر</span>
              <Note>{row.note}</Note>
            </Row>
          ))}
        </Panel>
      )}
      {Boolean(plan.remarks?.length) && (
        <Panel title="قرارات الخطة" count={plan.remarks!.length} empty="">
          {plan.remarks!.map((row) => (
            <Row key={row.topic}>
              <bdi className="font-semibold text-ink">{row.topic}</bdi>
              <span className="text-ink-muted">{row.text}</span>
            </Row>
          ))}
        </Panel>
      )}
    </div>
  );
}

/** What the plan decided or suggests, beside the thing it is about. */
const Note = ({ children }: { children: React.ReactNode }) => <span className="mt-1 rounded-lg bg-surface-sunken px-2.5 py-1.5 text-[12.5px] text-ink">{children}</span>;

function Panel({ title, count, empty, children }: { title: string; count: number; empty: string; children: React.ReactNode }) {
  return (
    <section className="card overflow-hidden">
      <h2 className="flex items-center justify-between border-b border-surface-line px-4 py-3 text-[14.5px] font-bold text-ink">
        {title} <span className="tabular-nums text-ink-faint">{count}</span>
      </h2>
      {count ? <ul className="divide-y divide-surface-line">{children}</ul> : <p className="px-4 py-5 text-[13px] text-ink-muted">{empty}</p>}
    </section>
  );
}

function Row({ onClick, children }: { onClick?: () => void; children: React.ReactNode }) {
  const body = 'flex w-full flex-col gap-0.5 px-4 py-3 text-start text-[13px] leading-relaxed';
  return (
    <li>
      {onClick ? (
        <button type="button" onClick={onClick} className={cx(body, 'transition-colors hover:bg-surface-sunken')}>
          {children}
        </button>
      ) : (
        <div className={body}>{children}</div>
      )}
    </li>
  );
}
