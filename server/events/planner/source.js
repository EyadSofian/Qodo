/**
 * What the planner reads from Odoo, in one snapshot kept for ten minutes: an
 * edit needs the whole history (gaps, habits, clashes), not one event. Reads
 * only.
 */

import { existingFields, readGroup, searchRead } from '../../odoo.js';

const EVENT_FIELDS = ['name', 'code', 'active', 'date_begin', 'date_end', 'stage_id', 'instructor_id', 'attendance_method', 'event_type', 'related_group_id', 'total_lectures_number', 'session_duration', 'week_day_ids'];
const FRESH_MS = 10 * 60_000;
const context = { active_test: false, lang: 'en_US' };

async function pages(model, domain, fields) {
  const rows = [];
  for (;;) {
    const page = await searchRead(model, domain, fields, { limit: 2000, offset: rows.length, order: 'id', context });
    rows.push(...page);
    if (page.length < 2000) return rows;
  }
}

export async function pullSnapshot(today) {
  const fields = await existingFields('event.event', EVENT_FIELDS);
  const missing = EVENT_FIELDS.filter((f) => !fields.includes(f));
  if (missing.length) throw new Error(`odoo_schema_changed: event.event ${missing.join(', ')}`);
  const [events, tracks, stages, weekdays, regs, instructors] = await Promise.all([
    pages('event.event', [['active', 'in', [true, false]]], fields),
    pages('event.track', [['date', '>=', '2024-10-01']], ['event_id', 'date', 'duration', 'stage_id']),
    searchRead('event.stage', [], ['name'], { context }),
    searchRead('week.day', [], ['name', 'number'], { context }),
    readGroup('event.registration', [['state', 'in', ['open', 'done']]], ['event_id'], ['event_id']),
    searchRead('hr.employee', ['|', ['is_instructor', '=', true], ['department_id.name', 'ilike', 'Instructor'], ['active', 'in', [true, false]]], ['name', 'active', 'job_title', 'country_id'], { context }),
  ]);
  // Only the dates of time off, never the reason. An account that may not read leave plans without it.
  const leaves = await searchRead('hr.leave', [['employee_id', 'in', instructors.map((i) => i.id)], ['date_to', '>=', today], ['state', 'not in', ['refuse', 'cancel']]], ['employee_id', 'date_from', 'date_to'], { context }).catch(() => []);
  return { events, tracks, stages, weekdays, regs, instructors, leaves };
}

export const ksaToday = (now = Date.now()) => new Date(now + 3 * 3_600_000).toISOString().slice(0, 10);

let cached = null;
export function clearSnapshot() {
  cached = null;
}

/** → { data, today }. `fresh` skips the cache: always before anything is written to Odoo. */
export async function snapshot({ fresh = false, now = Date.now(), pull = pullSnapshot } = {}) {
  const today = ksaToday(now);
  if (fresh || !cached || cached.today !== today || now - cached.at > FRESH_MS) {
    const entry = { at: now, today, data: pull(today) };
    cached = entry;
    entry.data.catch(() => {
      if (cached === entry) cached = null;
    });
  }
  const entry = cached;
  return { today: entry.today, data: await entry.data };
}
