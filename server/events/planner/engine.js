/**
 * The training plan's engine: rounds, gaps, instructors, holidays and the
 * next year's schedule, computed from what Odoo holds. Deterministic — no
 * model, no I/O and no writes. A port of course-planner/engine.py (Operation
 * AI); server/coursePlanner.test.js holds both to the same answers.
 *
 * A draft (`{ pins, gaps, closed, policy, moves, log }`) holds every change
 * somebody asked for; `new Planner(data, draft)` recomputes the whole year.
 *
 * Dates are whole numbers: days since 1970 and, for a session, minutes since
 * 1970 on the KSA clock (UTC+3, no daylight saving). Weekdays count from
 * Monday = 0, as Odoo's `week.day` numbers do.
 */

import { CALENDAR } from './calendar.js';

const MIN = 1440;
const KSA = 180;
export const emptyDraft = () => ({ pins: {}, gaps: {}, closed: [], policy: {}, moves: {}, log: [] });

export const DAYS = ['الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت', 'الأحد'];
const NOT_A_ROUND = /lms|test|cancel|recorded|preparation|templat|\bb8\b|electrical systems|copy|wrong|webinar|exam|simul|workshop|free|مجان/i;
export const NOT_A_PERSON = new Set(['Administrator', 'Engosoft Instructors Team', 'ELC Pilot Instructor']);
/** Who operations list as current when a series has more than one instructor. */
const CURRENT = { PMP: ['Zidan', 'Ayman'], 'Interior Online - مسائي': ['YEHIA', 'HALA'], 'Interior Online - صباحي': ['Menna', 'YEHIA'] };
const PREFIX = {
  Automotive: 'AUTO', 'BIM Architecture': 'BIMA', 'BIM MEP': 'BIMM', 'BIM Structure': 'BIMS', Electrical: 'ELEC', Mechanical: 'MECH', PRIMAVERA: 'PRIM',
  'Interior Offline - صباحي': 'INOFFM', 'Interior Offline - عصر': 'INOFFA', 'Interior Offline - مسائي': 'INOFFE', 'Interior Online - صباحي': 'INONM', 'Interior Online - مسائي': 'INONE',
};
const FAMILY = /sketch|ai tools|autocad|3ds?\s*max|photoshop|interior design (?:advanced|applic)|fundam?entals|revit|navisworks|hvac|fire|plumb|shop drawing|lighting|power|light current|automotive|pmp|cfm|cmrp|primavera|rmp/i;

/** What a course is about, whatever its exact name. */
export const familyOf = (e) => e.name.match(FAMILY)?.[0].toLowerCase();

export const toDay = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
export const toIso = (day) => new Date(day * 86_400_000).toISOString().slice(0, 10);
export const weekday = (day) => (((day + 3) % 7) + 7) % 7;
const dayOf = (minute) => Math.floor(minute / MIN);
export const clockOf = (minute) => `${String(Math.floor((minute % MIN) / 60)).padStart(2, '0')}:${String(Math.floor(minute % 60)).padStart(2, '0')}`;
/** Odoo's naive UTC "YYYY-MM-DD HH:MM:SS" ↔ KSA minutes. */
const local = (value) => Date.parse(`${value.replace(' ', 'T')}Z`) / 60_000 + KSA;
export const toOdoo = (minute) => new Date((minute - KSA) * 60_000).toISOString().slice(0, 19).replace('T', ' ');
const squash = (value) => String(value || '').replace(/\s+/g, ' ').trim();

export const live = (e) => e.active && e.stage !== 'Cancelled' && !NOT_A_ROUND.test(e.name);
const gap = (a, b) => dayOf(b.begin) - dayOf(a.begin);
const gaps = (rows) => rows.slice(1).map((row, i) => gap(rows[i], row));
export const cleanName = (e) => e.name.replace(/[\s\-–]*\d{4}\s*$/, '').replace(/^[ -]+|[ -]+$/g, '');
const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
/** Half to even, as Python rounds. */
const round = (x) => {
  const low = Math.floor(x);
  const rest = x - low;
  return rest > 0.5 || (rest === 0.5 && low % 2 !== 0) ? low + 1 : low;
};
const last = (list) => list[list.length - 1];
const push = (map, key, ...values) => {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(...values);
};
export const overlaps = (a, b) => a[0] < b[0] + b[1] * 60 && b[0] < a[0] + a[1] * 60;

