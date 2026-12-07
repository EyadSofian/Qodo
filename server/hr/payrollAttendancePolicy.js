import { addCalendarDays, isIsoDate } from "../../shared/recruitment/sla.js";

const REQUIRED = 8 * 60;
const GRACE = 15;
const DAY_START = 4 * 60;
const PERMISSION_DAILY_LIMIT = 120;
const PERMISSION_CYCLE_LIMIT = 240;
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

export function policyFor(department, profile = {}, roster = {}, odoo = {}) {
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
  const start = clock(profile.shiftStart || roster.shift_start);
  const endValue = profile.shiftStart ? profile.shiftEnd : roster.shift_end;
  const assigned =
    [600, 660].includes(start) &&
    (!endValue || clock(endValue) === start + REQUIRED);
  const newHire = dateOnly(profile.hiringDate || odoo.first_contract_date);
  const departed = dateOnly(profile.resignationDate || odoo.departure_date);
  const inactive =
    ["inactive", "resigned", "terminated"].includes(profile.status) ||
    odoo.active === false;
  const issues = [];
  if (!plan) issues.push("unknown_department");
  const sectorPlan = departmentPlan(profile.sector);
  if (sectorPlan && departmentPlan(name) && sectorPlan !== departmentPlan(name))
    issues.push("department_plan_conflict");
  if (plan === "fixed" && !assigned) issues.push("shift_required");
  if (plan && plan !== "fixed" && !validDays) issues.push("rest_days_required");
  return {
    department: name,
    plan,
    exempt: Boolean(exempt),
    exemptFromLateness,
    inactive,
    hiredOn: newHire,
    departedOn: departed,
    requiredMinutes: REQUIRED,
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
      plan === "fixed"
        ? [FRIDAY, SATURDAY]
        : plan && validDays
          ? rotatingDays
          : null,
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
        duration !== null && ![60, 120].includes(duration);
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

function judgeDay(
  day,
  policy,
  punches,
  approved,
  permissions,
  { timeOffKnown, range, boundaryMissing },
) {
  const date = day.date;
  const cycle = attendanceCycle(date);
  const rests = policy.restDays?.includes(
    new Date(`${date}T12:00Z`).getUTCDay(),
  );
  const first = punches[0];
  const last = punches.length > 1 ? punches.at(-1) : null;
  const worked = last ? Math.round(last.minute - first.minute) : null;
  const result = {
    state: "review",
    reason: null,
    punches,
    workedMinutes: worked,
    requiredMinutes: REQUIRED,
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
  if (rests) return mark("off", "weekly_rest", { requiredMinutes: 0 });
  if (day.type === "holiday") return mark("review", "detected_holiday");
  if (exceptions.some((leave) => leave.kind === "remote"))
    return mark("remote", "approved_remote");
  if (policy.issues.length) return mark("review", policy.issues[0]);
  if (half && ["annual", "holiday"].includes(dayOff.kind))
    result.requiredMinutes = REQUIRED / 2;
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
  const skipLateness =
    permission > 0 ||
    (half && dayOff.kind === "annual") ||
    policy.exemptFromLateness ||
    (policy.hiredOn && policy.hiredOn >= cycle.from);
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

  const short = Math.max(0, result.requiredMinutes - worked - permission);
  const extra = Math.max(0, worked + permission - result.requiredMinutes);
  const early =
    policy.plan === "fixed" && policy.start !== null && !permission && !half
      ? Math.max(0, Math.ceil(policy.start + REQUIRED - last.minute))
      : null;
  const details = {
    shortMinutes: short,
    extraMinutes: extra,
    lateMinutes: late,
    earlyMinutes: early,
  };
  if (!timeOffKnown && (short || late || early))
    return mark("review", "time_off_unavailable", details);
  if (late === null) return mark("review", "shift_required", details);
  if (late)
    return mark("late", null, {
      ...details,
      deductionDays: late <= 30 ? 0.25 : 0.5,
    });
  if (short) return mark("short_hours", null, details);
  return mark(early ? "early" : "compliant", null, details);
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
