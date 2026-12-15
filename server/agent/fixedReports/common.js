/**
 * Shared pieces of the fixed reports (./index.js): Cairo calendar days, how
 * figures read, and one way to call a tool as the person.
 *
 * A fixed report never lets a model write a figure. It reads the systems
 * through the same tools Mosaed uses (so the person's own rights still apply),
 * does its sums in code, and lays the result out in a set design.
 */

// ../tools.js is loaded when a report runs, not here: it lists the fixed_report tool
// itself (./index.js), so a static import would be a cycle.

export const TIMEZONE = 'Africa/Cairo';

/** 'YYYY-MM-DD' of `date` on Cairo's calendar. */
export function cairoDay(date = new Date(), timeZone = TIMEZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
}

/** 'HH:MM' of `date` on Cairo's clock. */
export function cairoTime(date = new Date(), timeZone = TIMEZONE) {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

export function addDays(day, count) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

const lastDayOf = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * The same day `months` months away, clamped to that month's length:
 * shiftMonths('2026-03-31', -1) → '2026-02-28'.
 */
export function shiftMonths(day, months) {
  const [y, m, d] = day.split('-').map(Number);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(d, lastDayOf(year, month))).padStart(2, '0')}`;
}

export const monthStart = (day) => `${day.slice(0, 8)}01`;
export const weekday = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();

const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/** «١٤ ديسمبر» → written with Western digits: «14 ديسمبر». */
export const dayLabel = (day) => `${Number(day.slice(8, 10))} ${MONTHS_AR[Number(day.slice(5, 7)) - 1]}`;
/** «الأحد 14 ديسمبر 2026». */
export const longDayLabel = (day) => `${DAYS_AR[weekday(day)]} ${dayLabel(day)} ${day.slice(0, 4)}`;
/** «ديسمبر 2026». */
export const monthLabel = (day) => `${MONTHS_AR[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
/** «1–14 ديسمبر» for a range inside one month, else «28 نوفمبر – 3 ديسمبر». */
export function rangeLabel(from, to) {
  if (from === to) return dayLabel(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8, 10))}–${dayLabel(to)}`;
  return `${dayLabel(from)} – ${dayLabel(to)}`;
}

/* ── figures ──────────────────────────────────────────────────────── */

export const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'string' ? Number(value.replace(/[,$%\s]/g, '')) : Number(value);
  return Number.isFinite(n) ? n : null;
};

/** «$12,650» (whole dollars from 100 up; below that «$40.20», or «$40» when whole). null → «—». */
export function usd(value) {
  const n = finite(value);
  if (n === null) return '—';
  const abs = Math.abs(n);
  const text = abs >= 100 ? Math.round(abs).toLocaleString('en-US') : Number.isInteger(Math.round(abs * 100) / 100) ? String(Math.round(abs)) : abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? '-' : ''}$${text}`;
}

/** «1,234». */
export function count(value) {
  const n = finite(value);
  return n === null ? '—' : Math.round(n).toLocaleString('en-US');
}

/** «13.3%» (one decimal, «.0» dropped). */
export function pct(value, digits = 1) {
  const n = finite(value);
  if (n === null) return '—';
  return `${Number(n.toFixed(digits))}%`;
}

/** Percent change from `before` to `now`, or null when it has no meaning. */
export function change(now, before) {
  const a = finite(now);
  const b = finite(before);
  if (a === null || b === null || b === 0) return null;
  return Math.round(((a - b) / Math.abs(b)) * 1000) / 10;
}

/** `part` as a percent of `whole`, or null. */
export function share(part, whole) {
  const a = finite(part);
  const b = finite(whole);
  if (a === null || b === null || b === 0) return null;
  return Math.round((a / b) * 1000) / 10;
}

/** «2.5 س» from hours. */
export function hours(value) {
  const n = finite(value);
  return n === null ? '—' : `${Number(n.toFixed(1))} س`;
}

/* ── tools ────────────────────────────────────────────────────────── */

/** Parses a tool's (unwrapped) answer: JSON text becomes an object; an { error } becomes a thrown Error. */
export function toolValue(output, name) {
  let value = output;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        value = JSON.parse(text);
      } catch {
        // Not JSON after all: hand the text back.
      }
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && (value.error || value.isError)) {
    const message = String(value.error?.message ?? value.error ?? 'error');
    throw Object.assign(new Error(`${name}: ${message}`), { code: 'tool_failed', tool: name });
  }
  return value;
}

/**
 * `call(name, args)` runs one of the person's own tools — the same list and
 * the same rights as when they ask Mosaed in chat — and returns its parsed
 * answer. Throws when the tool is missing (not theirs to use) or fails.
 */
export async function toolCaller(user, { app, chat } = {}) {
  const { toolDefinitionsFor, unwrap } = await import('../tools.js');
  const definitions = await toolDefinitionsFor(user, { chat });
  const byName = new Map(definitions.map((definition) => [definition.name, definition]));
  return async function call(name, args = {}) {
    const definition = byName.get(name);
    if (!definition) throw Object.assign(new Error(`${name} is not available to ${user?.name ?? 'this person'}.`), { code: 'tool_unavailable', tool: name });
    if (definition.write) throw Object.assign(new Error(`${name} changes data; a fixed report only reads.`), { code: 'tool_write', tool: name });
    return toolValue(unwrap(await definition.run(args, { user, app })), name);
  };
}