/** Trainees are in Saudi Arabia, so its closures bind everybody; Egyptian ones bind instructors in Egypt. */
class Calendar {
  constructor(draft, people, leaves, calendar) {
    this.people = people;
    this.days = [
      ...calendar.days.map((d) => ({ name: d.name, country: d.country, a: toDay(d.from), b: toDay(d.to), policy: draft.policy[d.name] ?? d.policy })),
      ...draft.closed.map((c) => ({ name: c.name, country: c.who ? null : 'SA', who: c.who || undefined, a: toDay(c.from), b: toDay(c.to), policy: 'closed' })),
      ...leaves.map((l) => ({ name: 'إجازة المحاضر', country: null, who: squash(l.employee_id[1]), a: dayOf(local(l.date_from)), b: dayOf(local(l.date_to)), policy: 'closed' })),
    ];
    this.quiet = calendar.quiet.map((q) => ({ name: q.name, a: toDay(q.from), b: toDay(q.to) }));
  }

  on(d, who) {
    const country = this.people.get(who)?.country;
    return this.days.filter((h) => h.a <= d && d <= h.b && (h.who ? h.who === who : h.country === 'SA' || h.country === country));
  }

  closed(d, who) {
    return this.on(d, who).find((h) => h.policy === 'closed')?.name ?? null;
  }

  noStart(d, who) {
    return this.quiet.find((q) => q.a <= d && d <= q.b)?.name ?? this.on(d, who)[0]?.name ?? null;
  }
}

function readPeople(rows) {
  const out = new Map();
  for (const row of rows) {
    const name = squash(row.name);
    const job = squash(row.job_title);
    const from = row.country_id?.[1];
    const country = from ? (from.includes('Saudi') ? 'SA' : from.includes('Egypt') ? 'EG' : from) : job.toUpperCase().includes('KSA') ? 'SA' : 'EG';
    out.set(name, { id: row.id, name, job, active: row.active, country, assumed: !from && !job.toUpperCase().includes('KSA') });
  }
  return out;
}

function readEvents(data) {
  const stage = new Map(data.stages.map((s) => [s.id, s.name]));
  const number = new Map(data.weekdays.map((w) => [w.id, w.number]));
  const regs = new Map(data.regs.filter((r) => r.event_id).map((r) => [r.event_id[0], r.__count]));
  const events = new Map();
  for (const e of data.events) {
    events.set(e.id, {
      id: e.id, code: e.code || '', name: squash(e.name), begin: local(e.date_begin), end: local(e.date_end), stage: stage.get(e.stage_id?.[0]),
      who: squash(e.instructor_id ? e.instructor_id[1] : '?'), mode: e.attendance_method, kind: e.event_type, group: e.related_group_id?.[0] ?? null,
      groupName: e.related_group_id?.[1] ?? '', lectures: e.total_lectures_number || 0, hours: e.session_duration || 0,
      days: e.week_day_ids.map((w) => number.get(w)).sort((a, b) => a - b), reg: regs.get(e.id) ?? 0, active: e.active, guessed: false, sessions: [],
    });
  }
  for (const t of data.tracks) {
    const e = events.get(t.event_id?.[0]);
    if (!e || !t.date || ['Cancelled', 'Refused'].includes(t.stage_id?.[1])) continue;
    e.sessions.push([local(t.date), t.duration || 3]);
    if (!t.duration) e.guessed = true;
  }
  for (const e of events.values()) e.sessions.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return events;
}

