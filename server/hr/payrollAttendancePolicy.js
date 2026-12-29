import { addCalendarDays, isIsoDate } from "../../shared/recruitment/sla.js";

const REQUIRED = 8 * 60;
const SIX_DAY_SHIFT = 9 * 60;
const EARLIEST_START = 6 * 60;
const LATEST_START = 16 * 60;
const GRACE = 15;
const DAY_START = 4 * 60;
const PERMISSION_DAILY_LIMIT = 120;
const PERMISSION_CYCLE_LIMIT = 240;
/** Odoo approves permissions in half hours, and HR's sheet counts them so. */
const PERMISSION_STEP = 30;
const FRIDAY = 5;
const SATURDAY = 6;
const THURSDAY = 4;

const normalise = (value) =>
  String(value ?? "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const groups = {
  fixed: [
    "HR",
    "Human Resources",
    "الموارد البشرية",
    "موارد بشرية",
    "Personnel",
    "شئون العاملين",
    "شؤون العاملين",
    "Finance & Account",
    "Finance and Accounting",
    "LMS",
    "elearning",
    "e learning",
    "Odoo Development Unit",
    "Instructor Department",
    "Accounts",
    "Accounting",
    "Finance",
    "الحسابات",
    "محاسبة",
    "المالية",
    "إدارة الحسابات",
    "Quality",
    "Quality Assurance",
    "QA",
    "الجودة",
    "ضمان الجودة",
    "Education",
    "Learning",
    "تعليم",
    "التعليم",
    "الإدارة التعليمية",
    "الشئون التعليمية",
    "Odoo",
    "اودو",
    "Odoo Developer",
    "Full Stack",
    "AI",
    "Development",
    "Marketing",
    "التسويق",
    "تسويق",
  ],
  rotating: [
    "Sales Operation",
    "Sales & Operation",
    "Operation",
    "Adminstration",
    "Sales",
    "المبيعات",
    "مبيعات",
    "Operations",
    "العمليات",
    "عمليات",
    "Admin",
    "Administration",
    "الإدارة الإدارية",
    "ادمن",
    "الإداريين",
    "الشئون الإدارية",
  ],
  it: [
    "IT",
    "Information Technology",
    "تكنولوجيا المعلومات",
    "تقنية المعلومات",
    "اي تي",
  ],
};
const planByDepartment = new Map(
  Object.entries(groups).flatMap(([plan, names]) =>
    names.map((name) => [normalise(name), plan]),
  ),
);
const lateExempt = new Set(
  [
    "Trainers",
    "Instructors",
    "Instructor Department",
    "المدربين",
    "مدربين",
    "القوى العاملة",
    "Workforce",
    "Manpower",
  ].map(normalise),
);
const weekdayNames = [
  ["Sunday", "Sun", "الأحد", "احد"],
  ["Monday", "Mon", "الإثنين", "اثنين"],
  ["Tuesday", "Tue", "الثلاثاء", "ثلاثاء"],
  ["Wednesday", "Wed", "الأربعاء", "اربعاء"],
  ["Thursday", "Thu", "الخميس", "خميس"],
  ["Friday", "Fri", "الجمعة", "جمعه"],
  ["Saturday", "Sat", "السبت", "سبت"],
];
const weekdayByName = new Map(
  weekdayNames.flatMap((names, index) =>
    names.map((name) => [normalise(name), index]),
  ),
);
const dateOnly = (value) =>
  typeof value === "string" && isIsoDate(value.slice(0, 10))
    ? value.slice(0, 10)
    : null;

function clock(value) {
  const parts = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(
    String(value ?? "").trim(),
  );
  if (!parts) return null;
  const hours = Number(parts[1]);
  const minutes = Number(parts[2]);
  const seconds = Number(parts[3] ?? 0);
  return hours < 24 && minutes < 60 && seconds < 60
    ? hours * 60 + minutes + seconds / 60
    : null;
}

function departmentPlan(department) {
  // Odoo's complete_name can contain a hierarchy. Prefer the most specific match.
  for (const part of String(department ?? "")
    .split("/")
    .reverse()) {
    const name = normalise(part);
    const compact = name
      .replace(/\b(b2b|b2c|department|sector|section)\b/g, " ")
      .replace(/ +/g, " ")
      .trim();
    const unprefixed = name
      .replace(/^(قسم|اداره|department of) /, "")
      .replace(/ department$/, "");
    const plan =
      planByDepartment.get(name) ??
      planByDepartment.get(unprefixed) ??
      planByDepartment.get(compact);
    if (plan) return plan;
  }
  return null;
}

