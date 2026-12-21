/**
 * The yearly training plan — its shape, and the questions the page asks of it.
 *
 * Computed from Odoo by server/events/planner (Mosaed builds and changes it), or
 * uploaded as the file course-planner/web_plan.py exports. It is a proposal:
 * nothing in it has been created in Odoo, and dates are
 * plain KSA calendar days ("YYYY-MM-DD"), so nothing here converts a timezone.
 */

export class PlanValidationError extends Error {
  constructor(detail) {
    super('plan_invalid');
    this.status = 400;
    this.detail = detail;
  }
}

export const PLAN_STATUSES = ['existing', 'proposed', 'confirm', 'missing'];
const LIMITS = { rounds: 600, courses: 30, holidays: 80, instructors: 200, clashes: 200, gaps: 60, remarks: 60 };

const bad = (where) => {
  throw new PlanValidationError(where);
};
const text = (value, where, max = 160) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) bad(where);
  return value.trim();
};
const maybeText = (value, where, max = 300) => (value === null || value === undefined || value === '' ? null : text(value, where, max));
const number = (value, where) => {
  if (!Number.isFinite(value) || value < 0 || value > 100_000) bad(where);
  return Math.round(value);
};
const maybeNumber = (value, where) => (value === null || value === undefined ? null : number(value, where));
const day = (value, where) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) bad(where);
  const at = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value) bad(where);
  return value;
};
const maybeDay = (value, where) => (value === null || value === undefined ? null : day(value, where));
const list = (value, where, max) => {
  if (!Array.isArray(value) || value.length > max) bad(where);
  return value;
};
const span = (row, where) => {
  const start = day(row?.start, `${where}.start`);
  const end = day(row?.end, `${where}.end`);
  if (end < start) bad(`${where}.end`);
  return { start, end };
};

/** Whole or fractional: months, clients a month. */
const amount = (value, where) => {
  if (!Number.isFinite(value) || value < 0 || value > 100_000) bad(where);
  return Math.round(value * 10) / 10;
};

const entries = (value, where, max, read) => {
  const rows = Object.entries(value ?? {});
  if (typeof (value ?? {}) !== 'object' || Array.isArray(value) || rows.length > max) bad(where);
  return Object.fromEntries(rows.map(([key, row]) => [text(key, where), read(row, `${where}.${key}`)]));
};

/** The changes people asked for on top of the computed plan (server/events/planner). */
export function validateDraft(input) {
  const draft = input ?? {};
  return {
    pins: entries(draft.pins, 'draft.pins', 300, (pin, at) => ({
      ...(pin?.date ? { date: day(pin.date, `${at}.date`) } : {}),
      ...(pin?.who ? { who: text(pin.who, `${at}.who`) } : {}),
      ...(pin?.after ? { after: text(pin.after, `${at}.after`, 40) } : {}),
    })),
    gaps: entries(draft.gaps, 'draft.gaps', 60, number),
    closed: list(draft.closed ?? [], 'draft.closed', 100).map((c, i) => {
      const at = `draft.closed[${i}]`;
      if (day(c?.to, at) < day(c.from, at)) bad(at);
      return { from: c.from, to: c.to, name: text(c.name, at), who: maybeText(c.who, at) };
    }),
    policy: entries(draft.policy, 'draft.policy', 60, (value, at) => (['closed', 'work'].includes(value) ? value : bad(at))),
    moves: entries(draft.moves, 'draft.moves', 300, day),
    log: list(draft.log ?? [], 'draft.log', 5000).slice(-200).map((row, i) => (row && typeof row === 'object' && JSON.stringify(row).length <= 800 ? row : bad(`draft.log[${i}]`))),
  };
}

