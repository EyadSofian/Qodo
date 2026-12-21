/**
 * Mosaed and the yearly training plan (`/events/plan`): questions about it,
 * changes to it, and changes to a course in Odoo itself.
 *
 * - Reading: anybody with the Events tile, as on the page.
 * - Changing the plan: `events.manage_layout` or `events.edit_odoo`. The plan is
 *   a proposal and every change can be undone, so in chat it runs at once.
 * - Changing Odoo: `events.edit_odoo`, always as preview → confirmation → write
 *   (../events/odooChange.js).
 */

import { PERMISSIONS, can, canOpenApp } from '../../shared/permissions.js';
import { applyOdooChange, getChange, previewChange } from '../events/odooChange.js';
import { changePlan, openPlan, rebuildPlan } from '../events/plan.js';
import { CHANGE_ACTIONS, Refused, courseInstructorOptions, instructorOptions, overview, search } from '../events/planner/edits.js';

const PAGE = '/events/plan';
/** Longer than this and the person is told it is running; the result arrives as its own message. */
const WAIT_MS = 20_000;

export const mayChangePlan = (user) => can(user, PERMISSIONS.EVENTS_MANAGE_LAYOUT) || can(user, PERMISSIONS.EVENTS_EDIT_ODOO);
const origin = (env = process.env) => String(env.PUBLIC_ORIGIN || env.APP_ORIGIN || env.PUBLIC_URL || env.APP_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/+$/, '');
const link = (query = '') => `${origin()}${PAGE}${query}`;

const refusedAsAnswer = (run) => async (args, ctx) => {
  try {
    return await run(args ?? {}, ctx);
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.message };
    throw error;
  }
};

export function resultText(out) {
  if (!out.ok) return `التعديل في أودو ماكملش: ${out.reason}${out.coursesWritten?.length ? `\nاللي اتعدّل: ${out.coursesWritten.join('، ')}` : ''}${out.next ? '\nاطلب نفس التعديل تاني وهيكمل من مكانه.' : ''}`;
  return [
    'تم التعديل في أودو:',
    ...out.dates.map((d) => `• ${d.code} — ${d.name}: من ${d.from} لـ ${d.to} (${d.sessions} محاضرة)`),
    ...(out.instructor ? [`• المحاضر: ${out.instructor.from} ← ${out.instructor.to}`] : []),
    ...(out.zoom?.failed ? [`⚠️ ميعاد Zoom ماتحدّثش في ${out.zoom.failed.length} محاضرة: ${out.zoom.failed.map((z) => `${z.code} يوم ${z.session}`).join('، ')}`] : []),
  ].join('\n');
}