/**
 * HR's own shift for one person (payroll settings): it replaces the
 * department plan, so the start, length and rest days are exactly HR's.
 */
function shiftOverride(override) {
  if (!override) return null;
  const start = clock(override.shiftStart);
  if (start === null) return null;
  const end = clock(override.shiftEnd);
  const length =
    end === null ? REQUIRED : end > start ? end - start : end + 1440 - start;
  const restDays = Array.isArray(override.restDays)
    ? [...new Set(override.restDays.map(Number))].filter(
        (day) => Number.isInteger(day) && day >= 0 && day <= 6,
      )
    : [FRIDAY, SATURDAY];
  return {
    start,
    required: length >= 4 * 60 && length <= 12 * 60 ? length : REQUIRED,
    restDays,
  };
}

export function policyFor(
  department,
  profile = {},
  roster = {},
  odoo = {},
  override = null,
) {
  const name =
    profile.department ||
    (Array.isArray(odoo.department_id) ? odoo.department_id[1] : "") ||
    department ||
    "";
  const plan =
    departmentPlan(name) ??
    departmentPlan(
      Array.isArray(odoo.department_id) ? odoo.department_id[1] : "",
    ) ??
    departmentPlan(profile.sector);
  const exempt = roster.excluded || roster.effective_schedule === "exempt";
  const exemptFromLateness = [
    name,
    profile.workType,
    profile.sector,
    roster.team,
  ].some((value) => lateExempt.has(normalise(value)));
  const recorded = Array.isArray(profile.daysOff) ? profile.daysOff : [];
  const rotatingDays = [
    ...new Set(recorded.map((day) => weekdayByName.get(normalise(day)))),
  ];
  const validDays =
    recorded.length === 2 &&
    rotatingDays.length === 2 &&
    rotatingDays.every(
      (day) =>
        day !== undefined &&
        (plan !== "it" || [THURSDAY, FRIDAY, SATURDAY].includes(day)),
    );
  // Friday is fixed and the other rest day moves week by week (floatingRest).
  // A 9-hour shift with Friday alone is the six-day week: one rest day.
  // Friday alone, or with a rotating second day — in any department.
  const fridayOnly =
    !validDays &&
    Boolean(plan) &&
    rotatingDays.includes(FRIDAY) &&
    !rotatingDays.includes(SATURDAY);
  const start = clock(profile.shiftStart || roster.shift_start);
  const endValue = profile.shiftStart ? profile.shiftEnd : roster.shift_end;
  // Any recorded 8-hour day shift counts (owner decision 2026-12-08: the
  // employee file carries 09:00, 12:00 and 14:00 starts as well as 10/11).
  // A missing, overnight or other-length shift is left for HR to set.
  const ends = clock(endValue);
  const assigned =
    start !== null &&
    start >= EARLIEST_START &&
    start <= LATEST_START &&
    (!endValue || ends === start + REQUIRED);
  const sixDayWeek =
    fridayOnly &&
    plan !== "fixed" &&
    recorded.length === 1 &&
    start !== null &&
    ends === start + SIX_DAY_SHIFT;
  const newHire = dateOnly(profile.hiringDate || odoo.first_contract_date);
  const departed = dateOnly(profile.resignationDate || odoo.departure_date);
  const inactive =
    ["inactive", "resigned", "terminated"].includes(profile.status) ||
    odoo.active === false;
  const own = shiftOverride(override);
  if (own)
    return {
      department: name,
      plan: "fixed",
      shiftSource: "payroll_settings",
      exempt: Boolean(exempt),
      exemptFromLateness,
      inactive,
      hiredOn: newHire,
      departedOn: departed,
      requiredMinutes: own.required,
      graceMinutes: GRACE,
      start: own.start,
      latestStart: own.start,
      restDays: own.restDays,
      issues: [],
    };
  const issues = [];
  if (!plan) issues.push("unknown_department");
  const sectorPlan = departmentPlan(profile.sector);
  if (sectorPlan && departmentPlan(name) && sectorPlan !== departmentPlan(name))
    issues.push("department_plan_conflict");
  if (plan === "fixed" && !assigned) issues.push("shift_required");
  if (plan && plan !== "fixed" && !validDays && !fridayOnly)
    issues.push("rest_days_required");
  return {
    department: name,
    plan,
    exempt: Boolean(exempt),
    exemptFromLateness,
    inactive,
    hiredOn: newHire,
    departedOn: departed,
    shiftSource: "department",
    requiredMinutes: sixDayWeek ? SIX_DAY_SHIFT : REQUIRED,
    graceMinutes: GRACE,
    start:
      plan === "fixed" && assigned
        ? start
        : plan && plan !== "fixed"
          ? 600
          : null,
    latestStart:
      plan === "fixed" && assigned
        ? start
        : plan === "it"
          ? 720
          : plan === "rotating"
            ? 840
            : null,
    restDays:
      fridayOnly
        ? [FRIDAY]
        : plan === "fixed"
          ? [FRIDAY, SATURDAY]
          : plan && validDays
            ? rotatingDays
            : null,
    floatingRest: Boolean(fridayOnly && !sixDayWeek),
    issues,
  };
}