/** Rebuilds the plan from known fields only; anything malformed is a 400 naming the field. */
export function validatePlan(input) {
  if (!input || typeof input !== 'object' || input.version !== 1) bad('version');
  const year = input.year;
  if (!Number.isInteger(year) || year < 2020 || year > 2100) bad('year');
  const ids = new Set();
  const rounds = list(input.rounds, 'rounds', LIMITS.rounds).map((row, i) => {
    const at = `rounds[${i}]`;
    const id = text(row?.id, `${at}.id`, 60);
    if (ids.has(id)) bad(`${at}.id`);
    ids.add(id);
    if (!PLAN_STATUSES.includes(row.status)) bad(`${at}.status`);
    const time = row.time ? text(row.time, `${at}.time`, 5) : null;
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) bad(`${at}.time`);
    return {
      id,
      series: text(row.series, `${at}.series`),
      family: text(row.family, `${at}.family`, 40),
      status: row.status,
      ...span(row, at),
      // Python's weekday(): 0 is Monday.
      days: [...new Set(list(row.days, `${at}.days`, 7).map((d) => (Number.isInteger(d) && d >= 0 && d <= 6 ? d : bad(`${at}.days`))))],
      time,
      instructor: maybeText(row.instructor, `${at}.instructor`),
      gap: maybeNumber(row.gap, `${at}.gap`),
      registered: maybeNumber(row.registered, `${at}.registered`),
      expected: maybeNumber(row.expected, `${at}.expected`),
      note: maybeText(row.note, `${at}.note`, 500),
      remarks: list(row.remarks ?? [], `${at}.remarks`, LIMITS.remarks).map((r, j) => text(r, `${at}.remarks[${j}]`, 600)),
      courses: list(row.courses, `${at}.courses`, LIMITS.courses).map((course, j) => ({
        name: text(course?.name, `${at}.courses[${j}].name`),
        code: maybeText(course.code, `${at}.courses[${j}].code`, 40),
        ...span(course, `${at}.courses[${j}]`),
        lectures: number(course.lectures, `${at}.courses[${j}].lectures`),
        oldStart: maybeDay(course.oldStart, `${at}.courses[${j}].oldStart`),
        oldEnd: maybeDay(course.oldEnd, `${at}.courses[${j}].oldEnd`),
        // In Odoo, but with no lectures there yet: the plan gives it its first dates.
        unscheduled: course.unscheduled === true,
      })),
    };
  });
  if (!rounds.length) bad('rounds');
  return {
    version: 1,
    year,
    dataAsOf: day(input.dataAsOf, 'dataAsOf'),
    series: list(input.series, 'series', 60).map((s, i) => text(s, `series[${i}]`)),
    rounds,
    holidays: list(input.holidays, 'holidays', LIMITS.holidays).map((h, i) => ({
      name: text(h?.name, `holidays[${i}].name`),
      ...span(h, `holidays[${i}]`),
      country: maybeText(h.country, `holidays[${i}].country`, 4),
      closed: h.closed === true,
    })),
    instructors: list(input.instructors, 'instructors', LIMITS.instructors).map((p, i) => {
      const months = list(p?.months, `instructors[${i}].months`, 12);
      if (months.length !== 12) bad(`instructors[${i}].months`);
      return {
        name: text(p.name, `instructors[${i}].name`),
        months: months.map((n) => number(n, `instructors[${i}].months`)),
        parallel: number(p.parallel, `instructors[${i}].parallel`),
        usual: number(p.usual, `instructors[${i}].usual`),
      };
    }),
    clashes: list(input.clashes, 'clashes', LIMITS.clashes).map((c, i) => ({
      instructor: text(c?.instructor, `clashes[${i}].instructor`),
      a: text(c.a, `clashes[${i}].a`, 60),
      b: text(c.b, `clashes[${i}].b`, 60),
      first: day(c.first, `clashes[${i}].first`),
      sessions: number(c.sessions, `clashes[${i}].sessions`),
      certain: c.certain === true,
      note: maybeText(c.note, `clashes[${i}].note`, 600),
    })),
    gaps: list(input.gaps, 'gaps', LIMITS.gaps).map((g, i) => ({
      series: text(g?.series, `gaps[${i}].series`),
      runs: number(g.runs, `gaps[${i}].runs`),
      min: number(g.min, `gaps[${i}].min`),
      max: number(g.max, `gaps[${i}].max`),
      median: number(g.median, `gaps[${i}].median`),
      target: number(g.target, `gaps[${i}].target`),
    })),
    rates: list(input.rates ?? [], 'rates', LIMITS.gaps).map((r, i) => {
      const at = `rates[${i}]`;
      return {
        department: text(r?.department, `${at}.department`),
        ...Object.fromEntries(['runs', 'min', 'max', 'planned', 'expected'].map((key) => [key, number(r[key], `${at}.${key}`)])),
        ...Object.fromEntries(['rate', 'suggested', 'plan'].map((key) => [key, amount(r[key], `${at}.${key}`)])),
        note: text(r.note, `${at}.note`, 500),
      };
    }),
    remarks: list(input.remarks ?? [], 'remarks', LIMITS.remarks).map((r, i) => ({ topic: text(r?.topic, `remarks[${i}].topic`), text: text(r.text, `remarks[${i}].text`, 600) })),
    notPlanned: list(input.notPlanned, 'notPlanned', 60).map((s, i) => text(s, `notPlanned[${i}]`)),
    draft: validateDraft(input.draft),
  };
}

