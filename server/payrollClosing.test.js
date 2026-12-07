import assert from "node:assert/strict";
import { test } from "node:test";
import {
  payrollCycle,
  closingAmounts,
  rowProblems,
  summariseClosing,
} from "../shared/payrollClosing.js";
import { policyFor, evaluateAttendance } from "./hr/payrollAttendancePolicy.js";
const row = (extra = {}) => ({
  baseSalary: 9000,
  payableDays: 30,
  absenceDays: 2,
  latePenaltyDays: 0.75,
  addition: 100,
  administrativeDeduction: 50,
  issues: [],
  reviewed: true,
  reason: "مراجعة",
  ...extra,
});
test("payroll cycles cross years and reject impossible months", () => {
  assert.deepEqual(payrollCycle("2026-11"), {
    from: "2026-10-20",
    to: "2026-11-19",
    divisor: 30,
  });
  assert.equal(payrollCycle("2026-01").from, "2025-12-20");
  assert.throws(() => payrollCycle("2026-13"));
});
test("only basic salary, absence, lateness and explicit adjustments affect payable amount", () => {
  assert.deepEqual(
    closingAmounts(row({ kpiAmount: 2000, totalSalary: 11000 })),
    {
      base: 9000,
      gross: 9000,
      absence: 600,
      lateness: 225,
      addition: 100,
      administrative: 50,
      net: 8225,
    },
  );
  assert.equal(
    closingAmounts(
      row({
        baseSalary: 1000.01,
        absenceDays: 1,
        latePenaltyDays: 0,
        addition: 0,
        administrativeDeduction: 0,
      }),
    ).net,
    966.68,
  );
});
test("unknown data, unexplained overrides and invalid totals cannot be approved", () => {
  assert(rowProblems(row({ reviewed: false })).includes("not_reviewed"));
  assert(
    rowProblems(row({ issues: ["attendance_missing"], reason: "" })).includes(
      "review_reason",
    ),
  );
  assert(rowProblems(row({ baseSalary: null })).includes("salary_missing"));
  assert(rowProblems(row({ absenceDays: 31 })).includes("days_exceed_payable"));
  assert(
    rowProblems(row({ administrativeDeduction: 100000 })).includes(
      "negative_net",
    ),
  );
  assert.deepEqual(
    rowProblems(row({ excluded: true, baseSalary: null, reviewed: false })),
    [],
  );
  assert.deepEqual(rowProblems(row()), []);
});
test("excluded staff do not inflate totals and approved snapshots use locked amounts", () => {
  let r = summariseClosing({
    status: "draft",
    rows: [row(), row({ excluded: true })],
  });
  assert.equal(r.employees, 1);
  assert.equal(r.totals.net, 8225);
  r = summariseClosing({
    status: "approved",
    lockedTotals: { net: 123 },
    rows: [row({ lockedAmounts: { net: 123 } })],
  });
  assert.equal(r.totals.net, 123);
  assert.equal(r.rows[0].amounts.net, 123);
});
test("company late bands respect grace, quarter/half day, weekly rest and approved leave", () => {
  const policy = policyFor("Marketing", {
    department: "Marketing",
    shiftStart: "10:00",
    shiftEnd: "18:00",
    hiringDate: "2020-01-01",
  });
  const day = (date, first) => ({
    date,
    status: "ontime",
    type: "work",
    first,
    last: "18:45",
    punches: [{ at: first }, { at: "18:45" }],
  });
  const run = (days, timeOff = { leaves: [] }) =>
    evaluateAttendance({
      days,
      policy,
      timeOff,
      odooId: 1,
      range: {
        today: "2026-12-01",
        to: "2026-11-19",
        syncedThrough: "2026-12-01T12:00",
      },
    }).days;
  const ds = run([
    day("2026-11-01", "10:15"),
    day("2026-11-02", "10:16"),
    day("2026-11-03", "10:30"),
    day("2026-11-04", "10:31"),
    day("2026-11-06", "11:00"),
  ]);
  assert.deepEqual(
    ds.map((d) => d.policy.deductionDays ?? 0),
    [0, 0.25, 0.25, 0.5, 0],
  );
  const approved = {
    leaves: [
      {
        odooEmployeeId: 1,
        state: "validate",
        type: { name: "Annual Leave", away: false },
        from: "2026-11-01",
        to: "2026-11-01",
        days: 1,
      },
    ],
  };
  assert.equal(
    run([day("2026-11-01", "11:00")], approved)[0].policy.state,
    "leave",
  );
  assert.equal(
    run(
      [{ date: "2026-11-01", type: "work", status: "absent", punches: [] }],
      null,
    )[0].policy.state,
    "review",
  );
});

test("closing reads and changes reject another organization even with payroll privileges", async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "payroll-scope-"));
  process.env.DATA_DIR = dir;
  process.env.DATABASE_URL = "";
  try {
    const { createIfAbsent } = await import("./store.js");
    const { payrollClosing, updatePayrollClosing, createPayrollClosing } =
      await import("./hr/payrollClosing.js");
    await createIfAbsent("payrollClosings", {
      id: "payroll-test-scope",
      organizationId: "org-a",
      status: "draft",
      rows: [],
    });
    const foreign = {
      id: "foreign",
      organizationId: "org-b",
      role: "member",
      status: "active",
      permissions: ["hr.payroll", "hr.manage"],
    };
    await assert.rejects(
      createPayrollClosing(foreign, {
        period: "2026-11",
        sourceConfirmed: true,
        policyConfirmed: true,
      }),
      (e) => e.code === "payroll_attendance_org_unavailable",
    );
    await assert.rejects(
      payrollClosing(foreign, "payroll-test-scope"),
      (e) => e.status === 404,
    );
    await assert.rejects(
      updatePayrollClosing(foreign, "payroll-test-scope", { revision: 1 }),
      (e) => e.status === 404,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("payroll recognizes recorded department variants while flagging conflicting plans", () => {
  for (const department of [
    "Sales Operation",
    "Sales & Operation",
    "Adminstration",
  ])
    assert.equal(
      policyFor(department, {
        department,
        sector: "Operation",
        daysOff: ["Friday", "Saturday"],
      }).plan,
      "rotating",
    );
  for (const department of ["Finance & Account", "LMS"])
    assert.equal(
      policyFor(department, {
        department,
        shiftStart: "11:00",
        shiftEnd: "19:00",
      }).plan,
      "fixed",
    );
  assert.equal(
    policyFor(
      "Developer",
      { department: "Developer", shiftStart: "10:00", shiftEnd: "18:00" },
      {},
      {
        department_id: [
          1,
          "BOARD / CEO / TECHNOLOGY DEPARTMENT / ODOO DEVELOPMENT UNIT",
        ],
      },
    ).plan,
    "fixed",
  );
  assert(
    policyFor("Marketing", {
      department: "Marketing",
      sector: "Operation",
    }).issues.includes("department_plan_conflict"),
  );
  assert(
    policyFor("Unknown", { department: "Unknown" }).issues.includes(
      "unknown_department",
    ),
  );
  assert(
    policyFor("Sales Operation", {
      department: "Sales Operation",
      daysOff: ["Friday", "Rotational"],
    }).issues.includes("rest_days_required"),
  );
});
