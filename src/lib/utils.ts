import type { Lang, StringKey } from './i18n';
import type { TaskPriority } from './types';

type T = (key: StringKey, vars?: Record<string, string | number>) => string;

export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ');
}

export function initials(name: string) {
  const words = name.trim().split(/\s+/).slice(0, 2);
  return words.map((w) => [...w][0] ?? '').join('') || '؟';
}

/**
 * File sizes, in the units people actually recognise. Always Latin digits with
 * an isolated direction — «2.4 MB» inside Arabic must not have its number and
 * unit swapped by the bidi algorithm.
 */
export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(kb / 1024 < 10 ? 1 : 0)} MB`;
}

/** Score → chip colours. One ramp, used by the card, the table and the review. */
export function scoreTone(score: number) {
  if (score >= 90) return 'bg-status-okBg text-status-ok';
  if (score >= 75) return 'bg-status-infoBg text-brand-600';
  if (score >= 60) return 'bg-status-warnBg text-accent-600';
  return 'bg-status-badBg text-status-bad';
}

export function scoreTextTone(score: number) {
  if (score >= 90) return 'text-status-ok';
  if (score >= 75) return 'text-brand-600';
  if (score >= 60) return 'text-accent-600';
  return 'text-status-bad';
}

/**
 * Relative time. `Intl.RelativeTimeFormat` would do this, but its Arabic output
 * ("قبل ٣ أيام") reads more formally than the rest of the interface, so the
 * common buckets come from the string table instead.
 */
export function timeAgo(iso: string | null | undefined, t: T) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return t('time.now');
  if (minutes < 60) return t('time.minutes', { n: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t('time.hours', { n: hours });
  const days = Math.round(hours / 24);
  if (days === 1) return t('time.yesterday');
  if (days < 30) return t('time.days', { n: days });
  const months = Math.round(days / 30);
  if (months < 12) return t('time.months', { n: months });
  return t('time.years', { n: Math.round(months / 12) });
}

/**
 * The other direction. `timeAgo` subtracts from now, so a future timestamp
 * lands in its "less than a minute" bucket and an invite that lasts a fortnight
 * reads "just now" — which is how this was found.
 */
export function timeUntil(iso: string | null | undefined, t: T, lang: Lang) {
  if (!iso) return '';
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return '';
  const minutes = Math.round((target - Date.now()) / 60000);
  if (minutes <= 0) return t('time.expired');
  if (minutes < 60) return t('time.inMinutes', { n: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t('time.inHours', { n: hours });
  const days = Math.round(hours / 24);
  if (days === 1) return t('time.tomorrow');
  if (days <= 30) return t('time.inDays', { n: days });
  // Past a month a countdown stops meaning anything — give the date.
  return formatDate(iso, lang);
}

export function formatDate(value: string | null | undefined, lang: Lang) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'ar-EG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** Days until a due date — negative once it's late. Compared date-only. */
export function daysUntil(dueDate: string | null) {
  if (!dueDate) return null;
  const due = new Date(`${dueDate}T00:00:00`);
  if (Number.isNaN(due.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

export type DueTone = 'bad' | 'warn' | 'info' | 'ok' | 'muted';

/**
 * The live countdown to a deadline — only ever right for a task still being
 * worked on. Once the work is handed in, the deadline stops being a countdown
 * and becomes a verdict on a delivery that already happened, which is
 * `timingChips` in `taskTiming.ts`, not this.
 */
/** The colour a live deadline carries, without the words that go with it. */
export function toneForDays(days: number): DueTone {
  if (days < 0) return 'bad';
  if (days <= 1) return 'warn';
  if (days <= 7) return 'info';
  return 'muted';
}

export function dueLabel(
  dueDate: string | null,
  t: T,
  lang: Lang
): { text: string; tone: DueTone } | null {
  const days = daysUntil(dueDate);
  if (days === null) return null;
  if (days === -1) return { text: t('tasks.overdueOne'), tone: 'bad' };
  if (days === -2) return { text: t('tasks.overdueTwo'), tone: 'bad' };
  if (days < -1) return { text: t('tasks.overdueMany', { n: Math.abs(days) }), tone: 'bad' };
  if (days === 0) return { text: t('tasks.dueToday'), tone: 'warn' };
  if (days === 1) return { text: t('tasks.dueTomorrow'), tone: 'warn' };
  if (days === 2) return { text: t('tasks.dueInTwo'), tone: 'info' };
  if (days <= 7) return { text: t('tasks.dueInDays', { n: days }), tone: 'info' };
  return { text: formatDate(dueDate, lang), tone: 'muted' };
}

export const DUE_TONE_CLASS: Record<DueTone, string> = {
  bad: 'text-status-bad',
  warn: 'text-accent-600',
  info: 'text-brand-600',
  ok: 'text-status-ok',
  muted: 'text-ink-faint',
};

export const DUE_CHIP_CLASS: Record<DueTone, string> = {
  bad: 'bg-status-badBg text-status-bad',
  warn: 'bg-status-warnBg text-accent-600',
  info: 'bg-status-infoBg text-brand-600',
  ok: 'bg-status-okBg text-status-ok',
  muted: 'bg-surface-sunken text-ink-muted',
};

export const PRIORITY_META: Record<
  TaskPriority,
  { key: StringKey; className: string; rank: number }
> = {
  urgent: { key: 'priority.urgent', className: 'bg-status-badBg text-status-bad', rank: 0 },
  high: { key: 'priority.high', className: 'bg-accent-50 text-accent-600', rank: 1 },
  normal: { key: 'priority.normal', className: 'bg-neutral-100 text-neutral-600', rank: 2 },
  low: { key: 'priority.low', className: 'bg-neutral-50 text-neutral-500', rank: 3 },
};

export const PRIORITY_ORDER: TaskPriority[] = ['urgent', 'high', 'normal', 'low'];

/** Readable text colour for a coloured chip — WCAG-ish luminance split. */
/**
 * The brand tones initials are drawn on (docs/DESIGN_SYSTEM.md): Brand Blue,
 * Brand Dark Blue, Info and the dark neutrals — white initials pass AA on all
 * of them. Records carry their own `avatarColor`, often from older palettes;
 * the screen ignores it and picks a tone from the name, so a person keeps the
 * same disc everywhere and no avatar brings a colour the brand doesn't have.
 */
const AVATAR_TONES = ['#0046FF', '#001BB7', '#0074D4', '#404040', '#0039D9', '#5A5A5A', '#00168F', '#272727'];

export function avatarTone(name: string) {
  let hash = 0;
  for (const char of String(name || '')) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

export function readableOn(hex: string) {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#FFFFFF';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
  const channel = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  return luminance > 0.45 ? '#272727' : '#FFFFFF';
}

/** The same hue, darker — `factor` is how much of each channel survives. */
export function shadeHex(hex: string, factor: number) {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const channel = (i: number) =>
    Math.round(parseInt(clean.slice(i, i + 2), 16) * factor)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

export function hexWithAlpha(hex: string, alpha: number) {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const value = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `#${clean}${value}`;
}