export function seriesOf(e) {
  const x = e.name.toLowerCase();
  if (x.includes('sketch')) {
    const h = (e.begin % MIN) / 60;
    const off = e.mode === 'offline';
    const shift = h < 13 ? 'صباحي' : off && [4, 5].includes(weekday(dayOf(e.begin))) && h < 17.5 ? 'عصر' : 'مسائي';
    return `Interior ${off ? 'Offline' : 'Online'} - ${shift}`;
  }
  if (x.includes('bim fund')) {
    const where = `${x} ${e.groupName.toLowerCase()}${e.who.includes('Adham') ? ' mep' : ''}`;
    return where.includes('mep') ? 'BIM MEP' : where.includes('struct') ? 'BIM Structure' : 'BIM Architecture';
  }
  for (const [key, name] of [['lighting', 'Electrical'], ['hvac', 'Mechanical'], ['automotive', 'Automotive']]) if (x.includes(key)) return name;
  for (const key of ['pmp', 'cfm', 'cmrp', 'primavera', 'rmp']) if (new RegExp(`\\b${key}`).test(x)) return key.toUpperCase();
  return null;
}

/** A round = one run of a course, or of a package (dated by its first course). */
function findRounds(events) {
  const found = new Map();
  const [from, to] = [toDay('2026-01-01'), toDay('2026-12-01')];
  for (const e of events.values()) {
    const d = dayOf(e.begin);
    if (!live(e) || e.kind !== 'individual' || (from <= d && d < to && !e.reg)) continue;
    const s = seriesOf(e);
    if (s) push(found, s, e);
  }
  for (const [s, rows] of found) {
    rows.sort((a, b) => a.begin - b.begin);
    let kept = [];
    for (const e of rows) {
      const n = kept.length ? gap(last(kept), e) : 99;
      if (dayOf(e.begin) < from && n <= 3 && (e.who === last(kept).who || !n)) {
        if (e.reg > last(kept).reg) kept[kept.length - 1] = e;
        continue;
      }
      if (n > 300) kept = [];
      kept.push(e);
    }
    found.set(s, kept);
  }
  return found;
}

/** Median of the last four gaps, pulled toward the median of all series: less so the longer the history. */
function nextGap(history, pool) {
  const n = history.length;
  return n ? (n * median(history.slice(-4)) + 2 * median(pool)) / (n + 2) : median(pool);
}

/** The most runs open on one day. */
const together = (runs) => Math.max(0, ...runs.map(([s]) => runs.filter(([a, b]) => a <= s && s <= b).length));

export class Planner {
  /**
   * `data` is what ./source.js reads from Odoo; `today` an ISO date. With
   * `plan: false` nothing is repaired or scheduled: just Odoo as it is, plus
   * the draft's moves, each event keeping exactly the sessions it has. `who`
   * (`{ code, name }`) tries another instructor on one event.
   */
  constructor(data, draft, { today, year, calendar = CALENDAR, plan = true, who = null } = {}) {
    this.draft = { ...emptyDraft(), ...structuredClone(draft ?? {}) };
    this.today = toDay(today);
    this.year = year ?? Math.max(Number(today.slice(0, 4)) + (Number(today.slice(5, 7)) > 6 ? 1 : 0), 2027);
    this.until = toDay(`${this.year}-12-31`);
    this.exact = !plan;
    this.people = readPeople(data.instructors);
    this.cal = new Calendar(this.draft, this.people, data.leaves, calendar);
    this.events = readEvents(data);
    this.byCode = new Map([...this.events.values()].filter((e) => e.code && live(e)).map((e) => [e.code, e]));
    if (who) this.byCode.get(who.code).who = who.name;
    this.before = new Map([...this.events.values()].map((e) => [e.id, [...e.sessions]]));
    this.why = new Map();
    /** Changes of the draft that no longer fit what Odoo holds; they are skipped, and said. */
    this.stale = [];
    for (const [code, day] of Object.entries(this.draft.moves)) {
      const e = this.byCode.get(code);
      if (!e || dayOf(e.begin) <= this.today) this.stale.push(code);
      else this.move(e, toDay(day));
    }
    this.new = [];
    if (plan) this.repair();
    this.rounds = findRounds(this.events);
    if (plan) this.schedule();
  }

