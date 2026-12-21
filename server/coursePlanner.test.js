/**
 * The planner inside Qodo, and Mosaed's changes to a course in Odoo — against a
 * small made-up Odoo, so nothing here needs a network or real names.
 */

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qodo-course-planner-'));
process.env.DATA_DIR = directory;
process.env.DATABASE_URL = '';

const { Planner, dayOf, emptyDraft, toDay, toIso, toOdoo, weekday } = await import('../server/events/planner/engine.js');
const { applyChange, courseInstructorOptions, needPerson, overview, search } = await import('../server/events/planner/edits.js');
const { buildPlan } = await import('../server/events/planner/page.js');
const { validateDraft, validatePlan } = await import('../shared/trainingPlan.js');
const { clashNote, rates } = await import('../server/events/planner/notes.js');
const { changePlan, currentPlan, publishPlan, readPlan, rebuildPlan } = await import('../server/events/plan.js');
const { applyOdooChange, getChange, previewChange } = await import('../server/events/odooChange.js');
const { describePlanAction, mayChangePlan, planTools, resultText } = await import('../server/agent/planTools.js');
const { describeActions, actionsAsText } = await import('../server/agent/actions.js');
const { CHAT_RUNS_IMMEDIATELY } = await import('../server/agent/chatAgent.js');
const { getStore } = await import('../server/store.js');

after(() => fs.rm(directory, { recursive: true, force: true }));

const TODAY = '2026-12-22';
const NUMBERS = [5, 6, 0, 1, 2, 3, 4]; // week.day ids 1..7: Saturday first
const at = (day, clock = '16:00:00') => `${day} ${clock}`;

/** Odoo in memory: PMP rounds 28 to 49 days apart with two instructors, and one package of three courses. */
function makeOdoo() {
  const db = { events: [], tracks: [], regs: [] };
  let id = 100;
  let track = 1000;
  const add = (name, start, lectures, who, { days = [5, 0, 2], group = false, reg = 10, zoom = true, begin } = {}) => {
    id += 1;
    const dates = [];
    for (let d = toDay(start); dates.length < lectures; d += 1) if (days.includes(weekday(d))) dates.push(toIso(d));
    db.events.push({
      id, name: `${name} - ${5000 + id}`, code: `E0${5000 + id}`, active: true, date_begin: begin ?? at(dates[0]), date_end: at(dates.at(-1), '19:00:00'), stage_id: [6, 'Planned'], instructor_id: who, attendance_method: 'online',
      event_type: 'individual', related_group_id: group, total_lectures_number: lectures, session_duration: 3, week_day_ids: days.map((n) => NUMBERS.indexOf(n) + 1),
    });
    for (const day of dates) db.tracks.push({ id: (track += 1), event_id: [id, name], date: at(day), duration: 3, stage_id: [4, 'Planning'], zoom_meeting_id: zoom ? `z${track}` : false });
    db.regs.push({ event_id: [id, name], __count: reg });
    return db.events.at(-1).code;
  };
  const ONE = [1, 'Sam One'];
  const TWO = [2, 'Lee Two'];
  const codes = {};
  ['2026-05-30', '2026-07-11', '2026-08-08', '2026-09-26', '2026-10-24', '2026-11-28'].forEach((day, i) => add('PMP Course', day, 12, i % 2 ? TWO : ONE));
  codes.solo = add('PMP Course', '2027-01-02', 12, ONE, { reg: 7 });
  const group = [9, 'Group A'];
  codes.first = add('AutoCAD', '2027-01-03', 4, TWO, { days: [6, 1], group, reg: 9 });
  codes.second = add('Revit', '2027-01-17', 4, TWO, { days: [6, 1], group, reg: 9 });
  codes.third = add('Navisworks', '2027-03-20', 2, TWO, { days: [6, 1], group, reg: 9 });
  codes.busy = add('Fire Fighting', '2027-02-14', 6, [3, 'Ann Three'], { days: [6, 1], reg: 4 });
  const instructors = [ONE, TWO, [3, 'Ann Three']].map(([i, name]) => ({ id: i, name, active: true, job_title: 'Instructor', country_id: [65, 'Egypt'] }));
  const data = () => structuredClone({ events: db.events, tracks: db.tracks, regs: db.regs, stages: [{ id: 6, name: 'Planned' }, { id: 5, name: 'Cancelled' }], weekdays: NUMBERS.map((number, i) => ({ id: i + 1, number })), instructors, leaves: [] });
  const log = [];
  const api = {
    write: true,
    zoomFails: false,
    failAfter: Infinity,
    mayWrite: async () => api.write,
    searchRead: async (model, domain) => {
      const ids = domain[0][2];
      return structuredClone(model === 'event.track' ? db.tracks.filter((t) => ids.includes(t.event_id[0])).sort((a, b) => (a.date < b.date ? -1 : 1)) : db.events.filter((e) => ids.includes(e.id)));
    },
    writeRecords: async (model, [rowId], values, context) => {
      if (log.length >= api.failAfter) throw new Error('odoo_unreachable');
      log.push([model, rowId, values]);
      if (values.date || values.date_begin) assert.equal(context.skip_event_postpone_shift, true, 'Odoo must not shift the sessions a second time');
      const row = (model === 'event.track' ? db.tracks : db.events).find((r) => r.id === rowId);
      Object.assign(row, 'instructor_id' in values ? { instructor_id: instructors.filter((i) => i.id === values.instructor_id).map((i) => [i.id, i.name])[0] } : values);
      const event = db.events.find((e) => e.id === (model === 'event.track' ? row.event_id[0] : rowId));
      const last = db.tracks.filter((t) => t.event_id[0] === event.id).map((t) => t.date).sort().at(-1);
      event.date_end = `${last.slice(0, 11)}19:00:00`;
      // Odoo's own constraints, at every step.
      assert.ok(event.date_end >= event.date_begin, 'an end before the start');
      assert.ok(event.week_day_ids.some((w) => NUMBERS[w - 1] === weekday(toDay(event.date_begin.slice(0, 10)))), 'a start off its weekdays');
      return true;
    },
    callRecords: async (model, method, ids, args, kwargs) => {
      if (method === 'action_update_zoom_meeting' && api.zoomFails) throw new Error('zoom down');
      log.push([model, method, ids[0], kwargs]);
      return null;
    },
  };
  return { db, codes, data, api, log, source: async () => ({ data: data(), today: TODAY }) };
}

