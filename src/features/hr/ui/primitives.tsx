/**
 * HR V2's primitives, on the workspace design system: white sheets on the
 * Soft Blue Gray page, a white page header with the title in Neutral Dark,
 * Brand Blue for what you act on, and colour only where it carries a status.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { animate, motion, useReducedMotion } from 'framer-motion';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { cx } from '../../../lib/utils';
import { date as formatDate, initialsOf, num, useHRText, workingDays } from '../format';
import { PRIORITY_LABEL, SLA_LABEL, STATUS_LABEL } from '../labels';
import type { Priority, RequestStatus, SlaSnapshot } from '../types';
import { AREA_THEME, areaOf, initialsGradient } from './theme';
import { PRIORITY_TONE, SLA_TONE, STATUS_TONE, TONE, type Tone } from './tones';

export function Card({ children, className, as: Tag = 'section', padded = true }: { children: ReactNode; className?: string; as?: 'section' | 'div' | 'article'; padded?: boolean }) {
  return <Tag className={cx('hr-glass rounded-3xl', padded && 'p-5 sm:p-6', className)}>{children}</Tag>;
}

export interface Face {
  name: string;
  photoUrl?: string | null;
}

/** Overlapping faces — real photos first, colourful initials after. */
export function FaceStack({ faces, size = 34, max = 6, className }: { faces: Face[]; size?: number; max?: number; className?: string }) {
  if (!faces.length) return null;
  const shown = faces.slice(0, max);
  const extra = faces.length - shown.length;
  return (
    <span className={cx('flex items-center', className)} aria-hidden="true">
      {shown.map((face, index) => (
        <PersonAvatar key={`${face.name}-${index}`} name={face.name} photoUrl={face.photoUrl} size={size} className={cx('ring-2 ring-white', index > 0 && '-ms-2.5')} />
      ))}
      {extra > 0 && <span className="-ms-2.5 grid place-items-center rounded-full bg-neutral-100 text-[11px] font-bold text-ink-muted ring-2 ring-white" style={{ width: size, height: size }}>+{extra}</span>}
    </span>
  );
}

/**
 * The page header: a white sheet, the title in Neutral Dark, the area's icon
 * in a Brand Blue chip. `faces` shows the people the page is about; `stats`
 * sits along the bottom as quiet chips.
 */
