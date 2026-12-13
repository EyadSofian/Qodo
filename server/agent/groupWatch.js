/**
 * The workspace's side of Mosaed in the background of chats
 * (server/chat/watcher.js): what the chat module cannot know by itself.
 *
 *   detectTask   one group message → is it work for someone? (the small model)
 *   awayOf       is this colleague on approved leave today? (Odoo, through HR)
 *   allowedIds   who wants this kind of Mosaed message (notificationPrefs)
 *
 * The chat inside Qodo calls these directly (`chatWatchHost`); the standalone
 * app reaches them through the signed agent bridge, by e-mail.
 */

import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { findOne } from '../store.js';
import { isActiveUser } from '../../shared/permissions.js';
import { agentConfig, createChatModel, withLiteFallback } from './model.js';
import { messageText } from './checkins.js';
import { myLeave } from '../hr/selfService.js';
import { assistantAllows } from '../notificationPrefs.js';

const RULES = `You read one message from a company group chat (Egyptian Arabic, Arabic or English) and decide whether it hands out, chases or reports a piece of work.

It IS work when: someone is asked to do or deliver something («يا عمر محتاجين التقرير قبل الخميس»), a deadline is set, someone is said to own a task («فلان عليه تاسك الحملة»), or work is reported late, stuck or waiting on someone («لسه مستنيين التصميم من مي»).
It is NOT work when: greetings, thanks, jokes, questions asking for information, opinions, announcements of something already done, or plans with no one to do them.

Return only JSON:
{"task": true|false, "title": "short task title in the message's language (max 80 chars)", "assigneeIds": ["ids from members, only people the work is clearly for"], "dueDate": "YYYY-MM-DD" | null, "priority": "low"|"normal"|"high"|"urgent", "why": "one short Arabic line on why it is work (e.g. «فيها ميعاد تسليم الخميس»)"}

When "asked" is true, the person themself chose «make this a task» on the message: "task" is always true — write the clearest title you can for what has to be done, and still resolve who and by when from the words (the sender asking someone, or a member named).

Rules: "task" false when in doubt (unless "asked"). Resolve names to member ids (Arabic or English spellings); never invent ids; leave assigneeIds empty when it is for the whole group or unclear. Work out relative dates («بكرة», «الخميس») from "today" (weeks start Saturday; Friday is the weekend). "priority" is "urgent" only for words like «ضروري / حالًا / urgent».`;

/** The JSON object in a model answer, or null. */
export function parseJson(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Keeps only what the chat may use: known member ids, a real date, a short title. */
export function cleanFinding(found, memberIds) {
  if (!found || found.task !== true) return null;
  const title = String(found.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!title) return null;
  const known = new Set(memberIds);
  return {
    task: true,
    title,
    assigneeIds: [...new Set((Array.isArray(found.assigneeIds) ? found.assigneeIds : []).map(String))].filter((id) => known.has(id)).slice(0, 10),
    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(found.dueDate ?? '') ? found.dueDate : null,
    priority: ['low', 'normal', 'high', 'urgent'].includes(found.priority) ? found.priority : 'normal',
    why: String(found.why || '').slice(0, 200),
  };
}

/** One group message → a work finding, or null. The small model, low effort. */
export async function detectTask(input, { model } = {}) {
  if (!model && !agentConfig().enabled) return null;
  const payload = {
    today: input.today,
    room: input.room,
    sender: input.sender?.name,
    message: input.text,
    before: (input.recent ?? []).slice(-3),
    members: (input.members ?? []).map((member) => ({ id: member.id, name: member.name, ...(member.title ? { title: member.title } : {}) })),
    ...(input.asked ? { asked: true } : {}),
  };
  const prompt = [new SystemMessage(RULES), new HumanMessage(JSON.stringify(payload))];
  const response = model ? await model.invoke(prompt) : await withLiteFallback((config) => createChatModel(config).invoke(prompt), { effort: 'low' });
  return cleanFinding(parseJson(messageText(response)), payload.members.map((member) => member.id));
}

/** `{ until, half }` when this person is on approved leave today (a remote / mission day is not leave), else null. */
export async function leaveToday(user, { deps = {} } = {}) {
  const leave = await (deps.myLeave ?? myLeave)(user).catch(() => null);
  const today = leave?.onLeaveToday;
  if (!today || today.away) return null;
  return { until: today.to && today.to !== leave.today ? today.to : null, half: Boolean(today.half) };
}

const userByEmail = (email) => findOne('users', (candidate) => isActiveUser(candidate) && String(candidate.email || '').toLowerCase() === String(email || '').toLowerCase());
const userById = (id) => findOne('users', (candidate) => candidate.id === id && isActiveUser(candidate));

/** The chat inside Qodo: its people are the workspace's people, same ids. */
export function chatWatchHost({ deps = {} } = {}) {
  return {
    detectTask: (_sender, input) => (deps.detectTask ?? detectTask)(input),
    async awayOf(asker, peer) {
      if (!(await assistantAllows(asker.id, 'awayNotice'))) return null;
      const user = await userById(peer.id);
      return user ? leaveToday(user, { deps }) : null;
    },
    async allowed(_sender, people, switchId) {
      const out = new Set();
      for (const person of people) if (await assistantAllows(person.id, switchId)) out.add(person.id);
      return out;
    },
  };
}

/** For the standalone app's bridge calls, by e-mail. */
export async function awayByEmail(askerEmail, peerEmail, { deps = {} } = {}) {
  const asker = await userByEmail(askerEmail);
  if (asker && !(await assistantAllows(asker.id, 'awayNotice'))) return null;
  const peer = await userByEmail(peerEmail);
  return peer ? leaveToday(peer, { deps }) : null;
}

/** E-mails (of those given) that want this kind of Mosaed message; people with no workspace account keep the default, on. */
export async function allowedEmails(emails, switchId) {
  const out = [];
  for (const email of emails ?? []) {
    const user = await userByEmail(email);
    if (!user || (await assistantAllows(user.id, switchId))) out.push(String(email).toLowerCase());
  }
  return out;
}
