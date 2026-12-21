/**
 * Questions and changes on a plan draft. Every change is run through the
 * engine first: one that leaves its round unschedulable, or makes a new clash
 * for the event it moves, is refused with the nearest free dates instead.
 * A port of the tools in course-planner/agent.py.
 */

import { DAYS, NOT_A_PERSON, cleanName, dayOf, emptyDraft, familyOf, live, overlaps, seriesOf, toDay, toIso, weekday } from './engine.js';
import { clashNote, planRemarks, rates } from './notes.js';

export class Refused extends Error {}

const lower = (value) => String(value ?? '').toLowerCase().trim();
const dayName = (d) => DAYS[weekday(d)];
const endOf = (r) => (r.courses.length ? r.end : null);

export const showRound = (r) => ({
  id: r.id, series: r.series, start: toIso(r.start), day: dayName(r.start), end: endOf(r) === null ? null : toIso(r.end), instructor: r.who, days: r.days.map((d) => DAYS[d]), gapDays: r.gap, courses: r.courses.length, note: r.note || undefined,
});

export const showEvent = (p, e) => ({
  code: e.code, name: cleanName(e), series: seriesOf(e), start: toIso(dayOf(e.begin)), day: dayName(dayOf(e.begin)), end: toIso(dayOf(e.end)), instructor: e.who, registered: e.reg, package: p.chain(e).map((x) => x.code), started: dayOf(e.begin) <= p.today,
});

const showClash = (c) => ({ instructor: c.who, between: [c.a, c.b], sessions: c.n, first: toIso(c.first) });

// ---- reading
export function overview(p) {
  const placed = p.new.filter((r) => r.who);
  return {
    year: p.year,
    newRounds: placed.length,
    newCourses: placed.reduce((n, r) => n + r.courses.length, 0),
    roundsPerSeries: Object.fromEntries([...p.state.keys()].map((s) => [s, p.new.filter((r) => r.series === s).length])),
    targetGapDays: Object.fromEntries([...p.state].map(([s, z]) => [s, Math.round(z.target)])),
    withoutInstructor: p.new.filter((r) => !r.who).map(showRound),
    suggestedInstructors: p.new.filter((r) => r.note.includes('تأكيد')).map(showRound),
    certainClashes: p.clashes().filter((c) => c.sure).map((c) => ({ ...showClash(c), advice: clashNote(p, c) })),
    possibleClashes: { why: 'Odoo has no session length for these, 3 hours assumed; `advice` says what past sessions show', list: p.clashes().filter((c) => !c.sure).map((c) => ({ ...showClash(c), advice: clashNote(p, c) })) },
    proposedMovesOfOdooEvents: p.changes().map((c) => ({ code: c.code, name: c.name, registered: c.reg, odooStart: c.old ? toIso(c.old[0]) : null, proposedStart: toIso(c.new[0]), proposedEnd: toIso(c.new[1]), reason: c.why })),
    operationsSheetFrequency: { what: 'months between rounds: `suggested` by operations\' sheet from the registration rate, `plan` in this plan', departments: rates(p) },
    remarks: planRemarks(p),
    notPlanned: [...p.rounds.keys()].filter((s) => !p.state.has(s)),
    droppedChanges: p.stale.length ? { of: p.stale, why: 'Odoo changed since they were made (started, cancelled, or a newer round was added)' } : undefined,
    holidayNote: 'Eid dates are astronomical estimates and can move by a day.',
  };
}

export function search(p, { text = '', series = '', instructor = '', from = '', to = '' } = {}) {
  const has = (needle, ...hay) => lower(needle).split(/\s+/).filter(Boolean).every((w) => hay.join(' ').toLowerCase().includes(w));
  const span = (d) => (!from || toIso(d) >= from) && (!to || toIso(d) <= to);
  const a = p.new.filter((r) => has(text, r.id, r.series, ...r.courses.map((c) => c.name)) && has(series, r.series) && has(instructor, r.who ?? '') && span(r.start)).map(showRound);
  const b = [...p.events.values()]
    .filter((e) => live(e) && dayOf(e.end) >= p.today && has(text, e.code, e.name, seriesOf(e) ?? '') && has(series, seriesOf(e) ?? '') && has(instructor, e.who) && span(dayOf(e.begin)))
    .sort((x, y) => x.begin - y.begin)
    .map((e) => showEvent(p, e));
  return {
    newRounds: a.slice(0, 25), odooEvents: b.slice(0, 25), more: Math.max(0, a.length - 25) + Math.max(0, b.length - 25),
    ...(instructor && !a.length && !b.length ? { activeInstructors: teaching(p) } : {}),
    ...(from && to ? { holidays: p.cal.days.filter((h) => h.country && toIso(h.a) <= to && toIso(h.b) >= from).map((h) => ({ name: h.name, from: toIso(h.a), to: toIso(h.b), country: h.country, sessionsStop: h.policy === 'closed' })) } : {}),
  };
}