export function PageHeader({ eyebrow, title, description, actions, faces, stats }: { eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode; faces?: Face[]; stats?: ReactNode }) {
  const { pathname } = useLocation();
  const theme = AREA_THEME[areaOf(pathname)];
  const Icon = theme.icon;
  return (
    <header className="hr-glass relative rounded-3xl px-5 py-5 sm:px-7 sm:py-6">
      <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 max-w-3xl items-start gap-4">
          <span className="hidden h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-500 sm:grid" aria-hidden="true">
            <Icon size={22} strokeWidth={1.9} />
          </span>
          <div className="min-w-0">
            {eyebrow && <p className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-[12px] font-semibold text-brand-600">{eyebrow}</p>}
            <h1 className={cx('text-[24px] font-extrabold leading-tight tracking-tight text-ink sm:text-[28px]', Boolean(eyebrow) && 'mt-2.5')}>{title}</h1>
            {description && <p className="mt-1.5 max-w-2xl text-[13.5px] leading-7 text-ink-muted">{description}</p>}
            {faces && faces.length > 0 && <FaceStack faces={faces} className="mt-4" />}
          </div>
        </div>
        {actions && <div className="relative flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {stats && <div className="relative mt-5 flex flex-wrap gap-2 border-t border-surface-line pt-4">{stats}</div>}
    </header>
  );
}

/** A quiet chip for a header's bottom row. */
export function HeroStat({ label, value, to }: { label: ReactNode; value: ReactNode; to?: string }) {
  const body = (
    <>
      <span className="text-[17px] font-extrabold tabular-nums text-ink">{value}</span>
      <span className="text-[12px] font-semibold text-ink-muted">{label}</span>
    </>
  );
  const className = 'inline-flex items-baseline gap-2 rounded-full border border-surface-line bg-surface-bg px-3.5 py-1.5 transition-colors';
  return to ? <Link to={to} className={cx(className, 'hover:border-brand-200 hover:bg-brand-50')}>{body}</Link> : <span className={className}>{body}</span>;
}

export function SectionTitle({ title, hint, action, id }: { title: ReactNode; hint?: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
      {/* The title keeps 15rem before a wide action drops to its own line. */}
      <div className="flex min-w-0 flex-1 basis-60 items-start gap-2.5">
        <span className="mt-1 h-5 w-1 shrink-0 rounded-full bg-brand-500" aria-hidden="true" />
        <div className="min-w-0">
          <h2 id={id} className="text-[15.5px] font-bold text-ink">{title}</h2>
          {hint && <p className="mt-0.5 text-[12px] leading-5 text-neutral-500">{hint}</p>}
        </div>
      </div>
      {action && <div className="shrink-0 text-[12.5px] font-semibold">{action}</div>}
    </div>
  );
}

/** The icon chip a metric takes by tone: a tint and a readable foreground. */
const TONE_CHIP: Record<Tone, string> = {
  critical: 'bg-danger-50 text-danger-600',
  warning: 'bg-warning-50 text-warning-700',
  info: 'bg-brand-50 text-brand-500',
  success: 'bg-success-50 text-success-700',
  neutral: 'bg-brand-50 text-brand-500',
};

/** A figure that drills into its rows. A metric that cannot be clicked has nowhere to go and says so by not being a link. */
export function Metric({ label, value, hint, to, tone = 'neutral', emphasis = false, onClick, icon: Icon }: { label: ReactNode; value: ReactNode; hint?: ReactNode; to?: string; tone?: Tone; emphasis?: boolean; onClick?: () => void; icon?: LucideIcon }) {
  const body = (
    <>
      <span className="relative flex items-center gap-2 text-[12px] font-semibold text-ink-muted">
        {Icon ? (
          <span className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-full', TONE_CHIP[tone])}>
            <Icon size={15} aria-hidden="true" />
          </span>
        ) : (
          <span className={cx('h-2.5 w-2.5 shrink-0 rounded-full', TONE[tone].dot, tone === 'neutral' && '!bg-brand-500')} aria-hidden="true" />
        )}
        <span className="line-clamp-2 leading-4">{label}</span>
      </span>
      <span className={cx('relative mt-2 block font-extrabold tabular-nums tracking-tight text-ink', emphasis ? 'text-[30px] leading-9' : 'text-[24px] leading-8')}>{value}</span>
      {hint && <span className="relative mt-0.5 block truncate text-[11.5px] text-ink-faint">{hint}</span>}
    </>
  );
  const className = 'hr-glass group relative block min-w-0 overflow-hidden rounded-3xl px-4 py-4 text-start';
  if (to) return <Link to={to} className={cx(className, 'hr-lift')}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cx(className, 'hr-lift w-full')}>{body}</button>;
  return <div className={className}>{body}</div>;
}

export function Badge({ tone = 'neutral', children, dot = false, className }: { tone?: Tone; children: ReactNode; dot?: boolean; className?: string }) {
  return (
    <span className={cx('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold', TONE[tone].bg, TONE[tone].text, TONE[tone].border, className)}>
      {dot && <span className={cx('h-1.5 w-1.5 rounded-full', TONE[tone].dot)} aria-hidden="true" />}
      {children}
    </span>
  );
}

export function PriorityBadge({ priority }: { priority: Priority | null }) {
  const { pick, t } = useHRText();
  if (!priority) return <Badge tone="neutral">{t('بدون أولوية', 'No priority')}</Badge>;
  if (priority === 'critical') {
    return <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-danger-600 px-2.5 py-0.5 text-[11.5px] font-bold text-white"><span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden="true" />{pick(PRIORITY_LABEL.critical)}</span>;
  }
  return <Badge tone={PRIORITY_TONE[priority]} dot>{pick(PRIORITY_LABEL[priority])}</Badge>;
}

export function StatusBadge({ status }: { status: RequestStatus }) {
  const { pick } = useHRText();
  return <Badge tone={STATUS_TONE[status]}>{pick(STATUS_LABEL[status])}</Badge>;
}

/** "Day 11 / 15" and what is left, with a bar that fills as the clock runs. */
export function SlaMeter({ sla, compact = false, source }: { sla: SlaSnapshot; compact?: boolean; source?: string }) {
  const { t, lang, pick } = useHRText();
  const reduce = useReducedMotion();
  if (!sla?.started) return <span className="text-[12px] text-neutral-400">{source === 'odoo' ? t('أضف مدة التوظيف في Odoo لتبدأ المهلة', 'Add a Hiring Period in Odoo to start the deadline') : t('يبدأ بعد الاعتماد', 'Starts at approval')}</span>;
  const tone = SLA_TONE[sla.state];
  const target = sla.targetWorkingDays ?? 0;
  const elapsed = sla.elapsedWorkingDays ?? 0;
  const width = Math.min(100, target ? (elapsed / target) * 100 : 100);
  let status: string;
  if (sla.state === 'overdue') status = t(`متأخرة ${workingDays(sla.overdueWorkingDays ?? 0, 'ar')}`, `${workingDays(sla.overdueWorkingDays ?? 0, 'en')} overdue`);
  else if (sla.state === 'met' || sla.state === 'missed') status = pick(SLA_LABEL[sla.state]);
  else if (sla.state === 'paused') status = pick(SLA_LABEL.paused);
  else if (sla.state === 'due_today') status = pick(SLA_LABEL.due_today);
  else status = t(`متبقٍ ${workingDays(sla.remainingWorkingDays ?? 0, 'ar')}`, `${workingDays(sla.remainingWorkingDays ?? 0, 'en')} left`);
  return (
    <div className={cx('min-w-0', compact ? 'w-full max-w-[11rem]' : 'w-full')}>
      <div className="flex items-baseline justify-between gap-2 text-[12px]">
        <span className="font-bold tabular-nums text-ink">{t(`يوم ${num(elapsed, lang)} / ${num(target, lang)}`, `Day ${num(elapsed, lang)} / ${num(target, lang)}`)}</span>
        <span className={cx('truncate font-semibold', TONE[tone].text)}>{status}</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-neutral-200/70" role="meter" aria-valuemin={0} aria-valuemax={target} aria-valuenow={elapsed} aria-label={t('تقدم الـSLA', 'SLA progress')}>
        <motion.span
          className={cx('block h-full rounded-full', TONE[tone].bar)}
          initial={false}
          animate={{ width: `${width}%` }}
          transition={reduce ? { duration: 0 } : { duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        />
      </div>
      {!compact && sla.startDate && sla.dueDate && (
        <p className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 text-[11px] text-neutral-500">
          <span>{t('البداية', 'Start')} <b className="font-semibold tabular-nums text-neutral-600">{formatDate(sla.startDate, lang)}</b></span>
          <span>{t('الاستحقاق', 'Due')} <b className="font-semibold tabular-nums text-neutral-600">{formatDate(sla.dueDate, lang)}</b></span>
        </p>
      )}
    </div>
  );
}

const failedPhotos = new Set<string>();

/**
 * A real photo when Odoo has one; otherwise initials on a colour of their
 * own, never a grey disc and never a generated face. A URL that 404s is
 * remembered and not asked for again.
 */
export function PersonAvatar({ name, photoUrl, size = 40, className, ring = false }: { name: string; photoUrl?: string | null; size?: number; className?: string; ring?: boolean }) {
  const [failed, setFailed] = useState(() => Boolean(photoUrl && failedPhotos.has(photoUrl)));
  useEffect(() => {
    setFailed(Boolean(photoUrl && failedPhotos.has(photoUrl)));
  }, [photoUrl]);
  const showPhoto = Boolean(photoUrl) && !failed;
  const face = (
    <span
      className={cx('relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full font-bold text-white', !ring && className)}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)), backgroundImage: showPhoto ? undefined : initialsGradient(name), backgroundColor: showPhoto ? '#EEEEEE' : undefined }}
      aria-hidden="true"
    >
      {showPhoto ? (
        <img
          src={photoUrl ?? undefined}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover"
          onError={() => {
            if (photoUrl) failedPhotos.add(photoUrl);
            setFailed(true);
          }}
        />
      ) : (
        <span>{initialsOf(name)}</span>
      )}
    </span>
  );
  if (!ring) return face;
  // A Brand Blue ring around the face.
  return (
    <span className={cx('inline-grid shrink-0 place-items-center rounded-full bg-brand-500 p-[2px]', className)} aria-hidden="true">
      <span className="grid place-items-center rounded-full bg-white p-[2px]">{face}</span>
    </span>
  );
}