  // ---- sessions
  lay(start, lectures, days, clock, hours = 3, who = null) {
    const out = [];
    for (let d = start; out.length < lectures && d - start < 500; d += 1) if (days.includes(weekday(d)) && !this.cal.closed(d, who)) out.push([d * MIN + clock, hours]);
    return out;
  }

  chain(e) {
    if (!e.group) return [e];
    const rows = [...this.events.values()].filter((x) => x.group === e.group && live(x)).sort((a, b) => a.begin - b.begin || a.id - b.id);
    return rows.length ? rows : [e];
  }

  put(e, sessions, why) {
    e.sessions = [...sessions].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    e.begin = e.sessions[0][0];
    e.end = last(e.sessions)[0] + last(e.sessions)[1] * 60;
    this.why.set(e.id, why);
  }

  count(e) {
    return (this.exact ? e.sessions.length || e.lectures : e.lectures || e.sessions.length) || 1;
  }

  /** Every later course of the package starts after the one before it; one that is already late enough stays. */
  tail(chain, i, floor, why) {
    let from = floor;
    for (const e of chain.slice(i)) {
      if (dayOf(e.begin) < from) this.put(e, this.lay(from, this.count(e), e.days.length ? e.days : chain[0].days, e.begin % MIN, e.hours || 3, e.who), why);
      from = Math.max(from, dayOf(e.sessions.length ? last(e.sessions)[0] : e.begin) + 1);
    }
  }

  move(e, start) {
    const chain = this.chain(e);
    this.put(e, this.lay(start, this.count(e), e.days.length ? e.days : [weekday(start)], e.begin % MIN, e.hours || 3, e.who), 'تعديل مطلوب');
    this.tail(chain, chain.indexOf(e) + 1, dayOf(last(e.sessions)[0]) + 1, `بعد تحريك ${e.code}`);
  }

  /** What Odoo holds and cannot run as it is: sessions on closed days, and package courses that overlap. */
  repair() {
    const done = new Set();
    for (const e of [...this.events.values()].sort((a, b) => a.begin - b.begin)) {
      if (done.has(e.id) || !live(e) || dayOf(e.end) < this.today) continue;
      const chain = this.chain(e);
      chain.forEach((x) => done.add(x.id));
      chain.forEach((x, i) => {
        const bad = x.sessions.filter((s) => dayOf(s[0]) >= this.today && this.cal.closed(dayOf(s[0]), x.who));
        if (bad.length && x.kind === 'individual') {
          const keep = x.sessions.filter((s) => !bad.includes(s));
          const days = x.days.length ? x.days : [...new Set(x.sessions.map((s) => weekday(dayOf(s[0]))))];
          const [at, hours] = last(x.sessions);
          const more = this.lay(dayOf(last(keep.length ? keep : bad)[0]) + 1, bad.length, days, at % MIN, hours, x.who);
          this.put(x, [...keep, ...more], `محاضرات في ${this.cal.closed(dayOf(bad[0][0]), x.who)}`);
        }
        if (x.sessions.length && i + 1 < chain.length && dayOf(chain[i + 1].begin) >= this.today) this.tail(chain, i + 1, dayOf(last(x.sessions)[0]) + 1, `لازم يبدأ بعد نهاية ${x.code}`);
      });
    }
  }

  /** Existing Odoo events whose dates the draft changes. */
  changes() {
    const out = [];
    for (const e of this.events.values()) {
      const old = this.before.get(e.id);
      if (!this.why.has(e.id) || JSON.stringify(old) === JSON.stringify(e.sessions)) continue;
      out.push({ event: e, code: e.code, name: cleanName(e), who: e.who, reg: e.reg, why: this.why.get(e.id), old: old.length ? [dayOf(old[0][0]), dayOf(last(old)[0])] : null, new: [dayOf(e.begin), dayOf(e.end)] });
    }
    return out.sort((a, b) => a.new[0] - b.new[0] || a.new[1] - b.new[1]);
  }