const admin = { id: 'a1', name: 'Boss', email: 'boss@test.local', role: 'admin', status: 'active' };
const member = { id: 'm1', name: 'Member', email: 'm@test.local', role: 'member', status: 'active' };
const editor = { ...member, id: 'e1', name: 'Editor', permissions: ['apps.view', 'events.edit_odoo'] };
let odoo;
let make;
before(async () => (await getStore()).insert('users', admin));
beforeEach(() => {
  odoo = makeOdoo();
  const data = odoo.data();
  make = (draft) => new Planner(data, draft, { today: TODAY });
});
const event = (code) => odoo.db.events.find((e) => e.code === code);
const datesOf = (code) => odoo.db.tracks.filter((t) => t.event_id[0] === event(code).id).map((t) => t.date.slice(0, 10)).sort();

function holds(p) {
  for (const r of p.new) {
    for (const c of r.courses) for (const s of c.sessions) assert.equal(p.cal.closed(dayOf(s[0]), r.who), null, `${r.id} on a closed day`);
    r.courses.slice(1).forEach((c, i) => assert.ok(c.sessions[0][0] > r.courses[i].sessions.at(-1)[0], `${r.id} courses overlap`));
  }
  assert.deepEqual(p.clashes().filter((c) => c.sure), []);
}

test('the year is planned to the end, inside every rule, in the shape the page reads', () => {
  const p = make();
  holds(p);
  assert.ok(p.new.length >= 8, `${p.new.length} rounds`);
  assert.ok(p.new.every((r) => r.who));
  assert.ok(p.new[0].start > toDay('2027-01-02') && p.new.at(-1).start <= toDay('2027-12-31'));
  const page = validatePlan(buildPlan(p));
  assert.equal(page.year, 2027);
  assert.equal(page.rounds.filter((r) => r.status === 'existing').length, 1);
  assert.deepEqual(page.draft, emptyDraft());
  assert.equal(toOdoo(p.byCode.get(odoo.codes.solo).begin), '2027-01-02 16:00:00');
});

