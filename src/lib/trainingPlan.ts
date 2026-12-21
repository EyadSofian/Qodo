/** The yearly plan's types, fetchers and phrasing. The rules live in shared/trainingPlan.js. */

import { api } from './api';

export type PlanStatus = 'existing' | 'proposed' | 'confirm' | 'missing';

export interface PlanCourse {
  name: string;
  code: string | null;
  start: string;
  end: string;
  lectures: number;
  oldStart: string | null;
  oldEnd: string | null;
  unscheduled: boolean;
}

export interface PlanRound {
  id: string;
  series: string;
  family: string;
  status: PlanStatus;
  start: string;
  end: string;
  days: number[];
  time: string | null;
  instructor: string | null;
  gap: number | null;
  registered: number | null;
  expected: number | null;
  note: string | null;
  /** Missing in a plan stored before they existed. */
  remarks?: string[];
  courses: PlanCourse[];
}

export interface PlanHoliday {
  name: string;
  start: string;
  end: string;
  country: string | null;
  closed: boolean;
}

export interface TrainingPlan {
  version: 1;
  year: number;
  dataAsOf: string;
  series: string[];
  rounds: PlanRound[];
  holidays: PlanHoliday[];
  instructors: Array<{ name: string; months: number[]; parallel: number; usual: number }>;
  clashes: Array<{ instructor: string; a: string; b: string; first: string; sessions: number; certain: boolean; note?: string | null }>;
  gaps: Array<{ series: string; runs: number; min: number; max: number; median: number; target: number }>;
  rates?: Array<{ department: string; runs: number; min: number; max: number; rate: number; suggested: number; planned: number; plan: number; expected: number; note: string }>;
  remarks?: Array<{ topic: string; text: string }>;
  notPlanned: string[];
}

export interface PlanResponse {
  plan: TrainingPlan | null;
  revision: number;
  updatedAt: string | null;
  updatedBy: { id: string; name: string | null } | null;
  years: number[];
  canManage: boolean;
}

export const fetchPlan = (year?: string | null) => api.get<PlanResponse>(`/events/plan${year ? `?year=${encodeURIComponent(year)}` : ''}`);
export const publishPlan = (plan: unknown) => api.put<PlanResponse>('/events/plan', plan);
export const rebuildPlan = (year?: number) => api.post<PlanResponse>('/events/plan/rebuild', { year });

export const STATUS_LABEL: Record<PlanStatus, string> = {
  existing: 'موجودة في أودو',
  proposed: 'مقترحة',
  confirm: 'المحاضر محتاج تأكيد',
  missing: 'من غير محاضر',
};

const formatter = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { ...options, timeZone: 'UTC' });
  return (day: string) => format.format(new Date(`${day}T00:00:00Z`));
};
export const dayMonth = formatter({ day: 'numeric', month: 'short' });
export const dayMonthYear = formatter({ day: 'numeric', month: 'short', year: 'numeric' });
export const weekday = formatter({ weekday: 'short' });
export const monthName = (month: number) => formatter({ month: 'long' })(`2027-${String(month).padStart(2, '0')}-01`);

/** Adds the year only where the date is outside the plan's own year. */
export const planDay = (day: string, year: number) => (day.startsWith(String(year)) ? dayMonth(day) : dayMonthYear(day));

const DAYS = ['اتنين', 'تلات', 'أربع', 'خميس', 'جمعة', 'سبت', 'حد'];
/** Python weekdays in the order of the Arabic week, which opens on Saturday. */
export const daysLabel = (days: number[]) =>
  [...days].sort((a, b) => ((a + 2) % 7) - ((b + 2) % 7)).map((d) => DAYS[d]).join(' و');

export const timeLabel = (time: string | null) => {
  if (!time) return '';
  const [hour, minute] = time.split(':').map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'ص' : 'م'}`;
};

export const countLabel = (n: number, one: string, two: string, few: string, many: string) =>
  n === 1 ? one : n === 2 ? two : n % 100 >= 3 && n % 100 <= 10 ? `${n} ${few}` : `${n} ${many}`;