  /** The same instructor in two sessions at the same time, new rounds included. */
  clashes() {
    const by = new Map();
    for (const e of this.events.values()) if (live(e) && !NOT_A_PERSON.has(e.who)) push(by, e.who, ...e.sessions.filter((s) => dayOf(s[0]) >= this.today).map((s) => [s, e.code || `#${e.id}`, e.guessed]));
    for (const r of this.new) push(by, r.who, ...r.courses.flatMap((c) => c.sessions.map((s) => [s, r.id, false])));
    const out = new Map();
    for (const [who, rows] of by) {
      rows.sort((a, b) => a[0][0] - b[0][0]);
      rows.forEach((x, i) => {
        for (const y of rows.slice(i + 1)) {
          if (y[0][0] >= x[0][0] + x[0][1] * 60) break;
          if (x[1] === y[1]) continue;
          const [a, b] = [x[1], y[1]].sort();
          const key = `${who}|${a}|${b}`;
          const at = Math.max(x[0][0], y[0][0]);
          if (!out.has(key)) out.set(key, { who, a, b, n: 0, at, sure: true });
          const row = out.get(key);
          row.n += 1;
          // Only the length of the one that starts first decides whether they meet.
          if (x[2] && y[0][0] > x[0][0]) row.sure = false;
        }
      });
    }
    return [...out.values()].sort((a, b) => a.at - b.at).map(({ at, ...row }) => ({ ...row, first: dayOf(at) }));
  }

  // ---- schedule
  static rid(series, n) {
    return `${PREFIX[series] ?? series}-${String(n).padStart(2, '0')}`;
  }

  /** The pin on a round. Round ids count from the last round in Odoo, so a pin made before a new one was added there no longer means the same round. */
  pin(id, series) {
    const pin = this.draft.pins[id];
    if (!pin) return {};
    if (pin.after && pin.after !== last(this.rounds.get(series)).code) {
      if (!this.stale.includes(id)) this.stale.push(id);
      return {};
    }
    return pin;
  }

  schedule() {
    const pool = [...this.rounds.values()].flatMap((rows) => gaps(rows).slice(-6));
    this.booked = new Map();
    for (const e of this.events.values()) if (live(e)) push(this.booked, e.who, ...e.sessions.filter((s) => dayOf(s[0]) >= this.today));
    this.state = new Map();
    this.habits();
    const y2026 = toDay('2026-01-01');
    for (const [s, rows] of this.rounds) {
      if (rows.length < 3) continue;
      const seen = rows.slice(1).map((b, i) => [b, gap(rows[i], b)]).filter(([b, g]) => dayOf(b.begin) >= y2026 && g > 7).map(([, g]) => g);
      if (!seen.length) continue;
      const [c1, c2] = rows.slice(-2).map((r) => this.chain(r));
      const chain = c1.length > c2.length ? c1 : c2;
      const perWeek = chain[0].days.length || 3;
      const patterns = new Map();
      for (const r of rows.slice(-8)) if (r.days.length === perWeek) patterns.set(r.days.join(), { days: r.days, n: (patterns.get(r.days.join())?.n ?? 0) + 1 });
      const names = rows.map((r) => r.who).reverse();
      const people = [...new Set((CURRENT[s] ?? []).map((k) => names.find((w) => w.includes(k))).filter(Boolean))];
      const own = gaps(rows).filter((g) => g > 7);
      this.state.set(s, {
        last: dayOf(last(rows).begin), prev: last(rows).who, lo: Math.min(...seen), hi: Math.max(...seen), chain, n: 0,
        people: people.length ? people : names.filter((w) => !NOT_A_PERSON.has(w)).slice(0, 1),
        target: this.draft.gaps[s] || nextGap(own, pool),
        patterns: patterns.size ? [...patterns.values()].sort((a, b) => b.n - a.n).map((p) => p.days) : [chain[0].days],
        clock: last(rows).begin % MIN,
      });
    }
    const due = (s) => {
      const z = this.state.get(s);
      const pin = this.pin(Planner.rid(s, z.n + 1), s);
      return pin.date ? toDay(pin.date) : z.last + round(z.target);
    };
    while (this.state.size) {
      let next = null;
      for (const s of this.state.keys()) {
        const at = due(s);
        if (!next || at < next.at) next = { s, at };
      }
      if (next.at > this.until) break;
      this.place(next.s, next.at);
    }
  }