test('moving a planned round pushes the later ones; an impossible date is refused with free ones', () => {
  const p = make();
  const [one, two] = p.new;
  const day = p.new[0].days.map((d) => one.start + 7 + ((d - weekday(one.start + 7) + 7) % 7)).sort()[0];
  const { draft, result } = applyChange(make, emptyDraft(), 'move_round', { id: one.id, newDate: toIso(day) });
  assert.equal(result.ok, true, JSON.stringify(result));
  const q = make(draft);
  holds(q);
  assert.equal(q.new[0].start, day);
  assert.ok(q.new[1].start > two.start);
  assert.equal(draft.pins[one.id].after, odoo.codes.solo);

  const eid = applyChange(make, emptyDraft(), 'move_round', { id: one.id, newDate: '2027-05-16' });
  assert.equal(eid.draft, null);
  assert.match(eid.result.reason, /مقفول/);
  assert.ok(eid.result.freeDates.length > 0);
  for (const [action, args] of [['move_round', { id: 'PMP-99', newDate: '2027-06-01' }], ['move_round', { id: one.id, newDate: '2020-01-01' }], ['move_round', { id: one.id, newDate: '2027-02-30' }], ['set_gap', { series: 'PMP', days: 400 }], ['set_instructor', { id: one.id, instructor: 'Nobody' }], ['constructor', {}]]) {
    assert.equal(applyChange(make, emptyDraft(), action, args).draft, null, action);
  }
});

test('a change made before Odoo gained a newer round no longer moves a different one', () => {
  const p = make();
  const draft = { ...emptyDraft(), pins: { [p.new[0].id]: { date: '2027-06-01', after: 'E00001' } }, moves: { E00002: '2027-03-01' } };
  const q = make(draft);
  assert.equal(q.new[0].start, p.new[0].start);
  assert.deepEqual(overview(q).droppedChanges.of.sort(), ['E00002', p.new[0].id].sort());
});

test('a shift counts from the current start, and a course in Odoo gets instructors who know it and are free', () => {
  const p = make();
  const by = applyChange(make, emptyDraft(), 'move_event', { id: odoo.codes.solo, shiftDays: 14 });
  assert.equal(by.draft.moves[odoo.codes.solo], '2027-01-16', JSON.stringify(by.result));
  assert.equal(applyChange(make, emptyDraft(), 'move_event', { id: odoo.codes.solo, shiftDays: 7, newDate: '2027-01-09' }).draft, null);
  const options = courseInstructorOptions(p, odoo.codes.solo);
  assert.deepEqual([options.free.map((o) => o.instructor), options.free[0].timesTaught, options.busy], [['Lee Two'], 3, []]);
});

test('a stored draft is checked like the rest of the plan', () => {
  assert.deepEqual(validateDraft(undefined), emptyDraft());
  for (const bad of [{ pins: { A: { date: 'x' } } }, { moves: { A: '2027-02-30' } }, { policy: { A: 'maybe' } }, { closed: [{ from: '2027-02-02', to: '2027-02-01', name: 'x' }] }, { gaps: [] }]) {
    assert.throws(() => validateDraft(bad), (e) => e.status === 400, JSON.stringify(bad));
  }
});

test('names and searches answer or ask, never guess', () => {
  const p = make();
  assert.equal(needPerson(p, 'lee').name, 'Lee Two');
  assert.throws(() => needPerson(p, 'e'), /several match/);
  assert.throws(() => needPerson(p, 'سام'), /Latin letters/);
  assert.deepEqual(search(p, { text: odoo.codes.solo }).odooEvents.map((e) => e.registered), [7]);
  assert.ok(search(p, { from: '2027-03-01', to: '2027-03-31' }).holidays.some((h) => h.sessionsStop));
});

