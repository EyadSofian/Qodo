/**
 * Fixed reports: the daily reports management asked for in a set design, as
 * pictures, with every figure computed in code from the systems — no model
 * writes a number.
 *
 *   sales         تقرير المبيعات في صورتين (اليوم السابق + المقارنات)
 *   marketing     تقرير التسويق اليومي في صورة واحدة
 *   leads         توزيع الليدز وأداء التحويل في صورة واحدة
 *   productivity  إنتاجية اليوم السابق
 *   attendance    حضور اليوم (يُرسل الساعة 3 مساءً)
 *   mobde3        منشورات اليوم السابق على Mobde3
 *
 * Each template is a module with `build({ call, user, now, day })` that reads
 * through `call` (the person's own tools, ./common.js) and returns
 * `{ text, pages }`: a few lines for the chat, and one report payload per
 * picture in the shape ../reportFile.js lays out (title, subtitle, summary,
 * blocks). A scheduled report with `template` set runs here instead of the
 * model (../schedules.js); in chat the `fixed_report` tool runs the same.
 */

import { cleanReport, renderFile, reportHtml } from '../reportFile.js';
import { create, findOne, getStore } from '../../store.js';
import { toolCaller } from './common.js';
import { FIXED_REPORT_NAMES } from './ids.js';
import sales from './sales.js';
import marketing from './marketing.js';
import leads from './leads.js';
import productivity from './productivity.js';
import attendance from './attendance.js';
import mobde3 from './mobde3.js';

export const FIXED_REPORTS = [sales, marketing, leads, productivity, attendance, mobde3];
export const FIXED_REPORT_IDS = FIXED_REPORTS.map((report) => report.id);
for (const id of FIXED_REPORT_IDS) if (!FIXED_REPORT_NAMES[id]) throw new Error(`fixedReports/ids.js is missing "${id}"`);

/**
 * The numbers people may adjust from chat (set_report_setting), kept in the
 * `settings` collection as one row: { leads: { dailyTarget } }.
 */
export const SETTINGS_ID = 'fixedReports';
export const ADJUSTABLE = {
  'leads.dailyTarget': { min: 1, max: 100_000, label: 'هدف الليدز اليومي (تقرير توزيع الليدز)' },
};

export async function reportSettings() {
  return (await findOne('settings', (row) => row.id === SETTINGS_ID))?.value ?? {};
}

export async function setReportSetting(key, value, { actor } = {}) {
  const rule = ADJUSTABLE[key];
  if (!rule) throw Object.assign(new Error(`Unknown setting "${key}". Known: ${Object.keys(ADJUSTABLE).join(', ')}.`), { code: 'setting_unknown' });
  const number = value === null ? null : Number(value);
  if (number !== null && (!Number.isFinite(number) || number < rule.min || number > rule.max)) {
    throw Object.assign(new Error(`${key} must be a number ${rule.min}–${rule.max}, or null to clear it.`), { code: 'setting_bad_value' });
  }
  const current = await reportSettings();
  const [group, field] = key.split('.');
  const next = { ...current, [group]: { ...(current[group] ?? {}), [field]: number } };
  const row = { value: next, updatedAt: new Date().toISOString(), ...(actor ? { updatedBy: actor.id } : {}) };
  const existing = await findOne('settings', (item) => item.id === SETTINGS_ID);
  if (existing) await (await getStore()).update('settings', SETTINGS_ID, row);
  else await create('settings', { id: SETTINGS_ID, ...row });
  return next;
}