export function instructorOptions(p, make, roundId) {
  const r = needRound(p, roundId);
  return {
    round: showRound(r),
    options: p.alternatives(r.series, r.start).slice(0, 8).map((o) => {
      const draft = structuredClone(p.draft);
      draft.pins[r.id] = { ...draft.pins[r.id], who: o.who };
      const q = make(draft);
      const n = q.new.find((x) => x.id === r.id);
      return {
        instructor: o.who, covers: o.covers, missing: o.missing, taughtOffline: o.taughtOffline, start: n?.who ? toIso(n.start) : 'not free near this date',
        othersLeftWithoutInstructor: q.new.filter((x) => !x.who && x.id !== r.id && p.new.some((y) => y.id === x.id && y.who)).map((x) => x.id),
      };
    }),
  };
}

/** Who could take over a course that is in Odoo: they taught the same course since October 2025 and are free at every one of its sessions. */
export function courseInstructorOptions(p, code) {
  const e = needEvent(p, code);
  const since = toDay('2025-10-01');
  const family = familyOf(e);
  const options = teaching(p).filter((who) => who !== e.who).map((who) => {
    const taught = [...p.events.values()].filter((x) => x.who === who && live(x) && family && familyOf(x) === family && dayOf(x.begin) >= since).length;
    const busy = e.sessions.filter((s) => (p.booked.get(who) ?? []).some((b) => overlaps(s, b)) || p.cal.closed(dayOf(s[0]), who)).length;
    return { instructor: who, timesTaught: taught, sessionsTheyAreBusyIn: busy };
  });
  const able = options.filter((o) => o.timesTaught).sort((a, b) => a.sessionsTheyAreBusyIn - b.sessionsTheyAreBusyIn || b.timesTaught - a.timesTaught);
  return { course: showEvent(p, e), free: able.filter((o) => !o.sessionsTheyAreBusyIn).slice(0, 8), busy: able.filter((o) => o.sessionsTheyAreBusyIn).slice(0, 5), note: 'Only people who taught this course before. Which one is the person\'s choice.' };
}

// ---- finding what a request means
/** The date somebody meant: a given day, or a shift from the current start (so nobody, and no model, adds days by hand). */
export function newStart(p, start, { newDate, shiftDays }) {
  if (newDate && shiftDays) throw new Refused('give newDate or shiftDays, not both');
  if (!shiftDays) return newDate;
  if (!Number.isInteger(shiftDays) || Math.abs(shiftDays) > 366) throw new Refused('shiftDays must be a whole number of days');
  return toIso(start + shiftDays);
}

export function needRound(p, id) {
  const r = p.new.find((x) => lower(x.id) === lower(id));
  if (!r) throw new Refused(`no round ${id}; ids of that series: ${p.new.filter((x) => x.id.split('-')[0] === String(id).toUpperCase().split('-')[0]).map((x) => x.id).join(', ') || 'none'}`);
  return r;
}

export function needEvent(p, code) {
  const digits = String(code ?? '').replace(/\D/g, '');
  const e = digits ? p.byCode.get(`E${digits.padStart(5, '0')}`) : null;
  if (!e) throw new Refused(`no live event ${code} in Odoo`);
  if (dayOf(e.begin) <= p.today) throw new Refused(`${e.code} already started on ${toIso(dayOf(e.begin))}`);
  return e;
}

export function needDay(p, value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value)) || Number.isNaN(toDay(value)) || toIso(toDay(value)) !== value) throw new Refused(`${value} is not a date (YYYY-MM-DD)`);
  const d = toDay(value);
  if (d <= p.today || d > p.until + 366) throw new Refused(`${value} is not a future date within the plan`);
  return d;
}