test('the plan is built, changed, undone and rebuilt in the store', async () => {
  const options = { source: odoo.source };
  const first = await rebuildPlan(admin, options);
  assert.equal(first.plan.year, 2027);
  const id = first.plan.rounds.find((r) => r.status === 'proposed').id;
  const moved = await changePlan(admin, 'close_days', { from: '2027-08-01', to: '2027-08-20', reason: 'صيانة' }, options);
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const stored = await readPlan(admin, 2027);
  assert.equal(stored.revision, first.revision + 1);
  assert.deepEqual([stored.plan.draft.closed.length, stored.plan.draft.log[0].by], [1, 'Boss']);
  assert.equal((await changePlan(admin, 'move_round', { id, newDate: '2020-01-01' }, options)).ok, false);
  assert.equal((await readPlan(admin, 2027)).revision, stored.revision, 'a refused change saves nothing');
  assert.equal((await rebuildPlan(admin, options)).plan.draft.closed.length, 1, 'a rebuild keeps the changes');
  assert.equal((await changePlan(admin, 'undo', {}, options)).ok, true);
  assert.equal((await readPlan(admin, 2027)).plan.draft.closed.length, 0);
  assert.equal((await changePlan(admin, 'undo', {}, options)).ok, false);
});

test('the page computes the plan by itself, once an hour, and keeps the last one when Odoo is away', async () => {
  const boss = { ...admin, organizationId: 'org-auto' };
  let pulls = 0;
  const source = async () => ((pulls += 1), odoo.source());
  const now = Date.parse(`${TODAY}T10:00:00Z`);
  assert.equal((await currentPlan(boss, undefined, { configured: false, source, now })).plan, null);
  const [first, second] = await Promise.all([1, 2].map(() => currentPlan(boss, undefined, { configured: true, source, now })));
  assert.deepEqual([first.plan.year, first.updatedBy, second.revision, pulls], [2027, null, 1, 1], 'two visitors, one computation');
  const saved = Date.parse(first.updatedAt);
  const next = { ...first.plan, dataAsOf: new Date(saved + 3 * 3_600_000).toISOString().slice(0, 10) };
  await publishPlan(boss, next);
  await currentPlan(boss, undefined, { configured: true, source, now: saved + 60_000 });
  assert.equal(pulls, 1, 'still fresh');
  const away = async () => { throw new Error('odoo_unreachable'); };
  assert.equal((await currentPlan(boss, undefined, { configured: true, source: away, now: saved + 2 * 3_600_000 })).plan.year, 2027);
  assert.equal((await currentPlan(boss, 2026, { configured: true, source, now })).plan, null, 'only the year being planned');
});

test('answers stand beside what they are about', () => {
  // The same instructor an hour later on the same days, in a course whose length Odoo does not hold.
  const data = odoo.data();
  const solo = data.events.find((e) => e.code === odoo.codes.solo);
  const other = { ...structuredClone(solo), id: 900, name: 'CFM Course - 9900', code: 'E09900' };
  data.events.push(other);
  for (const t of data.tracks.filter((x) => x.event_id[0] === solo.id)) data.tracks.push({ ...t, id: t.id + 5000, event_id: [900, 'x'], date: t.date.replace('16:00', '17:00'), duration: 0 });
  const p = new Planner(data, emptyDraft(), { today: TODAY });
  const clash = p.clashes().find((c) => c.b === 'E09900');
  assert.equal(clash.sure, true, 'the first one has a recorded length, so they do meet');
  assert.match(clashNote(p, clash), /تعارض فعلي، ساعتين.*E09900 \(0 مسجّل\) يبدأ 2027-/);
  const page = validatePlan(buildPlan(p));
  assert.ok(page.rounds.find((r) => r.id === odoo.codes.solo).remarks[0].includes('E09900'));
  const pmp = rates(p).find((r) => r.department === 'PMP');
  assert.deepEqual([pmp.min, pmp.max, pmp.runs, pmp.rate], [25, 50, 6, 8.4]);
  assert.equal(pmp.suggested, 4.5, 'the middle of 25 and 50 at that rate, to the nearest half month');
  assert.match(pmp.note, /أقل من الحد الأدنى \(25\)/);
});

const deps = () => ({ api: odoo.api, source: odoo.source });
const applyDeps = () => ({ api: odoo.api, rebuild: async () => ({ revision: 1 }) });

