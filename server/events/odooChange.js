/**
 * Changing a course in Odoo — its dates, or its instructor — for somebody who
 * asked Mosaed and holds `events.edit_odoo`.
 *
 * Two steps. `previewChange` works out exactly what would be written (every
 * session of the course, and the later courses of its package pushed after it)
 * and stores it; the person sees that on the confirmation card. `applyChange`
 * writes that and nothing else, once, and only if Odoo still holds what the
 * preview was made from. A half-finished run (Odoo went away) is repaired by
 * previewing the same change again: every value written is absolute.
 *
 * Sessions are written one by one rather than through Odoo's own "postpone"
 * wizard, which lays them on weekdays without skipping Eid and creates extra
 * sessions when the end date grows. Each session's Zoom meeting is then updated
 * with the same button Odoo's form has.
 */

import { PERMISSIONS, can } from '../../shared/permissions.js';
import { organizationOf } from '../../shared/organization.js';
import { logActivity } from '../auth.js';
import { clearEventsCache } from '../events.js';
import { callRecords, mayWrite, searchRead, writeRecords } from '../odoo.js';
import { getStore, newId } from '../store.js';
import { rebuildPlan } from './plan.js';
import { Refused, afterPrevious, nearbyDates, needDay, needEvent, needPerson, newStart } from './planner/edits.js';
import { DAYS, Planner, cleanName, dayOf, emptyDraft, toDay, toIso, toOdoo, weekday } from './planner/engine.js';
import { clearSnapshot, snapshot } from './planner/source.js';

export const CHANGE_COLLECTION = 'eventChanges';
const VALID_MS = 30 * 60_000;
const SKIP = { skip_event_track_date_message: true, skip_event_postpone_shift: true };
const NO_ACCESS =
  'Qodo\'s own Odoo account (ODOO_LOGIN) may only read courses, so nothing can be changed yet. An Odoo administrator has to give that account the "Events / User" group, or set an account that has it.';

const odoo = { searchRead, writeRecords, callRecords, mayWrite };
const say = (d) => `${toIso(d)} ${DAYS[weekday(d)]}`;
const mustEdit = (user) => {
  if (!can(user, PERMISSIONS.EVENTS_EDIT_ODOO)) throw new Refused('This person does not have the permission "events.edit_odoo" (Users page). Not allowed.');
};

/** The live sessions of these events, as Odoo holds them now, oldest first. */
async function sessionsOf(api, ids) {
  const rows = await api.searchRead('event.track', [['event_id', 'in', ids], ['date', '!=', false]], ['event_id', 'date', 'stage_id', 'zoom_meeting_id'], { limit: 2000, order: 'date, id', context: { lang: 'en_US' } });
  const by = new Map(ids.map((id) => [id, []]));
  for (const row of rows) if (!['Cancelled', 'Refused'].includes(row.stage_id?.[1])) by.get(row.event_id[0]).push({ id: row.id, date: row.date, zoom: Boolean(row.zoom_meeting_id) });
  return by;
}
const headsOf = (api, ids) => api.searchRead('event.event', [['id', 'in', ids]], ['date_begin', 'date_end', 'instructor_id'], { context: { active_test: false } });