/** ● ● ○ — reward progress as filled seats. */
export function ProgressDots({ done, of, label }: { done: number; of: number; label?: string }) {
  const reduce = useReducedMotion();
  return (
    <span className="inline-flex items-center gap-1.5" role="img" aria-label={label ?? `${done} / ${of}`}>
      {Array.from({ length: Math.max(1, of) }, (_, index) => (
        <motion.span
          key={index}
          className={cx('block h-2.5 w-2.5 rounded-full border', index < done ? 'border-transparent bg-brand-500' : 'border-neutral-300 bg-white')}
          initial={false}
          animate={{ scale: index < done ? 1 : 0.9 }}
          transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 28 }}
        />
      ))}
    </span>
  );
}

/** A number that eases to its new value instead of jumping. */
export function AnimatedNumber({ value, digits = 0, suffix = '' }: { value: number | null | undefined; digits?: number; suffix?: string }) {
  const { lang } = useHRText();
  const reduce = useReducedMotion();
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef<number | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    if (value === null || value === undefined || !Number.isFinite(value)) {
      element.textContent = '—';
      previous.current = null;
      return undefined;
    }
    const from = previous.current ?? value;
    previous.current = value;
    if (reduce || from === value) {
      element.textContent = `${num(value, lang, digits)}${suffix}`;
      return undefined;
    }
    const controls = animate(from, value, {
      duration: 0.32,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: (latest) => {
        element.textContent = `${num(latest, lang, digits)}${suffix}`;
      },
    });
    return () => controls.stop();
  }, [value, digits, suffix, lang, reduce]);
  return <span ref={ref} className="tabular-nums">{value === null || value === undefined ? '—' : `${num(value, lang, digits)}${suffix}`}</span>;
}

