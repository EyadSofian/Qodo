/**
 * Pending actions in words a person can check: who, what, when — not raw JSON.
 * Used by the in-app panel's confirmation card and by the chat, where the
 * same actions are listed in a message the person answers «موافق».
 */

import { find } from '../store.js';
import { DEPARTMENTS } from '../../shared/departments.js';
import { describePlanAction } from './planTools.js';

/** A confirmation card the person can read: who, what, when — not raw JSON. */
export async function describeActions(actions, lang) {
  const users = await find('users', () => true);
  const ar = lang !== 'en';
  return Promise.all(actions.map(async (action) => {
    const args = action.args ?? {};
    const plan = await describePlanAction(action, ar);
    if (plan) return plan;
    if (action.name === 'create_task') {
      const byEmail = (email) => users.find((u) => String(u.email || '').toLowerCase() === String(email).toLowerCase())?.name ?? email;
      const assignees = [args.assigneeEmail ? byEmail(args.assigneeEmail) : null, args.assigneeName].filter(Boolean);
      return {
        name: action.name,
        title: ar ? 'إنشاء مهمة' : 'Create a task',
        details: [
          [ar ? 'المهمة' : 'Task', args.title ?? ''],
          ...(assignees.length ? [[ar ? 'المكلّف' : 'Assignee', assignees[0]]] : []),
          ...(args.dueDate ? [[ar ? 'الاستحقاق' : 'Due', args.dueDate]] : []),
          ...(args.priority ? [[ar ? 'الأولوية' : 'Priority', ar ? ({ low: 'منخفضة', normal: 'عادية', high: 'عالية', urgent: 'عاجلة' }[args.priority] ?? args.priority) : args.priority]] : []),
          ...(args.department ? [[ar ? 'القسم' : 'Department', DEPARTMENTS.find((entry) => entry.id === args.department)?.[ar ? 'ar' : 'en'] ?? args.department]] : []),
        ],
      };
    }
    if (action.name === 'update_task_status') {
      return {
        name: action.name,
        title: ar ? 'تحديث حالة مهمة' : 'Update a task status',
        details: [
          [ar ? 'المهمة' : 'Task', args.title ?? args.taskId ?? ''],
          [ar ? 'الحالة' : 'Status', ar ? (args.status === 'done' ? 'خلصت' : 'بدأت') : args.status],
          ...(args.note ? [[ar ? 'ملاحظة' : 'Note', String(args.note).slice(0, 400)]] : []),
        ],
      };
    }
    if (action.name === 'chat_send_message') {
      return {
        name: action.name,
        title: ar ? 'رسالة في Qodo Chat' : 'Qodo Chat message',
        details: [
          [ar ? 'إلى' : 'To', (args.recipients ?? []).map((r) => users.find((u) => String(u.email || '').toLowerCase() === String(r).toLowerCase())?.name ?? r).join('، ')],
          [ar ? 'الرسالة' : 'Message', String(args.body ?? '').slice(0, 600)],
        ],
      };
    }
    const known = {
      insights_refresh_data: [ar ? 'تحديث بيانات Insights Hub من المصادر' : 'Refresh the Insights Hub data', ar ? 'بيشغّل زرار التحديث في الداشبورد (مرة كل دقيقتين).' : 'Runs the dashboard refresh (once every two minutes).'],
      pulse_create_draft: [ar ? 'مسودة بوست في مبدع' : 'A draft post in Mobde3', String(args.caption ?? args.text ?? args.title ?? '').slice(0, 400)],
    }[action.name];
    if (known) {
      return { name: action.name, title: known[0], details: known[1] ? [[ar ? 'التفاصيل' : 'Details', known[1]]] : [] };
    }
    // Anything else: a readable title, never the raw tool name alone.
    const readable = action.name.replace(/^(insights|pulse|bibo|qodo)_/, '').replace(/_/g, ' ');
    return {
      name: action.name,
      title: ar ? `إجراء: ${readable}` : readable,
      details: Object.entries(args).slice(0, 8).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
    };
  }));
}

/** The same actions as chat text: one bullet per action, its details on the lines under it. */
export function actionsAsText(described) {
  return described
    .map((action) => [`• ${action.title}`, ...action.details.filter(([, value]) => value).map(([label, value]) => `   ${label}: ${value}`)].join('\n'))
    .join('\n');
}