test('a later date moves every session, the package after it, and Zoom — and only what was shown', async () => {
  const third = datesOf(odoo.codes.third);
  const preview = await previewChange(editor, { code: odoo.codes.first, newDate: '2027-01-10' }, deps());
  assert.equal(preview.canApply, true, JSON.stringify(preview));
  assert.deepEqual(preview.dates.map((d) => d.code), [odoo.codes.first, odoo.codes.second]);
  assert.equal(odoo.log.length, 0, 'a preview writes nothing');
  const card = actionsAsText(await describeActions([{ name: 'odoo_course_change_apply', args: { changeId: preview.changeId } }], 'ar'));
  for (const part of ['2027-01-10', odoo.codes.second, '8 محاضرة', 'مسجلين: 9']) assert.ok(card.includes(part), card);

  assert.equal((await applyOdooChange(admin, preview.changeId, applyDeps())).ok, false, 'another person cannot confirm it');
  const out = await applyOdooChange(editor, preview.changeId, applyDeps());
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(datesOf(odoo.codes.first), ['2027-01-10', '2027-01-12', '2027-01-17', '2027-01-19']);
  assert.equal(event(odoo.codes.first).date_begin, '2027-01-10 16:00:00');
  assert.ok(datesOf(odoo.codes.second)[0] > '2027-01-19');
  assert.deepEqual(datesOf(odoo.codes.third), third, 'a course already late enough stays');
  assert.equal(odoo.log.filter((l) => l[1] === 'action_update_zoom_meeting').length, odoo.log.filter((l) => l[0] === 'event.track' && l[2]?.date).length);
  const notes = odoo.log.filter((l) => l[1] === 'message_post');
  assert.ok(notes.length === 2 && notes.every((n) => n[3].subtype_xmlid === 'mail.mt_note' && n[3].body.includes('Editor')));
  assert.equal((await applyOdooChange(editor, preview.changeId, applyDeps())).ok, false, 'once only');
  assert.match(resultText(out), /تم التعديل/);
  assert.equal((await (await getStore()).all('activity')).at(-1).action, 'events.odoo_change_done');
});

test('an earlier date works too, and Eid is skipped', async () => {
  const early = await previewChange(editor, { code: odoo.codes.third, shiftDays: -40 }, deps());
  assert.equal((await applyOdooChange(editor, early.changeId, applyDeps())).ok, true);
  assert.deepEqual(datesOf(odoo.codes.third), ['2027-02-09', '2027-02-14']);
  const eid = await previewChange(editor, { code: odoo.codes.busy, newDate: '2027-02-28' }, deps());
  assert.equal((await applyOdooChange(editor, eid.changeId, applyDeps())).ok, true);
  assert.deepEqual(datesOf(odoo.codes.busy), ['2027-02-28', '2027-03-02', '2027-03-07', '2027-03-14', '2027-03-16', '2027-03-21']);
});

test('what cannot be done says why, and writes nothing', async () => {
  const no = async (args, pattern, who = editor) => {
    const out = await previewChange(who, args, deps());
    assert.equal(out.ok, false, JSON.stringify(out));
    assert.match(out.reason, pattern);
    return out;
  };
  await no({ code: odoo.codes.solo, newDate: '2027-01-09' }, /Not allowed/, member);
  await no({ code: 'E05101', newDate: '2027-01-09' }, /already started/);
  await no({ code: odoo.codes.second, newDate: '2027-01-05' }, /before it in the package/);
  await no({ code: odoo.codes.solo }, /newDate or shiftDays/);
  // Ann teaches Sundays and Tuesdays at the same hour from 14 February.
  const clash = await no({ code: odoo.codes.third, instructor: 'Ann', newDate: '2027-02-16' }, /two places/);
  assert.ok(clash.freeDates.length > 0);
  assert.equal(odoo.log.length, 0);

  odoo.api.write = false;
  const readonly = await previewChange(editor, { code: odoo.codes.solo, newDate: '2027-01-09' }, deps());
  assert.deepEqual([readonly.ok, readonly.canApply, readonly.changeId], [true, false, undefined]);
  assert.match(readonly.whyNot, /Events \/ User/);
});

