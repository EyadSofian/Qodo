/**
 * The page's one dark surface — title, freshness, sync, and the module's four
 * sections — so the dashboard has an anchor instead of being pale from top to
 * bottom. Compact on purpose: a band, not a hero.
 */

import { AlertCircle, CalendarRange, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { agoLabel, cairoTime, type ScheduleResponse } from '../../lib/eventsSchedule';
import { cx } from '../../lib/utils';
import { Spinner } from '../ui';

export type EventsSection = 'schedule' | 'month' | 'today' | 'analytics' | 'archive';

const SECTIONS: Array<{ key: EventsSection; label: string }> = [
  { key: 'schedule', label: 'الكورسات' },
  { key: 'month', label: 'هذا الشهر' },
  { key: 'today', label: 'النهاردة' },
  { key: 'analytics', label: 'التحليل' },
  { key: 'archive', label: 'الأرشيف' },
];

/** "مباشر من أودو · آخر مزامنة 4:18 م" — or, plainly, that it is not live. */
function Freshness({ schedule, loading }: { schedule: ScheduleResponse | null; loading: boolean }) {
  if (loading || !schedule) return <span className="hidden h-11 w-52 animate-pulse rounded-xl bg-neutral-100 sm:block" aria-hidden />;
  const stale = Boolean(schedule.stale);
  return (
    <div
      role="status"
      className={cx(
        'hidden items-center gap-2.5 rounded-xl border px-3.5 py-2 sm:flex',
        stale ? 'border-warning-200 bg-warning-50' : 'border-surface-line bg-surface-bg'
      )}
    >
      {stale ? (
        <AlertCircle size={17} className="text-warning-700" />
      ) : (
        <span aria-hidden className="relative grid h-2.5 w-2.5 place-items-center">
                    <span className="relative h-2.5 w-2.5 rounded-full bg-success-500" />
        </span>
      )}
      <div className="leading-tight">
        <p className={cx('text-[12.5px] font-bold', stale ? 'text-warning-800' : 'text-ink')}>{stale ? 'آخر مزامنة ناجحة' : 'مباشر من أودو'}</p>
        <p className="text-[11.5px] text-ink-faint">{stale ? agoLabel(schedule.fetchedAt) : `آخر مزامنة ${cairoTime(schedule.fetchedAt)}`}</p>
      </div>
    </div>
  );
}

export function EventsHeader({
  section,
  onSection,
  schedule,
  loading,
  ready,
  syncing,
  onSync,
}: {
  section: EventsSection;
  onSection: (section: EventsSection) => void;
  schedule: ScheduleResponse | null;
  loading: boolean;
  ready: boolean;
  syncing: boolean;
  onSync: () => void;
}) {
  return (
    <header className="relative mb-5 rounded-3xl border border-surface-line bg-white px-5 pt-5 text-ink shadow-card sm:px-7 sm:pt-6">

      <div className="relative flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <p className="text-[12px] font-bold tracking-wide text-brand-600">الإيفينتات</p>
          <h1 className="mt-1 text-[26px] font-extrabold leading-tight text-ink sm:text-[30px]">إيفينتات التدريب</h1>
          <p className="mt-1 text-[14px] text-ink-muted">تابع كل برامج التدريب الشغّالة والجاية — مقروءة مباشرة من أودو.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link to="/events/plan" className="btn-ghost">
            <CalendarRange size={16} /> خطة السنة
          </Link>
          {ready && <Freshness schedule={schedule} loading={loading && !schedule} />}
          <button
            type="button"
            onClick={onSync}
            disabled={!ready || syncing}
            className="inline-flex h-11 items-center gap-2 rounded-full bg-brand-500 px-5 text-[13.5px] font-bold text-white transition hover:bg-brand-600 disabled:opacity-60"
          >
            {syncing ? <Spinner size={15} /> : <RefreshCw size={16} />}
            {syncing ? 'بنزامن…' : 'زامن مع أودو'}
          </button>
        </div>
      </div>

      {ready ? (
        <nav role="tablist" aria-label="أقسام الإيفينتات" className="no-scrollbar relative -mx-5 mt-5 flex gap-1 overflow-x-auto border-t border-surface-line px-3 sm:-mx-7 sm:px-5">
          {SECTIONS.map((item) => {
            const on = item.key === section;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => onSection(item.key)}
                className={cx(
                  'relative shrink-0 px-4 pb-3 pt-2.5 text-[14px] font-bold transition-colors',
                  on ? 'text-brand-600' : 'text-ink-muted hover:text-ink'
                )}
              >
                {item.label}
                {on && <span aria-hidden className="absolute inset-x-3 bottom-0 h-[3px] rounded-t-full bg-brand-500" />}
              </button>
            );
          })}
        </nav>
      ) : (
        <div className="h-5" />
      )}
    </header>
  );
}