export function planTools({ user, chat, waitMs = WAIT_MS, deps = {} } = {}) {
  if (!user || !canOpenApp(user, 'events')) return [];
  const open = (args = {}) => (deps.openPlan ?? openPlan)(user, args);
  const string = (description) => ({ type: 'string', description });
  const shiftDays = { type: 'integer', description: 'Instead of newDate, for «أسبوعين كمان» (14) or «قدّمه أسبوع» (-7): days from its current start.' };
  const tools = [
    {
      name: 'course_plan_overview',
      title: 'Yearly training plan',
      description:
        "Next year's training plan (خطة السنة / جدول الدورات): how many new rounds per series, gaps between rounds, rounds with no instructor, instructor clashes, and the moves it proposes for courses already in Odoo. Use for «الخطة عاملة إيه», «فيه تعارض؟», «مين من غير محاضر». For one round, course, instructor or month use course_plan_search.",
      inputSchema: { type: 'object', properties: {} },
      run: async () => {
        const { make, draft, doc } = await open();
        return { ...overview(make(draft)), page: link(), publishedOnPage: Boolean(doc), changesAskedFor: draft.log.slice(-10) };
      },
    },
    {
      name: 'course_plan_search',
      title: 'Search the training plan',
      description:
        'Find planned rounds (ids like PMP-02) and upcoming Odoo courses (codes like E05953) by text, series, instructor or start date, with start, end, days, instructor and registered count. Give from and to for the holidays between them too. Instructor names are in Latin letters. Call it before any change, to get the exact code and current date.',
      inputSchema: {
        type: 'object',
        properties: { text: string('Words in the id, code or course name.'), series: string('e.g. PMP, Interior Online, BIM MEP.'), instructor: string('Part of the name, in Latin letters.'), from: string('Start on or after, YYYY-MM-DD.'), to: string('Start on or before, YYYY-MM-DD.') },
      },
      run: async (args) => {
        const { make, draft } = await open();
        return { ...search(make(draft), args), page: link(args.from ? `?month=${Number(args.from.slice(5, 7))}` : '') };
      },
    },
    {
      name: 'course_plan_instructors',
      title: 'Who could teach a round or course',
      description: 'Who else could teach it. For an Odoo course (code like E05953): people who taught it before and are free at all its sessions. For a planned round (id like INOFFE-02): active instructors who taught its courses, what they miss, when each is free, and which other rounds would lose their instructor.',
      inputSchema: { type: 'object', properties: { id: string('INOFFE-02 or E05953') }, required: ['id'] },
      run: async ({ id }) => {
        const { make, draft } = await open();
        return /^\s*e?\d+\s*$/i.test(id) ? courseInstructorOptions(make(draft), id) : instructorOptions(make(draft), make, id);
      },
    },
  ];
  if (mayChangePlan(user)) {
    tools.push({
      name: 'course_plan_change',
      title: 'Change the training plan',
      write: true,
      description:
        'Change the PLAN only (the page /events/plan) — never Odoo. The rest of the year is recomputed so nothing collides. Actions: move_round {id, newDate or shiftDays}; move_event {id: Odoo code, newDate or shiftDays} proposes a date without touching Odoo; set_instructor {id, instructor}; set_gap {series, days}; close_days {from, to, reason, instructor?}; holiday_policy {holiday, stopsSessions}; undo; rebuild (recompute from Odoo now). ok:false means nothing changed: say why and offer freeDates.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...CHANGE_ACTIONS, 'undo', 'rebuild'] }, id: string('Round id (PMP-02) or Odoo code (E05953).'), newDate: string('YYYY-MM-DD'), shiftDays, instructor: string('Name in Latin letters.'),
          series: string('Series name.'), days: { type: 'integer', description: 'Days between rounds.' }, from: string('YYYY-MM-DD'), to: string('YYYY-MM-DD'), reason: string('Why the days are closed.'), holiday: string('Exact holiday name.'), stopsSessions: { type: 'boolean' },
        },
        required: ['action'],
      },
      run: async ({ action, ...args }) => {
        if (action === 'rebuild') {
          const saved = await rebuildPlan(user);
          return { ok: true, rounds: saved.plan.rounds.length, dataAsOf: saved.plan.dataAsOf, page: link() };
        }
        return { ...(await changePlan(user, action, args)), page: link(args.id ? `?q=${encodeURIComponent(args.id)}` : '') };
      },
    });
  }
  if (can(user, PERMISSIONS.EVENTS_EDIT_ODOO)) {
    tools.push(
      {
        name: 'odoo_course_change_preview',
        title: 'Preview a course change in Odoo',
        description:
          'Work out a change to a course that is IN ODOO (code like E05953) without writing anything: a new start date (its sessions, and the later courses of its package, move with it, skipping holidays) and/or a new instructor. Returns changeId, what moves, registered clients and warnings. Then call odoo_course_change_apply with that changeId in the same turn. Only courses that have not started.',
        inputSchema: { type: 'object', properties: { code: string('e.g. E05953'), newDate: string('New start, YYYY-MM-DD.'), shiftDays, instructor: string('New instructor, in Latin letters.') }, required: ['code'] },
        run: (args) => (deps.previewChange ?? previewChange)(user, args),
      },
      {
        name: 'odoo_course_change_apply',
        title: 'Write a course change to Odoo',
        write: true,
        description: 'Write a previewed change to LIVE Odoo, sessions and Zoom meetings included. The person is shown the exact change and must confirm; do not ask for a confirmation in words yourself. status "running" means the result will reach them as its own message.',
        inputSchema: { type: 'object', properties: { changeId: string('From odoo_course_change_preview.') }, required: ['changeId'] },
        run: async ({ changeId }) => {
          const job = (deps.applyOdooChange ?? applyOdooChange)(user, changeId);
          let timer;
          const slow = new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), waitMs);
          });
          const out = await Promise.race([job, slow]).finally(() => clearTimeout(timer));
          if (out) return { ...out, page: link() };
          const send = deps.send ?? (async (...a) => (await import('./checkins.js')).sendAsAssistant(...a));
          job
            .then((done) => send(chat, user, resultText(done), {}), (error) => send(chat, user, `التعديل في أودو وقف: ${error?.message}. اطلبه تاني عشان نشوف وصل لفين.`, {}))
            .catch((error) => console.warn('[events] odoo change result not delivered —', error?.message));
          return { status: 'running', note: 'Still writing to Odoo. The result will arrive as its own message; do not say it is done.' };
        },
      }
    );
  }
  return tools.map((tool) => ({ ...tool, run: refusedAsAnswer(tool.run) }));
}