/** Segmented capacity bar: one cell per allowed job, filled as they are taken. */
export function CapacityBar({ count, limit, tone }: { count: number; limit: number | null; tone: Tone }) {
  if (limit === null) {
    return <span className="text-[12px] font-bold tabular-nums text-ink">{count}</span>;
  }
  const cells = Math.max(limit, count);
  return (
    <span className="flex items-center gap-1" aria-hidden="true">
      {Array.from({ length: cells }, (_, index) => (
        <span
          key={index}
          className={cx(
            'h-2 flex-1 rounded-full transition-colors duration-300',
            index < count ? (index >= limit ? TONE.critical.bar : TONE[tone].bar) : 'bg-neutral-200/80'
          )}
          style={{ minWidth: 8 }}
        />
      ))}
    </span>
  );
}

export function LinkArrow({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="group inline-flex items-center gap-1 text-[12.5px] font-semibold text-brand-500 hover:underline">
      {children}
      <ChevronRight size={14} className="transition-transform duration-200 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5" aria-hidden="true" />
    </Link>
  );
}

export function KeyValue({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11.5px] font-semibold text-neutral-500">{label}</dt>
      <dd className="mt-0.5 break-words text-[13.5px] font-semibold leading-6 text-ink">{value === null || value === undefined || value === '' ? '—' : value}</dd>
    </div>
  );
}