/** Cycle starts on the 20th, including when the end falls in the next year. */
export function attendanceCycle(day) {
  const monthStart = `${day.slice(0, 7)}-01`;
  const current =
    Number(day.slice(8, 10)) >= 20
      ? monthStart
      : `${addCalendarDays(monthStart, -1).slice(0, 7)}-01`;
  const next = addCalendarDays(current, 31).slice(0, 7);
  return { from: `${current.slice(0, 7)}-20`, to: `${next}-19` };
}

function leaveKind(leave) {
  const name = normalise(leave.type.name);
  if (/تبديل|swap/.test(name)) return "manual";
  if (/م[اأ]موري|\bmission\b|تدريب|training/.test(name)) return "manual";
  if (/بصم|fingerprint|missing punch/.test(name)) return "correction";
  if (/من المنزل|من البيت|work from home|\bwfh\b|remote work/.test(name))
    return "remote";
  if (/اذن|اذون|اذونات|permission/.test(name)) return "permission";
  if (/سنوي|annual|paid time off/.test(name)) return "annual";
  if (/رسمي|public holiday/.test(name)) return "holiday";
  if (/مرضي|sick/.test(name)) return "sick";
  return leave.type.away ? "manual" : "leave";
}

/** Use Odoo's duration where available. A translation or fraction of an Odoo
 * calendar day cannot establish the number of approved minutes on its own. */
function permissionDuration(leave) {
  if (leave.from !== leave.to) return null;
  if (Number.isFinite(leave.durationHours) && leave.durationHours > 0)
    return Math.round(leave.durationHours * 60);
  const duration = Date.parse(leave.endsAt) - Date.parse(leave.startsAt);
  return duration > 0 ? Math.round(duration / 60000) : null;
}

function permissionByDay(leaves) {
  const days = new Map();
  for (const leave of leaves) {
    if (leaveKind(leave) !== "permission") continue;
    const duration = permissionDuration(leave);
    for (let day = leave.from; day <= leave.to; day = addCalendarDays(day, 1)) {
      const current = days.get(day) ?? {
        minutes: 0,
        unknown: false,
        invalidUnit: false,
      };
      current.minutes += duration ?? 0;
      current.unknown ||= duration === null;
      current.invalidUnit ||=
        duration !== null && duration % PERMISSION_STEP !== 0;
      days.set(day, current);
    }
  }
  return days;
}

function punchesByWorkday(days) {
  const result = new Map();
  for (const day of days) {
    // Older receiver responses can supply first/last without a detailed array.
    const punches = day.punches?.length
      ? day.punches
      : [day.first, day.last]
          .filter(Boolean)
          .map((at) => ({ at, device: "", state: null }));
    for (const punch of punches) {
      const minute = clock(punch.at);
      if (minute === null) continue;
      const overnight = minute < DAY_START;
      const workday = overnight ? addCalendarDays(day.date, -1) : day.date;
      const entries = result.get(workday) ?? [];
      entries.push({
        ...punch,
        calendarDate: day.date,
        minute: minute + (overnight ? 1440 : 0),
      });
      result.set(workday, entries);
    }
  }
  for (const entries of result.values())
    entries.sort((a, b) => a.minute - b.minute);
  return result;
}