export async function previewChange(user, { code, instructor, ...to }, { api = odoo, source = snapshot } = {}) {
  try {
    mustEdit(user);
    if (!to.newDate && !to.shiftDays && !instructor) throw new Refused('give newDate or shiftDays, an instructor, or both');
    const [{ data, today }, eventWrite, trackWrite] = await Promise.all([source({ fresh: true }), api.mayWrite('event.event'), to.newDate || to.shiftDays ? api.mayWrite('event.track') : true]);
    const make = (moves, who) => new Planner(data, { ...emptyDraft(), moves }, { today, plan: false, who });
    const now = make({}, null);
    const e = needEvent(now, code);
    const newDate = newStart(now, dayOf(e.begin), to);
    const person = instructor ? needPerson(now, instructor) : null;
    if (person && person.name === e.who && !newDate) throw new Refused(`${e.code} already has ${person.name}`);
    const who = person ? { code: e.code, name: person.name } : null;
    const day = newDate ? needDay(now, newDate) : null;
    if (day !== null) afterPrevious(now, e, day);
    const moves = (d) => (d === null ? {} : { [e.code]: toIso(d) });
    const next = make(moves(day), who);

    const known = new Set(now.clashes().map((c) => `${c.who}|${c.a}|${c.b}`));
    const clashesIn = (p) => p.clashes().filter((c) => !known.has(`${c.who}|${c.a}|${c.b}`));
    const words = (c) => `${c.who}: ${c.a} × ${c.b}, ${c.n} session(s) from ${say(c.first)}`;
    const clashes = clashesIn(next);
    if (clashes.some((c) => c.sure)) {
      return {
        ok: false, reason: `the instructor would be in two places: ${clashes.filter((c) => c.sure).map(words).join('; ')}`,
        ...(day === null ? {} : { freeDates: nearbyDates(now, day, (d) => {
          const p = make(moves(d), who);
          return dayOf(p.byCode.get(e.code).begin) === d && !clashesIn(p).some((c) => c.sure);
        }) }),
      };
    }

    const moved = [...next.events.values()].filter((x) => next.why.has(x.id) && (x.begin !== now.events.get(x.id).begin || JSON.stringify(x.sessions) !== JSON.stringify(next.before.get(x.id))));
    const running = moved.find((x) => dayOf(now.events.get(x.id).begin) <= now.today || next.before.get(x.id).some((s) => dayOf(s[0]) <= now.today));
    if (running) throw new Refused(`${running.code} has already started`);
    if (!moved.length && !person) throw new Refused(`${e.code} already starts on ${toIso(dayOf(e.begin))}`);

    const sessions = moved.length ? await sessionsOf(api, moved.map((x) => x.id)) : new Map();
    const items = moved.map((x) => {
      const old = now.events.get(x.id);
      const tracks = sessions.get(x.id);
      if (tracks.length !== old.sessions.length || tracks.some((t, i) => t.date !== toOdoo(old.sessions[i][0]))) throw new Refused(`${x.code} is being edited in Odoo right now; ask again in a minute`);
      return {
        id: x.id, code: x.code, name: cleanName(x), registered: x.reg, from: { begin: toOdoo(old.begin), end: toOdoo(old.end) }, to: { begin: toOdoo(x.begin), end: toOdoo(x.end) },
        oldStart: toIso(dayOf(old.begin)), newStart: toIso(dayOf(x.begin)), newEnd: toIso(dayOf(x.end)),
        tracks: tracks.map((t, i) => ({ id: t.id, from: t.date, to: toOdoo(x.sessions[i][0]), zoom: t.zoom })),
      };
    });
    const shown = {
      event: { code: e.code, name: cleanName(e), registered: e.reg, instructor: e.who },
      dates: items.map((i) => ({ code: i.code, name: i.name, from: say(toDay(i.oldStart)), to: say(toDay(i.newStart)), end: i.newEnd, sessions: i.tracks.length, zoomMeetings: i.tracks.filter((t) => t.zoom).length, registered: i.registered })),
      ...(person ? { instructor: { from: e.who, to: person.name } } : {}),
      warnings: [
        ...clashes.map((c) => `possible clash (session length missing in Odoo, 3 hours assumed): ${words(c)}`),
        ...(day !== null && dayOf(next.byCode.get(e.code).begin) !== day ? [`${newDate} is not one of its session days or is a holiday; it would start on ${say(dayOf(next.byCode.get(e.code).begin))}`] : []),
      ],
    };
    if (!eventWrite || !trackWrite) return { ok: true, canApply: false, whyNot: NO_ACCESS, ...shown };
    const change = {
      id: newId(), organizationId: organizationOf(user), userId: user.id, userName: user.name ?? user.email ?? null, status: 'ready', createdAt: new Date().toISOString(),
      eventId: e.id, code: e.code, items, instructor: person ? { id: person.id, from: e.who, to: person.name, fromId: data.events.find((x) => x.id === e.id).instructor_id?.[0] ?? false } : null, shown,
    };
    await (await getStore()).insert(CHANGE_COLLECTION, change);
    return { ok: true, canApply: true, changeId: change.id, ...shown };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.message };
    throw error;
  }
}

export const getChange = async (id) => (typeof id === 'string' ? (await getStore()).get(CHANGE_COLLECTION, id) : null);

let queue = Promise.resolve();

/** Writes a previewed change. One at a time across the workspace. */
export function applyOdooChange(user, changeId, deps = {}) {
  const run = queue.then(() => apply(user, changeId, deps));
  queue = run.catch(() => {});
  return run;
}