const fold = (value) => String(value ?? '').toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');

/** Every word of `q` must appear somewhere in the round; the other filters are exact. */
export function filterRounds(rounds, { q = '', series = '', instructor = '' } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return rounds.filter((row) => {
    if (series && row.series !== series) return false;
    if (instructor && row.instructor !== instructor) return false;
    if (!words.length) return true;
    const hay = fold([row.id, row.series, row.instructor, ...row.courses.flatMap((c) => [c.name, c.code])].join(' '));
    return words.every((word) => hay.includes(word));
  });
}

const monthKey = (year, month) => `${year}-${String(month).padStart(2, '0')}`;

/**
 * Twelve buckets, a round in the month it starts. One already running when the
 * year opens is listed in January, so no round of the plan is ever missing.
 */
export function roundsByMonth(rounds, year) {
  return Array.from({ length: 12 }, (_, i) => {
    const key = monthKey(year, i + 1);
    return rounds.filter((row) => row.start.slice(0, 7) === key || (i === 0 && row.start < key));
  });
}

export const holidaysInMonth = (holidays, year, month) => {
  const key = monthKey(year, month);
  return holidays.filter((h) => h.start.slice(0, 7) <= key && h.end.slice(0, 7) >= key);
};

/** Where a date range sits on the year, in percent, clipped to it. */
export function yearSpan(start, end, year) {
  const from = Date.UTC(year, 0, 1);
  const total = Date.UTC(year + 1, 0, 1) - from;
  const at = (value, extra) => Math.min(total, Math.max(0, Date.parse(`${value}T00:00:00Z`) + extra - from));
  const a = at(start, 0);
  const b = at(end, 86_400_000);
  return { offset: (a / total) * 100, width: ((b - a) / total) * 100 };
}

/** Packs overlapping rounds into the fewest rows, so bars never sit on each other. */
export function packLanes(rounds) {
  const lanes = [];
  for (const row of [...rounds].sort((x, y) => (x.start < y.start ? -1 : x.start > y.start ? 1 : 0))) {
    const lane = lanes.find((l) => l[l.length - 1].end < row.start);
    if (lane) lane.push(row);
    else lanes.push([row]);
  }
  return lanes;
}

export const movedCourses = (rounds) =>
  rounds.flatMap((round) => round.courses.filter((c) => c.unscheduled || (c.oldStart && (c.oldStart !== c.start || c.oldEnd !== c.end))).map((course) => ({ round, course })));
