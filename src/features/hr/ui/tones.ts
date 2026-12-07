/**
 * Colour carries meaning in HR V2 and nothing else.
 *
 *   critical / overdue       red
 *   required / warning       amber
 *   planned / informational  blue (the brand)
 *   success / completed      green
 *
 * Everything that is not one of those is neutral. Text tones are the -700
 * shades so a label on its tinted background still passes AA.
 */

import type { Priority, RequestStatus, Severity, SlaState } from '../types';

export type Tone = 'critical' | 'warning' | 'info' | 'success' | 'neutral';

export const TONE = {
  critical: { text: 'text-danger-700', bg: 'bg-danger-50/90', border: 'border-danger-200', dot: 'bg-danger-500', bar: 'bg-danger-500', ring: 'ring-danger-200' },
  warning: { text: 'text-warning-700', bg: 'bg-warning-50/90', border: 'border-warning-200', dot: 'bg-warning-500', bar: 'bg-warning-500', ring: 'ring-warning-200' },
  info: { text: 'text-brand-700', bg: 'bg-brand-50/90', border: 'border-brand-200', dot: 'bg-brand-500', bar: 'bg-brand-500', ring: 'ring-brand-200' },
  success: { text: 'text-success-700', bg: 'bg-success-50/90', border: 'border-success-200', dot: 'bg-success-500', bar: 'bg-success-500', ring: 'ring-success-200' },
  neutral: { text: 'text-neutral-600', bg: 'bg-neutral-50', border: 'border-neutral-200', dot: 'bg-neutral-400', bar: 'bg-neutral-400', ring: 'ring-neutral-200' },
} as const;

export const PRIORITY_TONE: Record<Priority, Tone> = { critical: 'critical', required: 'warning', planned: 'info' };

export const SEVERITY_TONE: Record<Severity, Tone> = { critical: 'critical', warning: 'warning', info: 'info', success: 'success' };

export const SLA_TONE: Record<SlaState, Tone> = {
  on_track: 'info',
  due_soon: 'warning',
  due_today: 'warning',
  overdue: 'critical',
  paused: 'neutral',
  met: 'success',
  missed: 'critical',
  not_started: 'neutral',
};

export const STATUS_TONE: Record<RequestStatus, Tone> = {
  draft: 'neutral',
  pending_review: 'warning',
  pending_approval: 'warning',
  hiring: 'info',
  on_hold: 'neutral',
  completed: 'success',
  cancelled: 'neutral',
  rejected: 'critical',
};