async function apply(user, changeId, { api = odoo, rebuild = rebuildPlan, now = Date.now() } = {}) {
  try {
    mustEdit(user);
  } catch (error) {
    return { ok: false, reason: error.message };
  }
  const store = await getStore();
  const change = await getChange(changeId);
  if (!change || change.userId !== user.id) return { ok: false, reason: 'no such change; make the preview again' };
  if (change.status !== 'ready') return { ok: false, reason: `this change is already ${change.status}` };
  const finish = (patch) => store.update(CHANGE_COLLECTION, change.id, patch);
  if (now - Date.parse(change.createdAt) > VALID_MS) {
    await finish({ status: 'expired' });
    return { ok: false, reason: 'the preview is older than half an hour; make it again' };
  }
  if (!(await store.update(CHANGE_COLLECTION, change.id, { status: 'applying' }, change))) return { ok: false, reason: 'this change is already being applied' };

  const ids = [...new Set([change.eventId, ...change.items.map((i) => i.id)])];
  const written = [];
  const zoomFailed = [];
  let step = 'reading Odoo';
  try {
    const [heads, sessions] = await Promise.all([headsOf(api, ids), sessionsOf(api, ids)]);
    const head = new Map(heads.map((h) => [h.id, h]));
    const same =
      change.items.every((i) => {
        const tracks = sessions.get(i.id);
        return head.get(i.id)?.date_begin === i.from.begin && tracks.length === i.tracks.length && i.tracks.every((t) => tracks.some((x) => x.id === t.id && x.date === t.from));
      }) && (!change.instructor || (head.get(change.eventId)?.instructor_id?.[0] ?? false) === change.instructor.fromId);
    if (!same) {
      await finish({ status: 'stale' });
      return { ok: false, reason: 'Odoo changed since the preview; nothing was written. Make the preview again.' };
    }

    // Last course first, so an interruption never leaves two courses on top of each other.
    for (const item of [...change.items].reverse()) {
      step = item.code;
      const later = item.to.begin > item.from.begin;
      const begin = () => (item.from.begin === item.to.begin ? null : api.writeRecords('event.event', [item.id], { date_begin: item.to.begin, ...(item.tracks.length ? {} : { date_end: item.to.end }) }, SKIP));
      // Odoo refuses an end before the start at every moment, and works the end out from the last session.
      if (!later) await begin();
      for (const t of later ? [...item.tracks].reverse() : item.tracks) if (t.from !== t.to) await api.writeRecords('event.track', [t.id], { date: t.to }, SKIP);
      if (later) await begin();
      written.push(item.code);
    }
    if (change.instructor) {
      step = `${change.code} instructor`;
      await api.writeRecords('event.event', [change.eventId], { instructor_id: change.instructor.id });
    }

    step = 'Zoom';
    const meetings = change.items.flatMap((i) => i.tracks.filter((t) => t.zoom && t.from !== t.to).map((t) => ({ ...t, code: i.code })));
    const next = async () => {
      for (let t = meetings.shift(); t; t = meetings.shift()) {
        await api.callRecords('event.track', 'action_update_zoom_meeting', [t.id]).catch(() => zoomFailed.push({ code: t.code, session: t.to.slice(0, 10) }));
      }
    };
    await Promise.all([next(), next(), next()]);

    step = 'checking';
    const [after, afterSessions] = await Promise.all([headsOf(api, ids), sessionsOf(api, ids)]);
    const wrong = change.items.filter((i) => after.find((h) => h.id === i.id)?.date_begin !== i.to.begin || i.tracks.some((t) => !afterSessions.get(i.id).some((x) => x.id === t.id && x.date === t.to))).map((i) => i.code);
    if (change.instructor && after.find((h) => h.id === change.eventId)?.instructor_id?.[0] !== change.instructor.id) wrong.push(`${change.code} instructor`);
    if (wrong.length) throw new Error(`Odoo does not show the new values for ${wrong.join(', ')}`);
  } catch (error) {
    await finish({ status: 'failed', written, zoomFailed, step, error: String(error?.message ?? error).slice(0, 500), finishedAt: new Date().toISOString() });
    await audit(user, change, 'failed');
    forget();
    return { ok: false, reason: `stopped at ${step}: ${String(error?.message ?? error).slice(0, 300)}`, coursesWritten: written, next: 'Ask for the same change again: a new preview starts from what Odoo holds now and finishes it.' };
  }

  // An internal note on each course: who asked, since Odoo only sees Qodo's account.
  const note = (text, id) => api.callRecords('event.event', 'message_post', [id], [], { body: text, message_type: 'comment', subtype_xmlid: 'mail.mt_note' }).catch(() => {});
  const by = `${change.userName ?? user.id} (Qodo / Mosaed)`;
  await Promise.all([
    ...change.items.map((i) => note(`Dates changed by ${by}: ${i.oldStart} → ${i.newStart}`, i.id)),
    ...(change.instructor ? [note(`Instructor changed by ${by}: ${change.instructor.from} → ${change.instructor.to}`, change.eventId)] : []),
  ]);
  await finish({ status: 'done', written, zoomFailed, finishedAt: new Date().toISOString() });
  await audit(user, change, 'done');
  forget();
  const plan = await rebuild(user, { applied: change.items.map((i) => i.code) }).then((r) => r.revision, () => null);
  return {
    ok: true, verifiedInOdoo: true, dates: change.shown.dates, ...(change.instructor ? { instructor: change.shown.instructor } : {}),
    zoom: zoomFailed.length ? { failed: zoomFailed, note: 'these Zoom meetings still have the old time; update them from the session in Odoo' } : 'all updated',
    planPage: plan === null ? 'not refreshed; ask to rebuild the plan' : 'refreshed',
  };
}

const forget = () => {
  clearSnapshot();
  clearEventsCache();
};
const audit = (user, change, result) =>
  logActivity({ actorId: user.id, organizationId: change.organizationId, action: `events.odoo_change_${result}`, subject: 'event', subjectId: change.code, meta: { changeId: change.id, dates: change.shown.dates, instructor: change.shown.instructor ?? null } });