const weekdayOf = (date) => new Date(`${date}T12:00Z`).getUTCDay();

/**
 * The moving weekly rest day of a Friday-plus-rotating schedule, per
 * Saturday–Thursday week: Saturday when it was not worked; otherwise the first
 * day without punches or approved leave; otherwise Saturday again, which then
 * reads as a worked rest day. Matches how HR closed December 2026.
 *
 * A week whose Saturday lies outside the days read cannot be settled (the rest
 * may have been taken before them): its unpunched days are left to HR.
 */
function floatingRest(days, policy, punches, approved) {
  const result = new Map();
  if (!policy.floatingRest) return result;
  const weeks = new Map();
  for (const { date } of days) {
    const weekday = weekdayOf(date);
    if (weekday === FRIDAY) continue;
    const saturday = addCalendarDays(date, -((weekday + 1) % 7));
    const week = weeks.get(saturday) ?? [];
    week.push(date);
    weeks.set(saturday, week);
  }
  const employed = (date) =>
    (!policy.hiredOn || date >= policy.hiredOn) &&
    (!policy.departedOn || date < policy.departedOn);
  const covered = (date) =>
    approved.some(
      (leave) =>
        leave.from <= date &&
        date <= leave.to &&
        !["permission", "correction"].includes(leaveKind(leave)),
    );
  for (const [saturday, dates] of weeks) {
    const free = dates.filter(
      (date) =>
        employed(date) && !punches.get(date)?.length && !covered(date),
    );
    if (!dates.includes(saturday)) {
      for (const date of free) result.set(date, "unclear");
      continue;
    }
    result.set(
      free.includes(saturday) || !employed(saturday)
        ? saturday
        : (free[0] ?? saturday),
      "rest",
    );
  }
  return result;
}