test('Odoo changing after the preview stops the write', async () => {
  const preview = await previewChange(editor, { code: odoo.codes.solo, newDate: '2027-01-09' }, deps());
  odoo.db.tracks.find((t) => t.event_id[0] === event(odoo.codes.solo).id).date = '2027-01-03 16:00:00';
  const out = await applyOdooChange(editor, preview.changeId, applyDeps());
  assert.deepEqual([out.ok, odoo.log.length], [false, 0]);
  assert.equal((await getChange(preview.changeId)).status, 'stale');
  const old = await previewChange(editor, { code: odoo.codes.busy, newDate: '2027-02-21' }, deps());
  assert.match((await applyOdooChange(editor, old.changeId, { ...applyDeps(), now: Date.now() + 31 * 60_000 })).reason, /half an hour/);
});

test('an interruption is reported, and asking again finishes it', async () => {
  odoo.api.failAfter = 5;
  const first = await previewChange(editor, { code: odoo.codes.first, newDate: '2027-01-10' }, deps());
  const out = await applyOdooChange(editor, first.changeId, applyDeps());
  assert.deepEqual([out.ok, out.coursesWritten], [false, [odoo.codes.second]], JSON.stringify(out));
  assert.match(resultText(out), /ماكملش/);
  odoo.api.failAfter = Infinity;
  const again = await previewChange(editor, { code: odoo.codes.first, newDate: '2027-01-10' }, deps());
  assert.equal((await applyOdooChange(editor, again.changeId, applyDeps())).ok, true);
  assert.deepEqual(datesOf(odoo.codes.first), ['2027-01-10', '2027-01-12', '2027-01-17', '2027-01-19']);
});

test('a new instructor, and a Zoom failure that is said', async () => {
  const preview = await previewChange(editor, { code: odoo.codes.solo, newDate: '2027-01-09', instructor: 'Lee' }, deps());
  assert.equal(preview.canApply, true, JSON.stringify(preview));
  odoo.api.zoomFails = true;
  const out = await applyOdooChange(editor, preview.changeId, applyDeps());
  assert.equal(out.ok, true);
  assert.equal(event(odoo.codes.solo).instructor_id[1], 'Lee Two');
  assert.equal(out.zoom.failed.length, 12);
  assert.match(resultText(out), /Zoom ماتحدّثش/);
});

test('each person is offered only the tools their permissions open', async () => {
  const names = (user) => planTools({ user }).map((t) => t.name);
  assert.deepEqual(names(member), ['course_plan_overview', 'course_plan_search', 'course_plan_instructors']);
  assert.deepEqual(names({ ...member, permissions: ['apps.view', 'events.manage_layout'] }).slice(3), ['course_plan_change']);
  assert.deepEqual(names(editor).slice(3), ['course_plan_change', 'odoo_course_change_preview', 'odoo_course_change_apply']);
  assert.deepEqual(names(admin), names(editor));
  assert.deepEqual([mayChangePlan(member), mayChangePlan(editor)], [false, true]);
  const writes = planTools({ user: admin }).filter((t) => t.write).map((t) => t.name);
  assert.deepEqual(writes, ['course_plan_change', 'odoo_course_change_apply']);
  assert.equal(CHAT_RUNS_IMMEDIATELY.has('odoo_course_change_apply'), false, 'Odoo always waits for a yes');
  assert.match((await describePlanAction({ name: 'course_plan_change', args: { action: 'move_round', id: 'PMP-02', newDate: '2027-03-01' } }, true)).title, /الخطة/);
});

test('a slow write is announced as running, and its result is sent when it ends', async () => {
  const sent = [];
  let finish;
  const tools = planTools({ user: editor, chat: 'chat', waitMs: 5, deps: { applyOdooChange: () => new Promise((r) => (finish = r)), send: async (...a) => sent.push(a) } });
  const out = await tools.find((t) => t.name === 'odoo_course_change_apply').run({ changeId: 'x' });
  assert.equal(out.status, 'running');
  finish({ ok: true, dates: [], zoom: 'all updated' });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([sent.length, sent[0][1].id], [1, 'e1']);
});

