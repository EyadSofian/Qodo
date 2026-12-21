/**
 * What each person wants to be told about, by kind.
 *
 * Every workspace notification has a type (`task.assigned`, `calendar.reminder`,
 * `insights.leads_summary`…). Types are grouped into a few kinds a person can
 * recognise, and for each kind they choose:
 *
 *   all    the bell, a live pop-up and the phone (the default);
 *   bell   the bell only — found later, never interrupting;
 *   off    nothing at all.
 *
 * Kinds nobody may turn off (account and system notices, the "test
 * notifications" button) are simply not listed. The choice is applied in one
 * place, `deliverNotification`, so every module follows it.
 *
 * Qodo Assistant's own messages in the app (morning greeting, end-of-day
 * summary, task reminders, alerts from groups) are chat messages, not
 * notifications; their switches live here too (`assistant`) and the code that
 * sends each one reads them.
 */

import { createIfAbsent, findOne, getStore } from './store.js';

export const NOTIFICATION_KINDS = [
  { id: 'tasks', ar: 'المهام والمشاريع', en: 'Tasks and projects', match: /^(task|project|management|learning)\./ },
  { id: 'meetings', ar: 'الاجتماعات والمواعيد', en: 'Meetings and bookings', match: /^(calendar|booking)\./ },
  { id: 'hr', ar: 'الإجازات وشؤون الموظفين', en: 'Leave and HR', match: /^(personnel|recruitment|hr|leave)\./ },
  { id: 'reports', ar: 'التقارير والتوصيات', en: 'Reports and recommendations', match: /^(insights|digest)\./ },
  { id: 'messages', ar: 'الرسايل والبريد', en: 'Messages and mail', match: /^(mail|chat)\./ },
  { id: 'crm', ar: 'العملاء والمتابعات', en: 'Customers and follow-ups', match: /^crm\./ },
];

export const NOTIFICATION_LEVELS = ['all', 'bell', 'off'];

/** Qodo Assistant's messages in the app, each on its own switch. */
export const ASSISTANT_SWITCHES = [
  { id: 'morning', ar: 'رسالة الصبح بعد البصمة', en: 'Morning message after you clock in' },
  { id: 'evening', ar: 'ملخص آخر اليوم', en: 'End-of-day summary' },
  { id: 'groupAlerts', ar: 'تنبيهات المهام من الجروبات', en: 'Task alerts from groups' },
  { id: 'awayNotice', ar: 'تنبيه لما اللي بكلّمه في إجازة', en: 'Notice when the person I write to is on leave' },
];

const COLLECTION = 'notificationPrefs';

/** The kind a notification type belongs to, or null for those always delivered. */
export function kindOf(type) {
  const text = String(type || '');
  return NOTIFICATION_KINDS.find((kind) => kind.match.test(text))?.id ?? null;
}

function clean(doc) {
  const levels = {};
  for (const kind of NOTIFICATION_KINDS) {
    const level = doc?.levels?.[kind.id];
    levels[kind.id] = NOTIFICATION_LEVELS.includes(level) ? level : 'all';
  }
  const assistant = {};
  for (const item of ASSISTANT_SWITCHES) assistant[item.id] = doc?.assistant?.[item.id] !== false;
  return { levels, assistant };
}

export async function getNotificationPrefs(userId) {
  return clean(userId ? await findOne(COLLECTION, (item) => item.id === userId) : null);
}

/** Changes only what is given; anything unknown is ignored. */
export async function setNotificationPrefs(user, patch = {}) {
  const current = await getNotificationPrefs(user.id);
  const next = clean({
    levels: { ...current.levels, ...(patch.levels && typeof patch.levels === 'object' ? patch.levels : {}) },
    assistant: { ...current.assistant, ...(patch.assistant && typeof patch.assistant === 'object' ? patch.assistant : {}) },
  });
  const store = await getStore();
  const { created, doc } = await createIfAbsent(COLLECTION, { id: user.id, userId: user.id, ...next });
  if (!created) await store.update(COLLECTION, doc.id, next);
  return next;
}

/** `{ deliver, quiet }` for one notification to one person. */
export async function notificationDecision(userId, type) {
  const kind = kindOf(type);
  if (!kind) return { deliver: true, quiet: false };
  const { levels } = await getNotificationPrefs(userId);
  return { deliver: levels[kind] !== 'off', quiet: levels[kind] === 'bell' };
}

/** Whether one of Qodo Assistant's own messages may go to this person. */
export async function assistantAllows(userId, switchId) {
  const { assistant } = await getNotificationPrefs(userId);
  return assistant[switchId] !== false;
}

/** The form, for the screens: kinds, levels and switches with their labels and the person's choices. */
export async function notificationSettings(user) {
  const prefs = await getNotificationPrefs(user.id);
  return {
    kinds: NOTIFICATION_KINDS.map(({ id, ar, en }) => ({ id, ar, en, level: prefs.levels[id] })),
    assistant: ASSISTANT_SWITCHES.map(({ id, ar, en }) => ({ id, ar, en, on: prefs.assistant[id] })),
  };
}
