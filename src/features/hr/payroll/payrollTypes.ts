export type Amounts = {
  gross: number | null;
  absence: number | null;
  lateness: number | null;
  /** Statements approved before 2026-12 rules do not carry the fields below. */
  missingPunch?: number | null;
  shortHours?: number | null;
  overtime?: number | null;
  overtimeCapped?: boolean;
  /** Worked rest days, paid at the daily rate. */
  restWork?: number | null;
  /** السلف. */
  advance?: number;
  medical?: number;
  social?: number;
  addition: number;
  administrative: number;
  net: number | null;
};
export type DayAdjustment = {
  first?: string;
  last?: string;
  waive: boolean;
  reason: string;
  at?: string;
};
export type PayrollDay = {
  date: string;
  status: string;
  reason: string | null;
  lateMinutes: number | null;
  deductionDays: number | null;
  shortMinutes?: number | null;
  extraMinutes?: number | null;
  workedMinutes?: number | null;
  newHire?: boolean;
  leaver?: boolean;
  first: string | null;
  last: string | null;
  original?: PayrollDay;
};
export type Row = {
  employeeCode: string;
  name: string;
  department: string;
  baseSalary: number | null;
  payableDays: number;
  absenceDays: number;
  latePenaltyDays: number;
  missingPunchDays?: number;
  missingPunches?: number;
  shortMinutes?: number;
  overtimeMinutes?: number;
  overtimeSuggestedMinutes?: number;
  overtimeApproved?: boolean;
  overtimePending?: boolean;
  overtimeCap?: number;
  overtimeEligible?: boolean;
  /** The cycle's missing and extra minutes before one settles the other. */
  cycleShortMinutes?: number;
  cycleExtraMinutes?: number;
  restDaysWorked?: number;
  restWorkSuggestedDays?: number;
  restWorkDays?: number;
  advance?: number;
  medicalInsurance?: number;
  socialInsurance?: number;
  addition: number;
  administrativeDeduction: number;
  dayAdjustments?: Record<string, DayAdjustment>;
  overrides?: Record<string, boolean>;
  reason: string;
  reviewed: boolean;
  excluded: boolean;
  issues: string[];
  problems: string[];
  amounts: Amounts;
  attendance: {
    policy?: { shiftSource?: string; restDays?: number[] | null };
    days: PayrollDay[];
  };
};
export type Run = {
  id: string;
  period: string;
  status: string;
  revision: number;
  policyVersion?: string;
  /** Created by the 20th-of-the-month run, not by a person. */
  automatic?: boolean;
  source: { fileName: string; importedAt: string };
  range: { from: string; to: string; divisor: number };
  rows: Row[];
  totals: Amounts;
  unresolved: number;
  overtimePending?: number;
  employees: number;
  excluded: number;
  approvedAt?: string;
  history: Array<{
    at: string;
    action: string;
    actorId: string;
    employeeCode?: string;
    date?: string;
  }>;
};
export type PayrollDefaults = {
  medicalAmount: number;
  socialAmount: number;
  overtimeCap: number;
  overtimeMultiplier: number;
};
export type EmployeePayrollSettings = {
  employeeCode: string;
  effective: {
    medical: { enabled: boolean; amount: number; source: string };
    social: { enabled: boolean; amount: number; source: string };
    shift: { shiftStart: string; shiftEnd: string; restDays: number[] } | null;
    overtimeEligible: boolean;
    attendanceExempt: boolean;
    overtimeCap: number;
  };
  stored: {
    medical?: { enabled?: boolean; amount?: number };
    social?: { enabled?: boolean; amount?: number };
    shift?: { shiftStart: string; shiftEnd: string; restDays: number[] };
  };
  defaults: PayrollDefaults;
  department: { shiftStart: string; shiftEnd: string; daysOff: string[] };
  insuranceNumber: boolean;
  revision: number;
  canManage: boolean;
  drafts?: Array<{ id: string; period: string; updated: boolean; error?: string }>;
};
