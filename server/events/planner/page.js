/** The computed plan in the shape the «خطة السنة» page reads (shared/trainingPlan.js validates it). */

import { NOT_A_PERSON, cleanName, clockOf, dayOf, gap, live, toDay, toIso } from './engine.js';
import { clashNote, planRemarks, rates, roundRemarks } from './notes.js';

const ORDER = [
  'Interior Offline - صباحي', 'Interior Offline - عصر', 'Interior Offline - مسائي', 'Interior Online - صباحي', 'Interior Online - مسائي', 'BIM Architecture', 'BIM Structure', 'BIM MEP',
  'Automotive', 'Electrical', 'PMP', 'CFM', 'CMRP', 'PRIMAVERA', 'RMP', 'Mechanical',
];
const familyOf = (series) => ['Interior', 'BIM', 'Automotive', 'Electrical', 'Mechanical'].find((f) => series.startsWith(f)) ?? 'Management';

export function buildPlan(p, { draft = p.draft } = {}) {
  const Y = p.year;
  const changed = new Map(p.changes().map((c) => [c.event.id, c]));
  const course = (name, sessions, event) => {
    const old = event && changed.get(event.id);
    return {
      name, start: toIso(dayOf(sessions[0][0])), end: toIso(dayOf(sessions[sessions.length - 1][0])), lectures: sessions.length,
      ...(event ? { code: event.code } : {}),
      ...(old ? (old.old ? { oldStart: toIso(old.old[0]), oldEnd: toIso(old.old[1]) } : { unscheduled: true }) : {}),
    };
  };
  const rounds = [];
  const clashes = p.clashes().map((c) => ({ instructor: c.who, a: c.a, b: c.b, first: toIso(c.first), sessions: c.n, certain: c.sure, note: clashNote(p, c) }));
  for (const [series, rows] of p.rounds) {
    rows.forEach((e, i) => {
      const chain = p.chain(e).filter((x) => x.sessions.length);
      if (!chain.length || p.roundEnd(e) < toDay(`${Y}-01-01`)) return;
      rounds.push({
        id: e.code, series, family: familyOf(series), status: 'existing', start: toIso(dayOf(e.begin)), end: toIso(p.roundEnd(e)), days: e.days, time: clockOf(e.begin),
        instructor: e.who, gap: i ? gap(rows[i - 1], e) : null, registered: e.reg, expected: null, note: p.why.get(e.id) ?? '',
        remarks: clashes.filter((c) => c.note && chain.some((x) => x.code === c.a || x.code === c.b)).map((c) => `${c.a} × ${c.b}: ${c.note}`), courses: chain.map((x) => course(cleanName(x), x.sessions, x)),
      });
    });
  }
  for (const r of p.new) {
    rounds.push({
      id: r.id, series: r.series, family: familyOf(r.series), status: !r.who ? 'missing' : r.note.includes('تأكيد') ? 'confirm' : 'proposed', start: toIso(r.start), end: toIso(r.end ?? r.start), days: r.days,
      time: r.courses.length ? clockOf(r.courses[0].sessions[0][0]) : '', instructor: r.who, gap: r.gap, registered: null, expected: p.demand(r.series), note: r.note, remarks: roundRemarks(p, r), courses: r.courses.map((c) => course(c.name, c.sessions)),
    });
  }
  const load = new Map();
  const count = (who, sessions) => {
    for (const [at] of sessions) {
      const iso = toIso(dayOf(at));
      if (!iso.startsWith(String(Y))) continue;
      if (!load.has(who)) load.set(who, Array(12).fill(0));
      load.get(who)[Number(iso.slice(5, 7)) - 1] += 1;
    }
  };
  for (const e of p.events.values()) if (live(e) && !NOT_A_PERSON.has(e.who)) count(e.who, e.sessions);
  for (const r of p.new) for (const c of r.courses) count(r.who, c.sessions);
  const sum = (months) => months.reduce((a, b) => a + b, 0);
  const inYear = (d) => toIso(d).startsWith(String(Y));
  return {
    version: 1,
    year: Y,
    dataAsOf: toIso(p.today),
    series: ORDER.filter((s) => rounds.some((r) => r.series === s)),
    rounds: rounds.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.series < b.series ? -1 : a.series > b.series ? 1 : 0)),
    holidays: [
      ...p.cal.days.filter((h) => h.country && inYear(h.a) && !h.name.includes('هامش')).map((h) => ({ name: h.name, start: toIso(h.a), end: toIso(h.b), country: h.country, closed: h.policy === 'closed' })),
      ...p.cal.quiet.filter((q) => inYear(q.a)).map((q) => ({ name: q.name, start: toIso(q.a), end: toIso(q.b), country: null, closed: false })),
    ],
    instructors: [...load].sort((a, b) => sum(b[1]) - sum(a[1])).map(([name, months]) => ({ name, months, parallel: p.usage(name), usual: p.parallel(name) })),
    clashes,
    gaps: [...p.rounds.keys()].map((s) => p.seriesGaps(s)).filter(Boolean),
    rates: rates(p),
    remarks: planRemarks(p),
    notPlanned: [...p.rounds.keys()].filter((s) => !p.state.has(s)),
    draft,
  };
}