  courses(z, start, who, days) {
    let floor = start;
    return z.chain.map((c) => {
      const sessions = this.lay(floor, c.lectures || 1, days, z.clock, 3, who);
      floor = dayOf(last(sessions)[0]) + 1;
      return { name: cleanName(c), sessions };
    });
  }

  /**
   * How instructors really work, read from the last 12 months rather than typed
   * in: the packages each ran at once. Two (one on each half of the week) is the
   * usual pattern, so nobody is planned below it, and above it only those who did it.
   */
  habits() {
    this.runs = new Map();
    const a = this.today - 365;
    for (const rows of this.rounds.values()) for (const e of rows) push(this.runs, e.who, [dayOf(e.begin), dayOf(Math.max(...this.chain(e).map((x) => x.end)))]);
    this.seen = new Map([...this.runs].map(([w, v]) => [w, together(v.filter(([x, y]) => y >= a && x <= this.today).map(([x, y]) => [Math.max(x, a), Math.min(y, this.today)]))]));
    const some = [...this.seen.values()].filter(Boolean).sort((x, y) => x - y);
    this.usual = some.length ? some[Math.min(some.length - 1, Math.floor(some.length * 0.75))] : 2;
  }

  parallel(who) {
    return Math.max(this.usual, this.seen.get(who) ?? 0);
  }

  free(z, start, who, days) {
    const out = this.courses(z, start, who, days);
    const end = dayOf(last(last(out).sessions)[0]);
    const now = (this.runs.get(who) ?? []).filter(([a, b]) => a <= end && b >= start);
    if (together([...now.map(([a, b]) => [Math.max(a, start), b]), [start, end]]) > this.parallel(who)) return null;
    const near = (this.booked.get(who) ?? []).filter((b) => start <= dayOf(b[0]) && dayOf(b[0]) <= end);
    return out.some((c) => c.sessions.some((s) => near.some((b) => overlaps(s, b)))) ? null : out;
  }

  place(s, want) {
    const z = this.state.get(s);
    z.n += 1;
    const id = Planner.rid(s, z.n);
    const pin = this.pin(id, s);
    const people = pin.who ? [pin.who] : [...z.people.filter((p) => p !== z.prev), ...z.people.filter((p) => p === z.prev)];
    // Thursday and Friday starts are rare.
    const cost = (o) => Math.abs(o) + 4 * ([3, 4].includes(weekday(want + o)) ? 1 : 0);
    const offsets = pin.date ? [0] : Array.from({ length: 64 }, (_, i) => i - 21).sort((a, b) => cost(a) - cost(b) || a - b);
    const best = (names) => {
      for (const off of offsets) {
        const d = want + off;
        if (!pin.date && (d - z.last < z.lo || d - z.last > z.hi)) continue;
        for (const who of names) {
          if (this.cal.closed(d, who) || (!pin.date && this.cal.noStart(d, who))) continue;
          for (const days of z.patterns) {
            const courses = days.includes(weekday(d)) ? this.free(z, d, who, days) : null;
            if (courses) return { d, who, days, courses };
          }
        }
      }
      return null;
    };
    const r = { id, series: s, want, start: want, who: null, days: [], courses: [], mode: z.chain[0].mode, gap: want - z.last, note: '' };
    let found = best(people);
    let suggested = '';
    if (!found && !pin.who && !pin.date) {
      // Nobody usual is free: somebody who taught every course of the package, for people to confirm.
      const able = this.knowers(z).filter((k) => k.knows.size === k.need.size).sort((a, b) => (r.mode === 'offline' ? b.offline - a.offline : 0));
      found = best(able.map((k) => k.who));
      const k = found && able.find((x) => x.who === found.who);
      if (k) suggested = `محاضر مقترح: محتاج تأكيد. ${people.join('، ')} مش فاضي، و${k.who} درّس كل كورسات الباقة وفاضي${r.mode === 'offline' && !k.offline ? '، بس مفيش تدريس Offline مسجّل ليه' : ''}.`;
    }
    if (found) {
      const end = dayOf(last(last(found.courses).sessions)[0]);
      push(this.booked, found.who, ...found.courses.flatMap((c) => c.sessions));
      push(this.runs, found.who, [found.d, end]);
      z.prev = found.who;
      Object.assign(r, { start: found.d, end, who: found.who, days: found.days, courses: found.courses, gap: found.d - z.last, note: pin.who ? 'محاضر مقترح: محتاج تأكيد' : suggested });
    } else {
      r.note = this.blocked(z, want, people, Boolean(pin.date));
    }
    z.last = r.start;
    this.new.push(r);
  }