/** The confirmation card's lines for a plan or Odoo change, or null for any other tool. */
export async function describePlanAction(action, ar) {
  const args = action.args ?? {};
  if (action.name === 'odoo_course_change_apply') {
    const change = await getChange(args.changeId);
    const title = ar ? 'تعديل في أودو (LIVE)' : 'Change in Odoo (LIVE)';
    if (!change) return { name: action.name, title, details: [[ar ? 'تنبيه' : 'Note', ar ? 'المعاينة مش موجودة، التعديل مش هيتنفذ.' : 'The preview is missing; nothing will be written.']] };
    const { event, dates, instructor, warnings } = change.shown;
    const sum = (key) => dates.reduce((n, d) => n + d[key], 0);
    return {
      name: action.name,
      title,
      details: [
        [ar ? 'الكورس' : 'Course', `${event.code} — ${event.name} (${ar ? 'مسجلين' : 'registered'}: ${event.registered})`],
        ...dates.map((d) => [d.code, ar ? `من ${d.from} لـ ${d.to}، وينتهي ${d.end}` : `${d.from} → ${d.to}, ends ${d.end}`]),
        ...(dates.length ? [[ar ? 'هيتحرك' : 'Moves', ar ? `${sum('sessions')} محاضرة، منهم ${sum('zoomMeetings')} ميتنج Zoom` : `${sum('sessions')} sessions, ${sum('zoomMeetings')} Zoom meetings`]] : []),
        ...(instructor ? [[ar ? 'المحاضر' : 'Instructor', ar ? `${instructor.from} ← ${instructor.to}` : `${instructor.from} → ${instructor.to}`]] : []),
        ...warnings.map((w) => [ar ? 'تنبيه' : 'Warning', w]),
      ],
    };
  }
  if (action.name === 'course_plan_change') {
    const title = {
      move_round: ['نقل دورة في الخطة', 'Move a planned round'], move_event: ['اقتراح ميعاد جديد في الخطة', 'Propose a new date in the plan'], set_instructor: ['محاضر مقترح في الخطة', 'Suggest an instructor'],
      set_gap: ['المسافة بين الدورات', 'Gap between rounds'], close_days: ['أيام مقفولة في الخطة', 'Closed days'], holiday_policy: ['إجازة رسمية في الخطة', 'Holiday policy'], undo: ['الرجوع عن آخر تعديل في الخطة', 'Undo the last plan change'], rebuild: ['حساب الخطة من جديد', 'Recompute the plan'],
    }[args.action] ?? ['تعديل الخطة', 'Change the plan'];
    const label = { id: ['الدورة', 'Round'], newDate: ['الميعاد', 'Date'], shiftDays: ['يتحرك (أيام)', 'Shift (days)'], instructor: ['المحاضر', 'Instructor'], series: ['السلسلة', 'Series'], days: ['أيام', 'Days'], from: ['من', 'From'], to: ['لـ', 'To'], reason: ['السبب', 'Reason'], holiday: ['الإجازة', 'Holiday'], stopsSessions: ['المحاضرات تقف', 'Sessions stop'] };
    return {
      name: action.name,
      title: title[ar ? 0 : 1],
      details: [
        ...Object.entries(args).filter(([key]) => label[key]).map(([key, value]) => [label[key][ar ? 0 : 1], typeof value === 'boolean' ? (ar ? (value ? 'أيوه' : 'لأ') : value ? 'yes' : 'no') : String(value)]),
        [ar ? 'أودو' : 'Odoo', ar ? 'مش هيتغير فيه حاجة' : 'not touched'],
      ],
    };
  }
  return null;
}