export const teaching = (p) =>
  [...new Set([...p.events.values()].filter((e) => live(e) && toIso(dayOf(e.begin)) >= '2026').map((e) => e.who))].filter((w) => p.people.get(w)?.active && !NOT_A_PERSON.has(w)).sort();

export function needPerson(p, name) {
  const words = lower(name).split(/\s+/).filter(Boolean);
  if (!words.length) throw new Refused('no instructor named');
  let hits = [...p.people.values()].filter((x) => x.active && words.every((w) => x.name.toLowerCase().includes(w)));
  const whole = hits.filter((x) => words.every((w) => (x.name.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).includes(w)));
  if (whole.length === 1) hits = whole;
  if (hits.length !== 1) throw new Refused(`instructor "${name}": ${hits.length ? `several match: ${hits.slice(0, 6).map((x) => x.name).join(', ')}` : `no match. Names are stored in Latin letters; active ones: ${teaching(p).join(', ')}`}`);
  return hits[0];
}

/** A course cannot start before the one ahead of it in its package has ended. */
export function afterPrevious(p, e, day) {
  const chain = p.chain(e);
  const before = chain[chain.indexOf(e) - 1];
  if (before?.sessions.length && day <= dayOf(before.end)) throw new Refused(`the course before it in the package, ${before.code}, ends on ${toIso(dayOf(before.end))}`);
}

// ---- changes: each edits the draft in place and returns the round or event it is about
const CHANGES = {
  move_round(p, d, { id, ...to }) {
    const r = needRound(p, id);
    d.pins[r.id] = { ...d.pins[r.id], date: toIso(needDay(p, newStart(p, r.start, to))), after: p.rounds.get(r.series).at(-1).code };
    return r.id;
  },
  move_event(p, d, { id, ...to }) {
    const e = needEvent(p, id);
    const day = needDay(p, newStart(p, dayOf(e.begin), to));
    afterPrevious(p, e, day);
    d.moves[e.code] = toIso(day);
    return e.code;
  },
  set_instructor(p, d, { id, instructor }) {
    const r = needRound(p, id);
    d.pins[r.id] = { ...d.pins[r.id], who: needPerson(p, instructor).name, after: p.rounds.get(r.series).at(-1).code };
    return r.id;
  },
  set_gap(p, d, { series, days }) {
    const s = [...p.state.keys()].find((x) => lower(x) === lower(series));
    if (!s) throw new Refused(`unknown series; use one of ${[...p.state.keys()].join(' | ')}`);
    const { lo, hi } = p.state.get(s);
    if (!Number.isInteger(days) || days < lo || days > hi) throw new Refused(`${s} has only run between ${lo} and ${hi} days apart`);
    d.gaps[s] = days;
    return s;
  },
  close_days(p, d, { from, to, reason, instructor }) {
    const a = needDay(p, from);
    const b = needDay(p, to || from);
    if (b < a || b - a > 60) throw new Refused('the range must run forward and be 60 days at most');
    if (d.closed.length >= 100) throw new Refused('too many closed ranges in this draft');
    d.closed.push({ from: toIso(a), to: toIso(b), name: String(reason || 'إجازة').slice(0, 120), who: instructor ? needPerson(p, instructor).name : null });
    return null;
  },
  holiday_policy(p, d, { holiday, stopsSessions }) {
    const names = [...new Set(p.cal.days.filter((h) => h.country).map((h) => h.name))];
    if (!names.includes(holiday)) throw new Refused(`unknown holiday; use one of ${names.join(' | ')}`);
    if (typeof stopsSessions !== 'boolean') throw new Refused('stopsSessions must be true or false');
    d.policy[holiday] = stopsSessions ? 'closed' : 'work';
    return holiday;
  },
};
export const CHANGE_ACTIONS = Object.keys(CHANGES);