function judgeDay(
  day,
  policy,
  punches,
  approved,
  permissions,
  { timeOffKnown, range, boundaryMissing, floating },
) {
  const date = day.date;
  const cycle = attendanceCycle(date);
  const required = policy.requiredMinutes ?? REQUIRED;
  const rests =
    policy.restDays?.includes(weekdayOf(date)) || floating === "rest";
  const first = punches[0];
  const last = punches.length > 1 ? punches.at(-1) : null;
  const worked = last ? Math.round(last.minute - first.minute) : null;
  // HR: a new starter's first cycle carries no punch or hours deduction.
  const newHire = Boolean(policy.hiredOn && policy.hiredOn >= cycle.from);
  // Nor does a leaver's last one (HR's policy §6–§8: "الجديد وغير النشط").
  const leaver = Boolean(
    policy.departedOn && policy.departedOn <= addCalendarDays(cycle.to, 1),
  );
  const result = {
    state: "review",
    reason: null,
    punches,
    newHire,
    leaver,
    basis: null,
    workedMinutes: worked,
    requiredMinutes: required,
    permissionMinutes: null,
    lateMinutes: null,
    earlyMinutes: null,
    shortMinutes: null,
    extraMinutes: null,
    deductionDays: null,
  };
  const mark = (state, reason = null, details = {}) => ({
    ...result,
    ...details,
    state,
    reason,
  });
  const exceptions = approved
    .filter((leave) => leave.from <= date && date <= leave.to)
    .map((leave) => ({ ...leave, kind: leaveKind(leave) }));
  const leaves = exceptions.filter((leave) =>
    ["annual", "sick", "holiday", "leave"].includes(leave.kind),
  );
  const dayOff =
    leaves.find((leave) => !leave.half && !leave.hours && leave.days >= 1) ??
    leaves[0];
  const half =
    dayOff &&
    (dayOff.half || (dayOff.from === dayOff.to && dayOff.days === 0.5));
  const current = date >= range.today;
  const awaitingSync =
    range.syncedThrough &&
    range.syncedThrough < `${addCalendarDays(date, 1)}T04:00`;
  // The source's auto-detected holidays depend on attendance volume and its old workweek.
  if (["future", "nodata"].includes(day.status))
    return mark("pending", "unsynced");
  if (policy.hiredOn && date < policy.hiredOn)
    return mark("out_of_scope", "before_hire", { requiredMinutes: 0 });
  if (policy.departedOn && date >= policy.departedOn)
    return mark("out_of_scope", "departed", { requiredMinutes: 0 });
  if (policy.exempt)
    return mark("out_of_scope", "exempt", { requiredMinutes: 0 });
  if (policy.inactive && !policy.departedOn)
    return mark("review", "employment_dates");
  if (exceptions.some((leave) => leave.kind === "manual"))
    return mark("review", "manual_exception");
  if (dayOff && !half && !dayOff.hours && dayOff.days >= 1) {
    return mark("leave", dayOff.kind, { requiredMinutes: 0 });
  }
  if (rests) {
    // Work on a rest day is overtime, offered to HR for approval.
    if (last && worked > 15 && !current && !awaitingSync)
      return mark("rest_day_work", "weekly_rest", {
        requiredMinutes: 0,
        extraMinutes: worked,
        basis: { rest: true },
      });
    return mark("off", "weekly_rest", {
      requiredMinutes: 0,
      basis: { rest: true },
    });
  }
  if (day.type === "holiday") return mark("review", "detected_holiday");
  if (exceptions.some((leave) => leave.kind === "remote"))
    return mark("remote", "approved_remote");
  if (policy.issues.length) return mark("review", policy.issues[0]);
  if (floating === "unclear" && !first)
    return mark("review", "rest_days_required");
  if (half && ["annual", "holiday"].includes(dayOff.kind))
    result.requiredMinutes = required / 2;
  else if (dayOff) return mark("review", "partial_leave");

  const permissionDay = permissions.get(date);
  const permission = permissionDay?.minutes ?? 0;
  if (permissionDay) {
    const cyclePermissions = [...permissions.entries()].filter(
      ([day]) => day >= cycle.from && day <= cycle.to,
    );
    if (cyclePermissions.some(([, entry]) => entry.unknown))
      return mark("review", "permission_duration");
    if (
      permission > PERMISSION_DAILY_LIMIT ||
      cyclePermissions.reduce((sum, [, entry]) => sum + entry.minutes, 0) >
        PERMISSION_CYCLE_LIMIT
    ) {
      return mark("review", "permission_limit");
    }
    if (permissionDay.invalidUnit) return mark("review", "permission_units");
  }
  result.permissionMinutes = permission;
  const skipLateness = Boolean(
    permission > 0 ||
      (half && dayOff.kind === "annual") ||
      policy.exemptFromLateness ||
      newHire ||
      leaver,
  );
  // What HR's punch edit for this day is judged against.
  result.basis = {
    required: result.requiredMinutes,
    permission,
    skipLateness,
    half: Boolean(half),
    rest: false,
  };
  const late =
    !first || skipLateness
      ? 0
      : policy.latestStart === null
        ? null
        : first.minute > policy.latestStart + GRACE
          ? Math.ceil(first.minute - policy.latestStart)
          : 0;
  if (current || boundaryMissing || awaitingSync) {
    return mark("pending", current ? "day_open" : "unsynced", {
      lateMinutes: timeOffKnown ? late : null,
    });
  }
  if (
    exceptions.some((leave) => leave.kind === "correction") &&
    (!last || worked <= 15)
  )
    return mark("review", "punch_correction");
  if (!first) {
    if (!policy.hiredOn && day.status === "none")
      return mark("review", "employment_dates");
    if (permission || half) return mark("review", "partial_leave_no_punch");
    return timeOffKnown
      ? mark("absent", null, { shortMinutes: result.requiredMinutes })
      : mark("review", "time_off_unavailable");
  }
  if (!last || worked <= 15)
    return timeOffKnown
      ? mark("missing_punch")
      : mark("review", "time_off_unavailable");

  const judged = judgeWorkedDay(policy, result.basis, first.minute, last.minute);
  const { state, reason, ...details } = judged;
  if (
    !timeOffKnown &&
    (details.shortMinutes || details.lateMinutes || details.earlyMinutes)
  )
    return mark("review", "time_off_unavailable", details);
  return mark(state, reason, details);
}

/**
 * Judge a day with two punches — the normal path, and HR's punch edit on a
 * closing (`basis` is the day's saved required minutes, permission and
 * lateness exemption). Minutes count from midnight; overnight is +1440.
 */