export function fixedReport(id) {
  return FIXED_REPORTS.find((report) => report.id === id) ?? null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const fileName = (title, index, total) => {
  const base = String(title).replace(/[\\/:*?"<>|\n]+/g, ' ').trim().slice(0, 60) || 'report';
  return `${base}${total > 1 ? ` (${index + 1} من ${total})` : ''}.png`;
};

/**
 * Builds one template for `user` and prints its pictures.
 * → { text, files: [{ name, mime, bytes }], pages, renderError? }
 * `deps.call` / `deps.render` replace the tools and the printer in tests.
 */
export async function runFixedReport(id, { user, now = new Date(), day = null, app, chat, deps = {} } = {}) {
  const template = fixedReport(id);
  if (!template) throw Object.assign(new Error(`Unknown fixed report "${id}". Known: ${FIXED_REPORT_IDS.join(', ')}.`), { code: 'fixed_report_unknown' });
  const call = deps.call ?? (await toolCaller(user, { app, chat }));
  const settings = deps.settings ?? (await reportSettings().catch(() => ({})));
  const built = await template.build({ call, user, now, day: DAY.test(String(day || '')) ? day : null, settings });
  const pages = (built.pages ?? []).map((page) => cleanReport(page));
  const render = deps.render ?? ((html) => renderFile(html, 'png'));
  const files = [];
  let renderError = null;
  for (const [index, page] of pages.entries()) {
    try {
      const bytes = await render(reportHtml(page, { format: 'png', author: user?.name ?? '', generatedAt: now }), page);
      files.push({ name: fileName(page.title, index, pages.length), mime: 'image/png', bytes });
    } catch (error) {
      renderError = error?.message || 'render failed';
      break;
    }
  }
  let text = String(built.text || '').trim();
  if (renderError) text = `${text}\n\n⚠️ الصورة ما اتعملتش المرة دي (${renderError}).`.trim();
  return { text, files: renderError ? [] : files, pages, ...(renderError ? { renderError } : {}) };
}

/** The chat tool: one of the set reports, on demand. Its pictures go out with the reply. */
export function fixedReportTools() {
  return [
    {
      name: 'fixed_report',
      title: 'Set daily report as pictures',
      description:
        'One of the set daily reports management asked for, computed in code and sent as pictures with your reply: ' +
        FIXED_REPORTS.map((report) => `"${report.id}" — ${report.describe}`).join('; ') +
        '. Use it whenever they ask for one of these reports by name or meaning (e.g. «تقرير المبيعات في صورتين», «تقرير الحضور», «تقرير الإنتاجية», «تقرير Mobde3»). ' +
        'After it returns attached: true, answer with its "text" as it is, nothing more — the pictures carry the figures. For a repeating one use create_schedule with kind "report" and this template.',
      inputSchema: {
        type: 'object',
        properties: {
          template: { type: 'string', enum: FIXED_REPORT_IDS },
          day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Optional day the report is about (YYYY-MM-DD). Default: the report\'s usual day (yesterday; today for attendance).' },
        },
        required: ['template'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      async run(args, ctx) {
        try {
          const out = await runFixedReport(args.template, { user: ctx.user, app: ctx.app, day: args.day });
          if (Array.isArray(ctx.outbox)) ctx.outbox.push(...out.files);
          return { attached: Array.isArray(ctx.outbox) && out.files.length > 0, pictures: out.files.length, text: out.text, ...(out.renderError ? { renderError: out.renderError } : {}) };
        } catch (error) {
          return { attached: false, error: error.message };
        }
      },
    },
    {
      name: 'set_report_setting',
      write: true,
      title: 'Adjust a number in the set reports',
      description:
        'Admins: changes an adjustable number the set reports use — ' +
        Object.entries(ADJUSTABLE).map(([key, rule]) => `"${key}" = ${rule.label}`).join('; ') +
        ' (e.g. «خلي هدف الليدز اليومي 120»). value null clears it. Say back the new value in one line.',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', enum: Object.keys(ADJUSTABLE) },
          value: { type: ['number', 'null'] },
        },
        required: ['key', 'value'],
        additionalProperties: false,
      },
      async run(args, ctx) {
        if (ctx.user?.role !== 'admin') return { set: false, error: 'Only admins change the report settings.' };
        try {
          const settings = await setReportSetting(args.key, args.value, { actor: ctx.user });
          return { set: true, key: args.key, value: args.value, settings };
        } catch (error) {
          return { set: false, error: error.message };
        }
      },
    },
  ];
}
