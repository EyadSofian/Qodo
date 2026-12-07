export type Amounts = {
  gross: number | null;
  absence: number | null;
  lateness: number | null;
  addition: number;
  administrative: number;
  net: number | null;
};
export type Row = {
  employeeCode: string;
  name: string;
  department: string;
  baseSalary: number | null;
  payableDays: number;
  absenceDays: number;
  latePenaltyDays: number;
  addition: number;
  administrativeDeduction: number;
  reason: string;
  reviewed: boolean;
  excluded: boolean;
  issues: string[];
  problems: string[];
  amounts: Amounts;
  attendance: {
    days: Array<{
      date: string;
      status: string;
      reason: string | null;
      lateMinutes: number | null;
      deductionDays: number | null;
      first: string | null;
      last: string | null;
    }>;
  };
};
export type Run = {
  id: string;
  period: string;
  status: string;
  revision: number;
  source: { fileName: string; importedAt: string };
  range: { from: string; to: string; divisor: number };
  rows: Row[];
  totals: Amounts;
  unresolved: number;
  employees: number;
  excluded: number;
  approvedAt?: string;
  history: Array<{
    at: string;
    action: string;
    actorId: string;
    employeeCode?: string;
  }>;
};
