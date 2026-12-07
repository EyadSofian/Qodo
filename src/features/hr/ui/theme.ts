/**
 * HR's colour system — the workspace design system (docs/DESIGN_SYSTEM.md).
 *
 * Every area wears Brand Blue: an area is told apart by its icon and its
 * name, not by a colour of its own (owner, 2026-12-07: the whole workspace
 * moves to the brand guidelines, nothing colourful). Status colours (red
 * critical, amber warning, blue info, green success) stay semantic on top.
 *
 * Colours are RGB triplets so CSS can mix alpha: `rgb(var(--hr-a1) / 0.2)`.
 * a1 is brand-500 (#0046FF), a2 brand-600 (#0039D9).
 */

import {
  BarChart3,
  BriefcaseBusiness,
  ClipboardList,
  Fingerprint,
  Gauge,
  LayoutDashboard,
  Network,
  Settings2,
  UsersRound,
  WalletCards,
  type LucideIcon,
} from 'lucide-react';

export type Area = 'home' | 'recruitment' | 'people' | 'attendance' | 'personnel' | 'payroll' | 'performance' | 'organization' | 'reports' | 'settings';

export interface AreaTheme {
  /** Gradient start and end, as "r g b". */
  a1: string;
  a2: string;
  icon: LucideIcon;
}

export const AREA_THEME: Record<Area, AreaTheme> = {
  home: { a1: '0 70 255', a2: '0 57 217', icon: LayoutDashboard },
  recruitment: { a1: '0 70 255', a2: '0 57 217', icon: BriefcaseBusiness },
  people: { a1: '0 70 255', a2: '0 57 217', icon: UsersRound },
  attendance: { a1: '0 70 255', a2: '0 57 217', icon: Fingerprint },
  personnel: { a1: '0 70 255', a2: '0 57 217', icon: ClipboardList },
  payroll: { a1: '0 70 255', a2: '0 57 217', icon: WalletCards },
  performance: { a1: '0 70 255', a2: '0 57 217', icon: Gauge },
  organization: { a1: '0 70 255', a2: '0 57 217', icon: Network },
  reports: { a1: '0 70 255', a2: '0 57 217', icon: BarChart3 },
  settings: { a1: '0 70 255', a2: '0 57 217', icon: Settings2 },
};

const AREAS = Object.keys(AREA_THEME) as Area[];

/** The area a path belongs to: `/hr/payroll/...` → payroll, `/hr` → home. */
export function areaOf(pathname: string): Area {
  const segment = pathname.split('/').filter(Boolean)[1] ?? 'home';
  return (AREAS as string[]).includes(segment) ? (segment as Area) : 'home';
}

export const gradient = (theme: AreaTheme, angle = 135) => `linear-gradient(${angle}deg, rgb(${theme.a1}), rgb(${theme.a2}))`;

/**
 * Initials sit on a brand tone picked by a hash of the name, so a person
 * keeps the same disc everywhere they appear. Brand blues and neutrals only;
 * white initials on every one of them pass AA.
 */
const INITIAL_GRADIENTS = [
  ['0 70 255', '0 70 255'],
  ['0 27 183', '0 27 183'],
  ['0 116 212', '0 116 212'],
  ['64 64 64', '64 64 64'],
  ['0 57 217', '0 57 217'],
  ['90 90 90', '90 90 90'],
  ['0 22 143', '0 22 143'],
  ['39 39 39', '39 39 39'],
] as const;

export function nameHash(value: string) {
  let hash = 0;
  for (const char of String(value || '')) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return hash;
}

export function initialsGradient(name: string) {
  const [from, to] = INITIAL_GRADIENTS[nameHash(name) % INITIAL_GRADIENTS.length];
  return `linear-gradient(135deg, rgb(${from}), rgb(${to}))`;
}

/** A soft, stable colour for a label (a department, a leave type). */
export function labelColor(value: string) {
  const [from] = INITIAL_GRADIENTS[nameHash(value) % INITIAL_GRADIENTS.length];
  return from;
}

/** Odoo's 12-colour index (hr.leave.type.color) mapped onto the brand palette. */
export function odooColor(index: number) {
  // neutral, danger, accent, warning, info, secondary, accent-700, success, brand, secondary-400, success-700, brand-700
  const palette = ['114 114 114', '229 72 77', '255 102 0', '224 161 0', '0 144 255', '20 68 255', '179 68 0', '50 183 113', '0 70 255', '63 116 255', '30 122 74', '0 27 183'];
  return palette[Math.abs(Number(index) || 0) % palette.length];
}