export function judgeWorkedDay(policy, basis, firstMinute, lastMinute) {
  const worked = Math.round(lastMinute - firstMinute);
  if (basis.rest)
    return {
      state: "rest_day_work",
      reason: "weekly_rest",
      workedMinutes: worked,
      extraMinutes: worked,
      requiredMinutes: 0,
      lateMinutes: null,
      shortMinutes: null,
      earlyMinutes: null,
      deductionDays: null,
    };
  const required = basis.required ?? policy.requiredMinutes ?? REQUIRED;
  const permission = basis.permission ?? 0;
  const late = basis.skipLateness
    ? 0
    : policy.latestStart === null || policy.latestStart === undefined
      ? null
      : firstMinute > policy.latestStart + GRACE
        ? Math.ceil(firstMinute - policy.latestStart)
        : 0;
  const short = Math.max(0, required - worked - permission);
  const extra = Math.max(0, worked + permission - required);
  const early =
    policy.plan === "fixed" &&
    policy.start !== null &&
    policy.start !== undefined &&
    !permission &&
    !basis.half
      ? Math.max(
          0,
          Math.ceil(
            policy.start + (policy.requiredMinutes ?? REQUIRED) - lastMinute,
          ),
        )
      : null;
  const details = {
    workedMinutes: worked,
    requiredMinutes: required,
    shortMinutes: short,
    extraMinutes: extra,
    lateMinutes: late,
    earlyMinutes: early,
    deductionDays: null,
  };
  if (late === null)
    return { state: "review", reason: "shift_required", ...details };
  if (late)
    return {
      state: "late",
      reason: null,
      ...details,
      deductionDays: late <= 30 ? 0.25 : 0.5,
    };
  if (short) return { state: "short_hours", reason: null, ...details };
  return { state: early ? "early" : "compliant", reason: null, ...details };
}

/** "HH:MM" on a workday → minutes; before 04:00 belongs to the night before. */
export function punchMinute(value) {
  const minute = clock(value);
  if (minute === null) return null;
  return minute < DAY_START ? minute + 1440 : minute;
}

export function evaluateAttendance({
  days,
  boundaryDay,
  boundaryMissing = false,
  range,
  policy,
  timeOff,
  odooId,
}) {
  const timeOffKnown = Boolean(
    odooId && timeOff && !timeOff.refreshError && !timeOff.attendanceTruncated,
  );
  const approved = (timeOff?.attendanceLeaves ?? timeOff?.leaves ?? []).filter(
    (leave) =>
      leave.odooEmployeeId === odooId &&
      leave.state === "validate" &&
      dateOnly(leave.from) &&
      dateOnly(leave.to),
  );
  const permissions = permissionByDay(approved);
  const punches = punchesByWorkday(boundaryDay ? [...days, boundaryDay] : days);
  const counts = {
    compliant: 0,
    issues: 0,
    review: 0,
    pending: 0,
    requiredMinutes: 0,
    workedMinutes: 0,
    shortMinutes: 0,
    extraMinutes: 0,
    permissionMinutes: 0,
  };
  const floating = floatingRest(days, policy, punches, approved);
  const evaluated = days.map((day) => {
    const cycle = attendanceCycle(day.date);
    const evaluation = judgeDay(
      day,
      policy,
      punches.get(day.date) ?? [],
      approved,
      permissions,
      {
        range,
        floating: floating.get(day.date),
        boundaryMissing: boundaryMissing && range.to === day.date,
        timeOffKnown:
          timeOffKnown &&
          (!timeOff.from || cycle.from >= timeOff.from) &&
          (!timeOff.to || cycle.to <= timeOff.to),
      },
    );
    const { state } = evaluation;
    if (state === "compliant") counts.compliant += 1;
    if (state === "review") counts.review += 1;
    if (state === "pending") counts.pending += 1;
    if (
      ["late", "early", "short_hours", "absent", "missing_punch"].includes(
        state,
      )
    )
      counts.issues += 1;
    if (
      [
        "compliant",
        "late",
        "early",
        "short_hours",
        "absent",
        "missing_punch",
      ].includes(state)
    ) {
      for (const key of [
        "requiredMinutes",
        "workedMinutes",
        "shortMinutes",
        "extraMinutes",
        "permissionMinutes",
      ])
        counts[key] += evaluation[key] ?? 0;
    }
    return { ...day, policy: evaluation };
  });
  return { days: evaluated, counts };
}