  blocked(z, d, people, pinned) {
    if (pinned && this.cal.closed(d, people[0])) return `اليوم مقفول: ${this.cal.closed(d, people[0])}`;
    if (pinned && !z.patterns.flat().includes(weekday(d))) return `${DAYS[weekday(d)]} مش من أيام المحاضرات`;
    return `مفيش محاضر فاضي: ${people.join('، ')}`;
  }

  // ---- questions
  /** Active instructors, other than the usual ones, who taught any of the package's courses since October 2025. */
  knowers(z) {
    const need = new Set(z.chain.map(familyOf).filter(Boolean));
    const since = toDay('2025-10-01');
    const out = [];
    for (const [who, person] of this.people) {
      if (!person.active || NOT_A_PERSON.has(who) || z.people.includes(who)) continue;
      const mine = [...this.events.values()].filter((e) => e.who === who && live(e) && dayOf(e.begin) >= since);
      const knows = new Set(mine.map(familyOf).filter((f) => need.has(f)));
      if (knows.size) out.push({ who, need, knows, offline: mine.some((e) => e.mode === 'offline') });
    }
    return out;
  }

  /** Those people, and when each is free from `start`. */
  alternatives(series, start) {
    const z = this.state.get(series);
    const out = [];
    for (const { who, need, knows, offline } of this.knowers(z)) {
      let when = null;
      for (let o = 0; o < 29 && when === null; o += 1) {
        const d = start + o;
        if (z.patterns.some((days) => days.includes(weekday(d)) && !this.cal.noStart(d, who) && this.free(z, d, who, days))) when = d;
      }
      out.push({ who, covers: `${knows.size}/${need.size}`, share: knows.size / need.size, missing: [...need].filter((f) => !knows.has(f)).sort(), taughtOffline: offline, freeFrom: when });
    }
    return out.sort((a, b) => b.share - a.share || (a.freeFrom ?? Infinity) - (b.freeFrom ?? Infinity));
  }

  /** The usual registered count of a series' recent rounds. */
  demand(series) {
    const from = toDay('2026-01-01');
    const q = this.rounds.get(series).filter((e) => dayOf(e.begin) >= from && dayOf(e.begin) <= this.today - 21).map((e) => e.reg);
    return q.length ? round(median(q.slice(-3))) : null;
  }

  usage(who) {
    const from = toDay(`${this.year}-01-01`);
    return together((this.runs.get(who) ?? []).filter(([, b]) => b >= from));
  }

  roundEnd(e) {
    return dayOf(Math.max(...this.chain(e).filter((x) => x.sessions.length).map((x) => x.end)));
  }

  seriesGaps(series) {
    const rows = this.rounds.get(series);
    const inYear = (e) => toIso(dayOf(e.begin)).startsWith(String(this.year - 1));
    const g = rows.slice(1).map((b, i) => [b, gap(rows[i], b)]).filter(([b]) => inYear(b)).map(([, n]) => n);
    if (!g.length || !this.state.has(series)) return null;
    return { series, runs: rows.filter(inYear).length, min: Math.min(...g), max: Math.max(...g), median: round(median(g)), target: round(this.state.get(series).target) };
  }
}

export { dayOf, gap };
