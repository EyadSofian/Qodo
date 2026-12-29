import assert from "node:assert/strict";
import { test } from "node:test";
import {
  payrollCycle,
  closingAmounts,
  rowProblems,
  summariseClosing,
  attendanceTotals,
} from "../shared/payrollClosing.js";
import {
  policyFor,
  evaluateAttendance,
  judgeWorkedDay,
} from "./hr/payrollAttendancePolicy.js";
// The closing and settings modules open the store, which reads DATA_DIR once
// at import: point it at a scratch folder before the first import.
const { mkdtempSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "payroll-tests-"));
process.env.DATABASE_URL = "";
const { deriveRow, carryOver } = await import("./hr/payrollClosing.js");
const { effectivePayrollSettings } = await import("./hr/payrollSettings.js");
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
test("only basic salary, attendance and explicit adjustments affect payable amount", () => {
  assert.deepEqual(
    closingAmounts(row({ kpiAmount: 2000, totalSalary: 11000 })),
    {
      base: 9000,
      gross: 9000,
      absence: 600,
      lateness: 225,
      missingPunch: 0,
      shortHours: 0,
      overtime: 0,
      overtimeCapped: false,
      restWork: 0,
      medical: 0,
      social: 0,
      addition: 100,
      administrative: 50,
      advance: 0,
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
  // Friday with a moving second day is a known pattern; no Friday is not.
  const moving = policyFor("Sales Operation", {
    department: "Sales Operation",
    daysOff: ["Friday", "Rotational"],
  });
  assert.deepEqual(moving.issues, []);
  assert.deepEqual(moving.restDays, [5]);
  assert.equal(moving.floatingRest, true);
  assert(
    policyFor("Sales Operation", {
      department: "Sales Operation",
      daysOff: ["Rotational"],
    }).issues.includes("rest_days_required"),
  );
  // Friday alone on a 9-hour shift is the six-day week.
  const sixDays = policyFor("Adminstration", {
    department: "Adminstration",
    shiftStart: "11:00",
    shiftEnd: "20:00",
    daysOff: ["Friday"],
  });
  assert.equal(sixDays.requiredMinutes, 540);
  assert.equal(sixDays.floatingRest, false);
  assert.deepEqual(sixDays.restDays, [5]);
  for (const department of [
    "Odoo Developer Department",
    "Full Stack Department",
    "AI Department",
  ])
    assert.equal(
      policyFor(department, {
        department,
        sector: "Development Sector",
        shiftStart: "11:00",
        shiftEnd: "19:00",
      }).plan,
      "fixed",
    );
});

test("the moving rest day: Saturday, else the week's free day, else Saturday worked", () => {
  const policy = policyFor("Sales", {
    department: "Sales",
    daysOff: ["Friday"],
    shiftStart: "11:00",
    shiftEnd: "19:00",
    hiringDate: "2020-01-01",
  });
  const run = (from, count, off, leaves = []) =>
    evaluateAttendance({
      days: Array.from({ length: count }, (_, i) => {
        const date = new Date(Date.parse(from + "T12:00Z") + i * 86400000)
          .toISOString()
          .slice(0, 10);
        const punches = off.includes(date)
          ? []
          : [{ at: "11:00" }, { at: "19:00" }];
        return { date, type: "work", status: punches.length ? "ontime" : "absent", punches };
      }),
      policy,
      timeOff: { leaves },
      odooId: 1,
      range: {
        today: "2027-01-01",
        to: "2026-12-19",
        syncedThrough: "2027-01-01T12:00",
      },
    }).days.map((d) => d.policy.state);
  // Saturday 2026-11-21 → Thursday 2026-11-26.
  assert.deepEqual(run("2026-11-21", 6, ["2026-11-21"]).slice(0, 2), ["off", "compliant"]);
  // Worked Saturday, rested Tuesday: no absence, no extra day.
  assert.deepEqual(run("2026-11-21", 6, ["2026-11-24"]), [
    "compliant", "compliant", "compliant", "off", "compliant", "compliant",
  ]);
  // A second free day is an absence.
  assert.deepEqual(run("2026-11-21", 6, ["2026-11-24", "2026-11-25"]).slice(3, 5), ["off", "absent"]);
  // Six days worked: Saturday was the rest day.
  assert.equal(run("2026-11-21", 6, [])[0], "rest_day_work");
  // Working from home on Saturday moves the rest too.
  const wfh = { odooEmployeeId: 1, state: "validate", type: { name: "WFH", away: true }, from: "2026-11-21", to: "2026-11-21", days: 1 };
  assert.deepEqual(run("2026-11-21", 6, ["2026-11-21", "2026-11-24"], [wfh]).slice(0, 4), [
    "remote", "compliant", "compliant", "off",
  ]);
  // The week's Saturday is not in the days read: HR decides.
  assert.equal(run("2026-11-22", 5, ["2026-11-24"])[2], "review");
});

test("HR rules: punch half day after the first, short minutes, overtime ×1.5 up to 1000, insurance", () => {
  // 9000 / 30 / 8 = 37.5 an hour.
  const amounts = closingAmounts(
    row({
      absenceDays: 0,
      latePenaltyDays: 0,
      addition: 0,
      administrativeDeduction: 0,
      missingPunchDays: 1,
      shortMinutes: 90,
      overtimeMinutes: 600,
      overtimeApproved: true,
      medicalInsurance: 367,
      socialInsurance: 297,
    }),
  );
  assert.equal(amounts.missingPunch, 300);
  assert.equal(amounts.shortHours, 56.25);
  assert.equal(amounts.overtime, 562.5);
  assert.equal(amounts.medical, 367);
  assert.equal(amounts.social, 297);
  assert.equal(amounts.net, 9000 - 300 - 56.25 + 562.5 - 367 - 297);
  // Suggested but not approved: nothing paid.
  assert.equal(
    closingAmounts(row({ overtimeMinutes: 600 })).overtime,
    0,
  );
  // 50 hours never pass the cap.
  const capped = closingAmounts(
    row({ overtimeMinutes: 3000, overtimeApproved: true }),
  );
  assert.equal(capped.overtime, 1000);
  assert.equal(capped.overtimeCapped, true);
  // Statements saved before these fields existed still close.
  assert.deepEqual(rowProblems(row()), []);
});

test("day totals: first forgotten punch free, new starters exempt, waived days, overtime suggestion", () => {
  const day = (date, status, extra = {}) => ({ date, status, ...extra });
  const days = [
    day("2026-11-01", "missing_punch"),
    day("2026-11-02", "missing_punch"),
    day("2026-11-03", "missing_punch"),
    day("2026-11-04", "short_hours", { shortMinutes: 45 }),
    day("2026-11-05", "late", {
      lateMinutes: 40,
      shortMinutes: 70,
      deductionDays: 0.5,
    }),
    day("2026-11-06", "compliant", { extraMinutes: 50 }),
    day("2026-11-07", "compliant", { extraMinutes: 20 }),
    day("2026-11-08", "rest_day_work", { workedMinutes: 245 }),
    day("2026-11-09", "absent"),
  ];
  const totals = attendanceTotals(days);
  assert.equal(totals.missingPunches, 3);
  assert.equal(totals.missingPunchDays, 1);
  // 45 + 30 missing, 50 + 20 extra: only the balance is deducted.
  assert.equal(totals.cycleShortMinutes, 75);
  assert.equal(totals.cycleExtraMinutes, 70);
  assert.equal(totals.shortMinutes, 5);
  assert.equal(totals.overtimeSuggestedMinutes, 0);
  assert.equal(totals.restDaysWorked, 1);
  assert.equal(totals.payableDays, 30);
  assert.equal(totals.latePenaltyDays, 0.5);
  assert.equal(totals.absenceDays, 1);
  const waived = attendanceTotals(days, {
    "2026-11-09": { waive: true, reason: "مأمورية" },
    "2026-11-02": { waive: true, reason: "عطل جهاز" },
  });
  assert.equal(waived.absenceDays, 0);
  assert.equal(waived.missingPunchDays, 0.5);
  const starter = attendanceTotals(days.map((d) => ({ ...d, newHire: true })));
  assert.equal(starter.missingPunchDays, 0);
  assert.equal(starter.shortMinutes, 0);
  assert.equal(starter.absenceDays, 1);
  const leaver = attendanceTotals(days.map((d) => ({ ...d, leaver: true })));
  assert.equal(leaver.shortMinutes + leaver.missingPunchDays, 0);
});

test("December 2026 rules: rest days at the daily rate, advances, and days outside service", () => {
  const paid = closingAmounts(
    row({
      absenceDays: 0,
      latePenaltyDays: 0,
      addition: 0,
      administrativeDeduction: 0,
      restWorkDays: 4,
      overtimeMinutes: 3000,
      overtimeApproved: true,
      advance: 500,
    }),
  );
  // The cap is on overtime hours only.
  assert.equal(paid.overtime, 1000);
  assert.equal(paid.restWork, 1200);
  assert.equal(paid.net, 9000 + 1000 + 1200 - 500);
  assert.equal(closingAmounts(row({ restWorkDays: 4 })).restWork, 0);
  const five = attendanceTotals(
    [1, 2, 3, 4, 5].map((n) => ({ date: "2026-11-0" + n, status: "rest_day_work", workedMinutes: 480 })),
  );
  assert.equal(five.restDaysWorked, 5);
  assert.equal(five.restWorkSuggestedDays, 4);
  const joined = attendanceTotals([
    ...Array.from({ length: 11 }, (_, i) => ({ date: "a" + i, status: "out_of_scope", reason: "before_hire" })),
    { date: "b", status: "out_of_scope", reason: "exempt" },
  ]);
  assert.equal(joined.payableDays, 19);
  const base = {
    employeeCode: "7",
    issues: [],
    attendance: { days: [{ date: "2026-11-02", status: "compliant", extraMinutes: 120 }] },
  };
  assert.equal(deriveRow({ ...base, overtimeEligible: false }).overtimeSuggestedMinutes, 0);
  assert.equal(deriveRow({ ...base, overtimeEligible: true }).overtimeSuggestedMinutes, 120);
});

test("the statement of a finished cycle is created once, by itself, from the 20th", async () => {
  const { createPayrollAutoClose, dueClosing } = await import("./hr/payrollAutoClose.js");
  assert.equal(dueClosing({ day: "2026-12-19", hour: 23 }), null);
  assert.equal(dueClosing({ day: "2026-12-20", hour: 4 }), null);
  assert.deepEqual(dueClosing({ day: "2026-12-20", hour: 5 }), { period: "2026-12", waitForSync: true });
  assert.equal(dueClosing({ day: "2026-12-29", hour: 9 }).waitForSync, false);
  const closings = [];
  const told = [];
  let fail = true;
  const run = createPayrollAutoClose({
    log: { warn() {} },
    deps: {
      configured: () => true,
      state: async () => ({ bySource: { payroll: { fileName: "p.xlsx", importedAt: "x" } } }),
      find: async (collection, match) =>
        (collection === "users"
          ? [
              { id: "hr", role: "member", status: "active", permissions: ["hr.payroll", "hr.manage"], organizationId: "engosoft" },
              { id: "sales", role: "member", status: "active", permissions: [], organizationId: "engosoft" },
            ]
          : closings
        ).filter(match),
      create: async (user, body, options) => {
        assert.equal(options.automatic, true);
        if (fail) throw Object.assign(new Error(), { code: "payroll_attendance_unsynced" });
        const doc = { organizationId: user.organizationId, period: body.period, employees: 1, range: { from: "a", to: "b" } };
        closings.push(doc);
        return doc;
      },
      notify: async (id) => told.push(id),
    },
  });
  const clock = { day: "2026-12-20", hour: 6 };
  assert.equal(await run(clock, 0), null);
  fail = false;
  assert.equal(await run(clock, 60_000), null); // waits before trying again
  assert.equal((await run(clock, 31 * 60_000)).period, "2026-12");
  assert.deepEqual(told, ["hr"]);
  assert.equal(await run(clock, 99 * 60_000), null);
  assert.equal(closings.length, 1);
});

test("rest-day work is offered as overtime, and HR's shift replaces the department plan", () => {
  const policy = policyFor(
    "Human Resources",
    {
      department: "Human Resources",
      shiftStart: "12:00",
      shiftEnd: "20:00",
      hiringDate: "2020-01-01",
    },
    {},
    {},
    { shiftStart: "12:00", shiftEnd: "20:00", restDays: [5] },
  );
  assert.equal(policy.plan, "fixed");
  assert.equal(policy.start, 720);
  assert.deepEqual(policy.restDays, [5]);
  assert.deepEqual(policy.issues, []);
  // An 8-hour shift from the employee file is accepted at any day start…
  for (const [start, end] of [["09:00", "17:00"], ["12:00", "20:00"], ["14:00", "22:00"]]) {
    const fromFile = policyFor("Human Resources", {
      department: "Human Resources",
      shiftStart: start,
      shiftEnd: end,
    });
    assert.deepEqual(fromFile.issues, [], start);
    assert.equal(fromFile.latestStart, Number(start.slice(0, 2)) * 60);
  }
  // …but a 10-hour, a missing or a midnight shift still waits for HR.
  for (const [start, end] of [["10:00", "20:00"], ["", ""], ["00:00", "00:00"]])
    assert(
      policyFor("Human Resources", {
        department: "Human Resources",
        shiftStart: start,
        shiftEnd: end,
      }).issues.includes("shift_required"),
      start + "-" + end,
    );
  const days = evaluateAttendance({
    days: [
      // Friday 2026-11-06 — a rest day, worked 13:00–17:00.
      {
        date: "2026-11-06",
        type: "work",
        status: "ontime",
        punches: [{ at: "13:00" }, { at: "17:00" }],
      },
      // Saturday is a workday for this person: 12:20 → 20:30.
      {
        date: "2026-11-07",
        type: "work",
        status: "ontime",
        punches: [{ at: "12:10" }, { at: "21:00" }],
      },
    ],
    policy,
    timeOff: { leaves: [] },
    odooId: 1,
    range: {
      today: "2026-12-01",
      to: "2026-11-19",
      syncedThrough: "2026-12-01T12:00",
    },
  }).days;
  assert.equal(days[0].policy.state, "rest_day_work");
  assert.equal(days[0].policy.workedMinutes, 240);
  assert.equal(days[1].policy.state, "compliant");
  assert.equal(days[1].policy.extraMinutes, 50);
});

test("a new starter's first cycle carries no lateness", () => {
  const policy = policyFor("Marketing", {
    department: "Marketing",
    shiftStart: "10:00",
    shiftEnd: "18:00",
    hiringDate: "2026-10-25",
  });
  const [day] = evaluateAttendance({
    days: [
      {
        date: "2026-11-02",
        type: "work",
        status: "late",
        punches: [{ at: "11:00" }, { at: "17:00" }],
      },
    ],
    policy,
    timeOff: { leaves: [] },
    odooId: 1,
    range: {
      today: "2026-12-01",
      to: "2026-11-19",
      syncedThrough: "2026-12-01T12:00",
    },
  }).days;
  assert.equal(day.policy.newHire, true);
  assert.equal(day.policy.lateMinutes, 0);
  assert.equal(day.policy.state, "short_hours");
});

test("judging HR's punch times uses the day's saved basis", () => {
  const policy = { plan: "fixed", start: 600, latestStart: 600, requiredMinutes: 480 };
  const basis = { required: 480, permission: 0, skipLateness: false, half: false, rest: false };
  assert.equal(judgeWorkedDay(policy, basis, 600, 1080).state, "compliant");
  const late = judgeWorkedDay(policy, basis, 640, 1080);
  assert.equal(late.state, "late");
  assert.equal(late.deductionDays, 0.5);
  assert.equal(
    judgeWorkedDay(policy, { ...basis, rest: true }, 600, 900).state,
    "rest_day_work",
  );
});

test("refresh keeps HR's day edits, hand-set figures and overtime decision", () => {
  const days = [
    { date: "2026-11-01", status: "absent", newHire: false },
    { date: "2026-11-02", status: "compliant", extraMinutes: 120 },
  ];
  const fresh = () =>
    deriveRow({
      employeeCode: "7",
      baseSalary: 9000,
      payableDays: 30,
      addition: 0,
      administrativeDeduction: 0,
      issues: [],
      attendance: { policy: {}, days: structuredClone(days) },
      dayAdjustments: {},
      overrides: {},
      reviewed: false,
      excluded: false,
      reason: "",
    });
  const first = fresh();
  assert.equal(first.absenceDays, 1);
  assert.equal(first.overtimeSuggestedMinutes, 120);
  const reviewed = {
    ...first,
    dayAdjustments: { "2026-11-01": { waive: true, reason: "مأمورية" } },
    overtimeApproved: true,
    shortMinutes: 15,
    overrides: { shortMinutes: true },
    addition: 200,
    reason: "مراجعة",
    reviewed: true,
  };
  const kept = carryOver(deriveRow(reviewed), fresh());
  assert.equal(kept.absenceDays, 0);
  assert.equal(kept.shortMinutes, 15);
  assert.equal(kept.overtimeApproved, true);
  assert.equal(kept.addition, 200);
  assert.equal(kept.reviewed, true);
  // A different net from new data asks HR to look again.
  const changed = fresh();
  changed.attendance.days.push({ date: "2026-11-03", status: "absent" });
  assert.equal(carryOver(deriveRow(reviewed), deriveRow(changed)).reviewed, false);
});

test("insurance defaults: social for people in the insurance file, medical only when HR turns it on", () => {
  const insured = {
    employeeCode: "1",
    sources: { insurance: true },
    insurance: { insuranceNumber: "123", status: "مؤمن علية" },
  };
  // A former subscriber keeps the number, not the subscription.
  assert.equal(
    effectivePayrollSettings(
      { defaults: {}, employees: {} },
      { ...insured, insurance: { insuranceNumber: "123", status: "" } },
    ).social.enabled,
    false,
  );
  const uninsured = { employeeCode: "2", sources: { insurance: false } };
  const empty = { defaults: {}, employees: {} };
  assert.equal(effectivePayrollSettings(empty, insured).social.enabled, true);
  assert.equal(effectivePayrollSettings(empty, insured).social.amount, 297);
  assert.equal(effectivePayrollSettings(empty, insured).medical.enabled, false);
  assert.equal(effectivePayrollSettings(empty, uninsured).social.enabled, false);
  const own = {
    defaults: { medicalAmount: 400 },
    employees: {
      1: { medical: { enabled: true }, social: { enabled: false } },
    },
  };
  const e = effectivePayrollSettings(own, insured);
  assert.equal(e.medical.enabled, true);
  assert.equal(e.medical.amount, 400);
  assert.equal(e.social.enabled, false);
});

test("HR edits a day on a draft: adds a punch, waives a deduction, approves overtime", async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "payroll-edit-"));
  process.env.DATA_DIR = dir;
  process.env.DATABASE_URL = "";
  try {
    const { createIfAbsent } = await import("./store.js");
    const { updatePayrollClosing, payrollClosing } = await import(
      "./hr/payrollClosing.js"
    );
    const policy = {
      plan: "fixed",
      start: 600,
      latestStart: 600,
      requiredMinutes: 480,
      restDays: [5, 6],
    };
    const basis = { required: 480, permission: 0, skipLateness: false, half: false, rest: false };
    await createIfAbsent("payrollClosings", {
      id: "payroll-edit",
      organizationId: "org-a",
      status: "draft",
      revision: 1,
      period: "2026-11",
      range: { from: "2026-10-20", to: "2026-11-19", divisor: 30 },
      history: [],
      rows: [
        deriveRow({
          employeeCode: "7",
          name: "Test",
          baseSalary: 9000,
          payableDays: 30,
          addition: 0,
          administrativeDeduction: 0,
          issues: [],
          attendance: {
            policy,
            days: [
              { date: "2026-11-02", status: "missing_punch", first: "10:00", last: null, basis },
              { date: "2026-11-03", status: "missing_punch", first: "10:00", last: null, basis },
              { date: "2026-11-04", status: "absent", basis },
              { date: "2026-11-05", status: "compliant", extraMinutes: 180, basis },
            ],
          },
          dayAdjustments: {},
          overrides: {},
          reviewed: false,
          excluded: false,
          reason: "",
        }),
      ],
    });
    const hr = {
      id: "hr",
      organizationId: "org-a",
      role: "member",
      status: "active",
      permissions: ["hr.payroll", "hr.manage"],
    };
    let run = await payrollClosing(hr, "payroll-edit");
    assert.equal(run.rows[0].missingPunchDays, 0.5);
    assert.equal(run.rows[0].overtimePending, true);
    await assert.rejects(
      updatePayrollClosing(hr, "payroll-edit", {
        revision: 1,
        employeeCode: "7",
        day: { date: "2026-11-03", first: "10:00", last: "18:00" },
      }),
      (e) => e.code === "payroll_reason_required",
    );
    run = await updatePayrollClosing(hr, "payroll-edit", {
      revision: 1,
      employeeCode: "7",
      day: { date: "2026-11-03", first: "10:00", last: "18:00", reason: "نسي البصمة، أكد المدير" },
    });
    let r = run.rows[0];
    assert.equal(r.missingPunchDays, 0);
    assert.equal(r.attendance.days[1].status, "compliant");
    run = await updatePayrollClosing(hr, "payroll-edit", {
      revision: run.revision,
      employeeCode: "7",
      day: { date: "2026-11-04", waive: true, reason: "مأمورية" },
    });
    assert.equal(run.rows[0].absenceDays, 0);
    run = await updatePayrollClosing(hr, "payroll-edit", {
      revision: run.revision,
      employeeCode: "7",
      overtimeApproved: true,
    });
    r = run.rows[0];
    assert.equal(r.amounts.overtime, 168.75); // 3 h × 37.5 × 1.5
    assert.equal(r.overtimePending, false);
    // Undo the punch edit: back to the saved day.
    run = await updatePayrollClosing(hr, "payroll-edit", {
      revision: run.revision,
      employeeCode: "7",
      day: { date: "2026-11-03", clear: true },
    });
    assert.equal(run.rows[0].attendance.days[1].status, "missing_punch");
    assert.equal(run.rows[0].missingPunchDays, 0.5);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
