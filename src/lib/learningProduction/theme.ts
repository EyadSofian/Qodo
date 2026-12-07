/**
 * E-Learning Production colours, on the workspace design system
 * (docs/DESIGN_SYSTEM.md): every place and every way of producing a program
 * wears Brand Blue — a place is told apart by its name and icon, not by a
 * colour of its own. Status colours (green done, amber needs a person, red
 * late) stay semantic on top. The map is kept so a place can be given a
 * different brand tone later without touching the screens.
 *
 * Colours are "r g b" triplets so CSS can mix alpha: `rgb(var(--lp-a1) / 0.2)`.
 * a1 is brand-500 (#0046FF), a2 brand-600 (#0039D9).
 */

import type { Scenario } from './runTypes';

export interface LpTheme {
  a1: string;
  a2: string;
}

export type LpArea = 'dashboard' | 'courses' | 'myWork' | 'reviews' | 'reports' | 'templates' | 'newRun' | 'course';

export const AREA_THEME: Record<LpArea, LpTheme> = {
  dashboard: { a1: '0 70 255', a2: '0 57 217' },
  courses: { a1: '0 70 255', a2: '0 57 217' },
  myWork: { a1: '0 70 255', a2: '0 57 217' },
  reviews: { a1: '0 70 255', a2: '0 57 217' },
  reports: { a1: '0 70 255', a2: '0 57 217' },
  templates: { a1: '0 70 255', a2: '0 57 217' },
  newRun: { a1: '0 70 255', a2: '0 57 217' },
  course: { a1: '0 70 255', a2: '0 57 217' },
};

export const SCENARIO_THEME: Record<Scenario, LpTheme> = {
  AI_NEW: { a1: '0 70 255', a2: '0 57 217' },
  EXPERT_NEW: { a1: '0 70 255', a2: '0 57 217' },
  REVAMP: { a1: '0 70 255', a2: '0 57 217' },
  LEGACY: { a1: '0 70 255', a2: '0 57 217' },
};

/** `/learning-production/my-work` → myWork; a course page → course. */
export function areaOf(pathname: string): LpArea {
  const segment = pathname.split('/').filter(Boolean)[1] ?? '';
  if (segment === 'courses') return pathname.split('/').filter(Boolean).length > 2 ? 'course' : 'courses';
  if (segment === 'my-work') return 'myWork';
  if (segment === 'reviews') return 'reviews';
  if (segment === 'reports') return 'reports';
  if (segment === 'templates') return 'templates';
  if (segment === 'runs') return 'newRun';
  if (segment === 'guide') return 'templates';
  return 'dashboard';
}

export const gradient = (theme: LpTheme, angle = 135) => `linear-gradient(${angle}deg, rgb(${theme.a1}), rgb(${theme.a2}))`;