export function difference(a, b) {
  const [x, y] = [a, b].map((p) => new Map(p.new.map((r) => [r.id, r])));
  const rounds = [];
  for (const id of new Set([...x.keys(), ...y.keys()])) {
    const [o, n] = [x.get(id), y.get(id)];
    if (!o || !n) rounds.push({ id, change: n ? 'added' : 'dropped (outside the year)', start: toIso((n ?? o).start) });
    else if (o.start !== n.start || o.who !== n.who || endOf(o) !== endOf(n)) {
      rounds.push({
        id, change: o.who && !n.who ? 'lost its instructor, not schedulable' : o.start !== n.start ? 'moved' : o.who !== n.who ? 'instructor' : 'same start, later sessions shifted',
        oldStart: toIso(o.start), newStart: toIso(n.start), day: dayName(n.start), newEnd: endOf(n) === null ? null : toIso(n.end), oldInstructor: o.who, newInstructor: n.who, note: n.note || undefined,
      });
    }
  }
  const events = [];
  for (const [id, n] of b.events) {
    const o = a.events.get(id);
    if (!o || (o.begin === n.begin && JSON.stringify(o.sessions) === JSON.stringify(n.sessions))) continue;
    const odoo = b.before.get(id);
    events.push({ code: n.code, name: cleanName(n), registered: n.reg, odooStart: odoo.length ? toIso(dayOf(odoo[0][0])) : null, oldStart: toIso(dayOf(o.begin)), newStart: toIso(dayOf(n.begin)), day: dayName(dayOf(n.begin)), newEnd: toIso(dayOf(n.end)) });
  }
  return { rounds, events };
}

const problems = (p) => new Set([...p.clashes().map((c) => `${c.who}: ${c.a} × ${c.b}`), ...p.new.filter((r) => !r.who).map((r) => `${r.id}: ${r.note}`)]);
const minus = (a, b) => [...a].filter((x) => !b.has(x)).sort();

/** Up to three workable dates near `want`, by trying them. */
export function nearbyDates(p, want, works) {
  const out = [];
  for (const o of Array.from({ length: 36 }, (_, i) => i - 14).sort((a, b) => Math.abs(a) - Math.abs(b))) {
    const day = want + o;
    if (!o || day <= p.today) continue;
    if (works(day)) out.push(day);
    if (out.length === 3) break;
  }
  return out.sort((a, b) => a - b).map((d) => `${toIso(d)} ${dayName(d)}`);
}

/** Runs one change. → { draft: the new one or null, result: what the model reads }. `make(draft)` builds a Planner on the same data. */
export function applyChange(make, draft, action, args = {}) {
  const p = make(draft);
  const d = { ...emptyDraft(), ...structuredClone(draft ?? {}) };
  let target;
  try {
    if (!Object.hasOwn(CHANGES, action)) throw new Refused(`unknown action; use one of ${CHANGE_ACTIONS.join(', ')}`);
    target = CHANGES[action](p, d, args);
  } catch (error) {
    if (error instanceof Refused) return { draft: null, result: { ok: false, reason: error.message } };
    throw error;
  }
  const asked = action === 'move_round' ? d.pins[target].date : action === 'move_event' ? d.moves[target] : null;
  const q = make(d);
  const had = problems(p);
  const fresh = minus(problems(q), had);
  const mine = (list) => list.filter((x) => x.includes(target));
  let why = null;
  if (action === 'move_round' || action === 'set_instructor') {
    const r = q.new.find((x) => x.id === target);
    if (!r?.who) why = r ? r.note : 'outside the plan';
  } else if (action === 'move_event' && mine(fresh).length) why = mine(fresh).join('; ');
  if (why) {
    const freeDates = action === 'set_instructor' ? [] : nearbyDates(p, toDay(asked), (day) => {
      const t = structuredClone(d);
      if (action === 'move_round') t.pins[target].date = toIso(day);
      else t.moves[target] = toIso(day);
      const x = make(t);
      if (action === 'move_round') return x.new.some((r) => r.id === target && r.who);
      return dayOf(x.byCode.get(target).begin) === day && !mine(minus(problems(x), had)).length;
    });
    return { draft: null, result: { ok: false, reason: why, freeDates } };
  }
  const { rounds, events } = difference(p, q);
  const got = action === 'move_event' ? toIso(dayOf(q.byCode.get(target).begin)) : null;
  const affected = new Map(events.map((c) => q.byCode.get(c.code)).filter(Boolean).map((e) => [e.group ?? `e${e.id}`, e.reg]));
  return {
    draft: d,
    result: {
      ok: true, planRoundsChanged: rounds.slice(0, 40), odooEventsChangedInPlanOnly: events, registeredClientsAffected: [...affected.values()].reduce((a, b) => a + b, 0),
      newProblems: fresh, solved: minus(had, problems(q)), ...(got && got !== asked ? { note: `${asked} is not a session day; it starts on ${got}` } : {}),
    },
  };
}
