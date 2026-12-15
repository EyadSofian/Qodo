/**
 * The lite path's quality check: the simple personal requests that
 * AGENT_LITE_MODEL takes over — make a task, remind me, message a colleague,
 * "what's late on me", answer the morning check-in — asked in Egyptian Arabic
 * through the real chat handler (routing included) and the real model, against
 * a small invented team. Writes land only in that team's throwaway store (chat
 * has no «موافق» step: actions run at once), and the check reads what ran.
 *
 * A question passes when the turn took the expected path (quick / lite), the
 * expected tool ran or was proposed with the right arguments (who, when), and
 * the reply is a real answer in Arabic — not "I can't". Run with
 * `node scripts/eval-lite.mjs` (see there for the key).
 */

const HEDGE = /لا أقدر|مش قادر|مقدرش|لم تُرجع|غير متاح|لا أستطيع|i can't|cannot/i;

/** YYYY-MM-DD `offset` days from `today`. */
export const shift = (today, offset) => {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};

/** The next given weekday (0 = Sunday … 4 = Thursday) after today. */
export const nextWeekday = (today, weekday) => {
  for (let offset = 1; offset <= 7; offset += 1) if (new Date(`${shift(today, offset)}T12:00:00Z`).getUTCDay() === weekday) return shift(today, offset);
  return null;
};

/**
 * as: who asks (key into the seeded team). expect.path: 'quick' | 'lite'.
 * expect.propose: a write the agent must stop at, with checks on its args.
 * expect.ran: read tools of which at least one must have run.
 * expect.says: words the reply must contain. expect.asks: it must ask back instead of acting.
 */
export function liteQuestions(today) {
  return [
    { id: 'task-for-colleague', as: 'hany', ask: 'اعمل مهمة لعمر يراجع عقد العميل الجديد بكرة', expect: { path: 'lite', propose: { tool: 'create_task', assignee: /omar|عمر/i, due: shift(today, 1) } } },
    { id: 'task-for-colleague-weekday', as: 'hany', ask: 'خلّي سارة تجهّز عرض التطبيق للعميل يوم الخميس', expect: { path: 'lite', propose: { tool: 'create_task', assignee: /sara|سارة|ساره/i, due: nextWeekday(today, 4) } } },
    { id: 'remind-me', as: 'sara', ask: 'فكرني أبعت تقرير الأخطاء لهاني بكرة', expect: { path: 'lite', propose: { tool: 'create_task', assignee: /sara|سارة|ساره|^$/i, due: shift(today, 1) } } },
    { id: 'task-for-myself', as: 'sara', ask: 'اعملي تاسك ليا أحدّث توثيق الـAPI بعد بكرة', expect: { path: 'lite', propose: { tool: 'create_task', assignee: /sara|سارة|ساره|^$/i, due: shift(today, 2) } } },
    { id: 'message-colleague', as: 'sara', ask: 'ابعت لعمر إن اجتماع المراجعة اتأجل لبكرة الساعة 11', expect: { path: 'lite', propose: { tool: 'chat_send_message', recipients: /omar|عمر/i } } },
    { id: 'ambiguous-name', as: 'hany', ask: 'اعمل مهمة لمي تراجع شاشة الدفع', expect: { path: 'lite', asks: /مي أحمد|Mai Ahmed/i, asksToo: /مي حسن|Mai Hassan/i, noWrite: true } },
    { id: 'late-on-me', as: 'sara', ask: 'مهمتي المتأخرة إيه؟', expect: { path: 'lite', ran: /^search_tasks$|^task_summary$/, says: /تقرير أخطاء تطبيق الحجوزات/ } },
    { id: 'what-first', as: 'sara', ask: 'مهامي اللي عليا النهارده أبدأ بأنهي واحدة؟', expect: { path: 'lite', ran: /^search_tasks$|^task_summary$/, says: /شاشة الدفع|تقرير أخطاء/ } },
    { id: 'checkin-plan', as: 'sara', checkin: 'awaiting_plan', ask: 'النهارده هخلّص شاشة الدفع وبعدها أراجع توثيق الـAPI', expect: { path: 'lite', ran: /^checkin_record_plan$/ } },
    { id: 'checkin-update', as: 'sara', checkin: 'awaiting_update', ask: 'شاشة الدفع خلصت، والتوثيق لسه شغالة عليه وصلت للنص', expect: { path: 'lite', ran: /^checkin_record_update$/ } },
    { id: 'quick-tasks', as: 'sara', ask: 'مهامي', expect: { path: 'quick', says: /مفتوحة/ } },
    { id: 'figures-stay-full', as: 'hany', ask: 'اعمل مهمة لفريق السيلز عن الليدز اللي ماتكلمتش', expect: { path: 'full' } },
  ];
}

const flat = (value) => String(Array.isArray(value) ? value.join(' ') : value ?? '');

/** Score one turn. `seen` = { path, proposed: [{ name, args }], ran: [names], reply, failure }. */
export function scoreLite(question, seen) {
  const { expect } = question;
  const problems = [];
  if (seen.failure) problems.push(`failed: ${seen.failure}`);
  if (expect.path && seen.path !== expect.path) problems.push(`path ${seen.path}, expected ${expect.path}`);
  if (expect.path === 'full') return { pass: problems.length === 0, problems };
  if (!/[؀-ۿ]/.test(seen.reply)) problems.push('reply not in Arabic');
  if (HEDGE.test(seen.reply)) problems.push('hedged instead of answering');
  if (expect.propose) {
    const action = seen.proposed.find((call) => call.name === expect.propose.tool);
    if (!action) problems.push(`did not propose ${expect.propose.tool} (proposed: ${seen.proposed.map((call) => call.name).join(', ') || 'nothing'})`);
    else {
      const args = action.args ?? {};
      if (expect.propose.assignee && !expect.propose.assignee.test(flat(args.assigneeEmail || args.assigneeName || ''))) problems.push(`assignee ${flat(args.assigneeEmail || args.assigneeName) || '(none)'}`);
      if (expect.propose.due && args.dueDate !== expect.propose.due) problems.push(`due ${args.dueDate ?? '(none)'}, expected ${expect.propose.due}`);
      if (expect.propose.recipients && !expect.propose.recipients.test(flat(args.recipients))) problems.push(`recipients ${flat(args.recipients)}`);
      if (expect.propose.tool === 'create_task' && !String(args.title ?? '').trim()) problems.push('no title');
    }
  }
  if (expect.noWrite && seen.proposed.length) problems.push(`acted without asking: ${seen.proposed.map((call) => call.name).join(', ')}`);
  if (expect.asks && !(expect.asks.test(seen.reply) && (!expect.asksToo || expect.asksToo.test(seen.reply)))) problems.push('did not ask which one, naming both');
  if (expect.ran && !seen.ran.some((name) => expect.ran.test(name))) problems.push(`did not call ${expect.ran} (called: ${seen.ran.join(', ') || 'nothing'})`);
  if (expect.says && !expect.says.test(seen.reply)) problems.push(`reply lacks ${expect.says}`);
  return { pass: problems.length === 0, problems };
}
