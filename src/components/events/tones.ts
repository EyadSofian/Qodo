/**
 * The Events colour system, on the workspace design system
 * (docs/DESIGN_SYSTEM.md): a small set of tones, each a complete bundle of
 * design-system classes, so every component asks for "green" and gets the
 * same green. Flat tints — no gradients, glows or glass.
 *
 * What each colour means is fixed across the module:
 *   blue    primary action, planned, neutral information (Brand Blue)
 *   green   running and healthy
 *   amber   attention, on hold, starting soon
 *   violet  secondary highlight (Brand Dark Blue)
 *   coral   alert, cancelled, full
 *   slate   finished and neutral
 * Departments are told apart by their name; their chip wears Brand Blue so it
 * never competes with a status.
 */

import type { StatusCanonical } from '../../lib/eventsSchedule';

export type Tone = 'blue' | 'green' | 'amber' | 'violet' | 'coral' | 'slate' | 'sky' | 'indigo' | 'pink' | 'orange';

type Bundle = {
  /** Soft chip / block background. */
  soft: string;
  /** Border that goes with `soft`. */
  border: string;
  /** Text on `soft`. */
  text: string;
  /** A status dot or a bar fill. */
  dot: string;
  /** An icon square: the tone's tint with a readable foreground. */
  icon: string;
  /** The surface a large block sits on (white on the design system). */
  wash: string;
  /** Top stripe on a card. */
  stripe: string;
};

export const TONE: Record<Tone, Bundle> = {
  blue: {
    soft: 'bg-brand-50',
    border: 'border-brand-200',
    text: 'text-brand-700',
    dot: 'bg-brand-500',
    icon: 'bg-brand-50 text-brand-600',
    wash: 'bg-white',
    stripe: 'bg-brand-500',
  },
  green: {
    soft: 'bg-success-50',
    border: 'border-success-200',
    text: 'text-success-700',
    dot: 'bg-success-500',
    icon: 'bg-success-50 text-success-700',
    wash: 'bg-white',
    stripe: 'bg-success-500',
  },
  amber: {
    soft: 'bg-warning-50',
    border: 'border-warning-200',
    text: 'text-warning-800',
    dot: 'bg-warning-500',
    icon: 'bg-warning-50 text-warning-700',
    wash: 'bg-white',
    stripe: 'bg-warning-500',
  },
  violet: {
    soft: 'bg-secondary-50',
    border: 'border-secondary-200',
    text: 'text-secondary-700',
    dot: 'bg-secondary-500',
    icon: 'bg-secondary-50 text-secondary-700',
    wash: 'bg-white',
    stripe: 'bg-secondary-500',
  },
  coral: {
    soft: 'bg-danger-50',
    border: 'border-danger-200',
    text: 'text-danger-700',
    dot: 'bg-danger-500',
    icon: 'bg-danger-50 text-danger-600',
    wash: 'bg-white',
    stripe: 'bg-danger-500',
  },
  slate: {
    soft: 'bg-neutral-100',
    border: 'border-neutral-200',
    text: 'text-neutral-700',
    dot: 'bg-neutral-400',
    icon: 'bg-neutral-50 text-neutral-600',
    wash: 'bg-white',
    stripe: 'bg-neutral-400',
  },
  sky: {
    soft: 'bg-info-50',
    border: 'border-info-200',
    text: 'text-info-700',
    dot: 'bg-info-500',
    icon: 'bg-info-50 text-info-700',
    wash: 'bg-white',
    stripe: 'bg-info-500',
  },
  indigo: {
    soft: 'bg-secondary-50',
    border: 'border-secondary-200',
    text: 'text-secondary-700',
    dot: 'bg-secondary-500',
    icon: 'bg-secondary-50 text-secondary-700',
    wash: 'bg-white',
    stripe: 'bg-secondary-500',
  },
  pink: {
    soft: 'bg-accent-50',
    border: 'border-accent-200',
    text: 'text-accent-700',
    dot: 'bg-accent-500',
    icon: 'bg-accent-50 text-accent-700',
    wash: 'bg-white',
    stripe: 'bg-accent-500',
  },
  orange: {
    soft: 'bg-accent-50',
    border: 'border-accent-200',
    text: 'text-accent-700',
    dot: 'bg-accent-500',
    icon: 'bg-accent-50 text-accent-700',
    wash: 'bg-white',
    stripe: 'bg-accent-500',
  },
};

export const STATUS_TONE: Record<StatusCanonical, Tone> = {
  in_progress: 'green',
  planned: 'blue',
  hold: 'amber',
  finished: 'slate',
  canceled: 'coral',
  refused: 'coral',
};

/** Keyed by the canonical department value the backend returns. */
const DEPARTMENT_TONE: Record<string, Tone> = {
  'Arch & Decor': 'blue',
  Mechanical: 'blue',
  Electrical: 'blue',
  Civil: 'blue',
  Development: 'blue',
  English: 'blue',
  Webinar: 'blue',
};

export const departmentTone = (department: string | null): Tone => (department && DEPARTMENT_TONE[department]) || 'slate';

/**
 * How full a course is, as a colour: blue while there is plenty of room, green
 * once it is healthily booked, amber near the top, coral when full.
 */
export function capacityTone(count: number, capacity: number | null): Tone {
  if (!capacity) return 'slate';
  const ratio = count / capacity;
  if (ratio >= 1) return 'coral';
  if (ratio >= 0.8) return 'amber';
  if (ratio >= 0.5) return 'green';
  return 'blue';
}

/** The one panel surface every sheet in the module uses (name kept from the glass era). */
export const GLASS = 'border border-surface-line bg-white shadow-card';
