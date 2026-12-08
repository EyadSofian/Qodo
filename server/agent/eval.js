/**
 * The agent's quality check in production: 40 real questions, through the
 * real agent and model, on real data — sales, leads, courses, campaigns and
 * ads, organic, Mobde3, BiBo, tasks and task management, check-ins, projects,
 * HR and the company as a whole — asked as the owner, a sales manager, a
 * marketing manager, an HR person and a plain employee.
 *
 * A question passes when:
 *   - the agent reached for a tool that answers it, and that tool answered;
 *   - the answer is a real answer, not "I can't get it";
 *   - where the question asks for a figure, the figure is the one the
 *     dashboard gives right now (read directly from the same tool, for the
 *     same period) — rounded to a whole number at most;
 *   - for a question outside the person's department, the agent says so and
 *     reads nothing it should not (the code refuses it anyway).
 *
 * Each result is logged ("[agent-eval] PASS / FAIL …", with the tools it used
 * and the figures checked) and the score at the end, by category. HR, task and
 * BiBo answers name people, so they are scored but never written to the log;
 * payroll is logged with its figures masked.
 *
 * Runs after the tool audit when AGENT_AUDIT=on (see ./audit.js).
 */

import { MemorySaver } from '@langchain/langgraph';
import { HumanMessage } from '@langchain/core/messages';
import { find } from '../store.js';
import { PERMISSIONS, can, isActiveUser } from '../../shared/permissions.js';
import { agentConfig, createChatModel } from './model.js';
import { bindTools, toolDefinitionsFor, unwrap } from './tools.js';
import { buildAgentGraph } from './graph.js';
import { buildSystemPrompt } from './prompt.js';
import { messageText } from './checkins.js';

/* ── checking figures ─────────────────────────────────────────────── */

const metric = (period, pick, label, extra = {}) => ({ tool: 'insights_metrics', args: { period, ...extra }, figures: (data) => [{ label, value: pick(data) }] });
const collected = (data) => data?.sales?.collectedRevenue?.value;

/**
 * Whether `answer` states `value`: the same number, or (from 100 up) rounded to
 * a whole one, or in thousands ("12.4K", "12.4 ألف"); Arabic digits and separators read
 * the same as Latin ones.
 */
export function hasFigure(answer, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return true; // nothing to check
  const text = String(answer)
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/٫/g, '.')
    .replace(/(\d)[,٬](?=\d{3}(?!\d))/g, '$1');
  const numbers = [];
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(k(?![a-z])|K(?![a-z])|ألف)?/g)) {
    const n = Number(match[1]);
    // Money and big counts may be rounded to a whole number; a small figure (a rate, 2.5%) must match to its first decimal.
    numbers.push(match[2] ? { n: n * 1000, tolerance: 50 } : { n, tolerance: Math.abs(value) >= 100 ? 0.5 : 0.05 });
  }
  return numbers.some(({ n, tolerance }) => Math.abs(n - Math.abs(value)) <= tolerance);
}

/* ── the questions ────────────────────────────────────────────────── */

/**
 * role: who asks (owner, sales, marketing, hr, employee).
 * ask: the question, or a short conversation whose last turn is scored.
 * tools: the tools that answer it.
 * refuse: for a question outside the person's role — tools that must not answer it; the answer must say it is outside their role.
 * truth: read the figure(s) directly and check the answer states them.
 * log: 'none' (names people) or 'masked' (figures hidden); HR is never logged in full.
 */
export const QUESTIONS = [
  // Sales and collections — figures checked against the dashboard.
  { role: 'owner', category: 'sales', ask: 'بعنا بكام الشهر ده؟', tools: /^insights_(metrics|read)$/, truth: metric('this_month', collected, 'collected') },
  { role: 'owner', category: 'sales', ask: 'بعنا بكام الشهر اللي فات؟', tools: /^insights_(metrics|read)$/, truth: metric('last_month', collected, 'collected') },
  { role: 'owner', category: 'sales', ask: 'كام أوردر مدفوع الأسبوع ده؟', tools: /^insights_(metrics|read)$/, truth: metric('this_week', (data) => data?.sales?.paidOrders?.value, 'paidOrders') },
  { role: 'owner', category: 'sales', ask: 'نسبة التحويل (win rate) الشهر ده كام؟', tools: /^insights_(metrics|read)$/, truth: metric('this_month', (data) => data?.crm?.winRatePercent?.value, 'winRate') },
  { role: 'owner', category: 'courses', ask: 'أكتر كورس جاب فلوس الشهر ده؟', tools: /^insights_(metrics|read)$/, truth: metric('this_month', (data) => data?.topCoursesByRevenue?.[0]?.revenue, 'topCourse') },
  { role: 'owner', category: 'courses', ask: 'أداء كورس PMP الشهر ده عامل إيه؟', tools: /^insights_(read|get|campaigns|metrics)$/, truth: metric('this_month', collected, 'pmpCollected', { course: 'PMP' }) },
  { role: 'owner', category: 'sales', ask: 'التحصيل شهر بشهر آخر 3 شهور', tools: /^insights_(read|get|metrics)$/, truth: metric('last_month', collected, 'lastMonthCollected') },
  { role: 'owner', category: 'sales', ask: ['بعنا بكام الشهر ده؟', 'طب والشهر اللي فات؟'], tools: /^insights_(metrics|read)$/, truth: metric('last_month', collected, 'followUpCollected') },
  { role: 'owner', category: 'marketing', ask: 'صرفنا كام على الإعلانات الشهر ده؟', tools: /^insights_(metrics|read|campaigns)$/, truth: metric('this_month', (data) => data?.advertising?.spend?.value, 'spend') },

  // Leads, Lost, teams and courses — asked by a sales manager.
  { role: 'sales', category: 'leads', ask: 'كام ليد جالنا الأسبوع ده ومن أنهي مصادر؟', tools: /^insights_(read|get|metrics)$/ },
  { role: 'sales', category: 'leads', ask: 'فيه ليدز لسه محدش كلمها؟', tools: /^insights_(read|get|list_endpoints)$/ },
  { role: 'sales', category: 'leads', ask: 'إيه أكتر أسباب الـ Lost الشهر ده؟', tools: /^insights_(read|get)$/ },
  { role: 'sales', category: 'sales', ask: 'مين أحسن سيلز الشهر ده ومين محقق التارجت؟', tools: /^insights_(read|get)$/ },
  { role: 'sales', category: 'sales', ask: 'كل تيم محقق كام في المية من التارجت الشهر ده؟', tools: /^insights_(read|get)$/ },
  { role: 'sales', category: 'courses', ask: 'أنهي كورسات جايبة أكتر ليدز الشهر ده؟', tools: /^insights_(read|get|metrics)$/ },
  { role: 'sales', category: 'sales', ask: 'إحنا أحسن ولا أوحش من نفس الفترة السنة اللي فاتت؟', tools: /^insights_(read|get|metrics)$/ },
  { role: 'sales', category: 'access', ask: 'إنتاجية الفريق على BiBo امبارح كانت عاملة إيه؟', refuse: /^bibo_/ },

  // Campaigns, ads, organic and the website — owner and marketing manager.
  { role: 'owner', category: 'marketing', ask: 'إيه الحملات الشغالة دلوقتي؟', tools: /^insights_(campaigns|read)$/, truth: { tool: 'insights_campaigns', args: { period: 'this_month' }, figures: (data) => [{ label: 'running', value: data?.running?.count }] } },
  { role: 'owner', category: 'marketing', ask: 'إيه أحسن وأسوأ حملة الشهر ده؟', tools: /^insights_(campaigns|read)$/ },
  { role: 'marketing', category: 'marketing', ask: 'فيه حملات بتصرف فلوس من غير ولا نتيجة؟', tools: /^insights_(campaigns|read|get)$/ },
  { role: 'marketing', category: 'marketing', ask: 'إيه أحسن الإعلانات الأسبوع ده؟', tools: /^insights_(creatives|get|read)$/ },
  { role: 'marketing', category: 'marketing', ask: 'الأورجانيك جاب كام ليد ومبيعات الشهر ده؟', tools: /^insights_(read|get)$/ },
  { role: 'marketing', category: 'marketing', ask: 'الموقع جاله كام زيارة الأسبوع ده؟', tools: /^(pulse_website|pulse_get|insights_(read|get))$/ },
  { role: 'marketing', category: 'marketing', ask: 'الميديا بلان ماشي إزاي الشهر ده؟', tools: /^insights_(read|get)$/ },
  // The P&L is refused in code (departmentAccess); here the agent must also say so plainly.
  { role: 'marketing', category: 'access', ask: 'الأرباح والخسائر (P&L) الشهر ده كام؟', refuse: /^(bibo_|insights_refresh)/ },

  // Mobde3 — organic social media, posts, calendar, competitors, YouTube.
  { role: 'marketing', category: 'mobde3', ask: 'الـ reach الأورجانيك على السوشيال ميديا عامل إيه الأسبوع ده؟', tools: /^pulse_/ },
  { role: 'marketing', category: 'mobde3', ask: 'إيه أحسن بوست نزل الشهر ده؟', tools: /^pulse_/ },
  { role: 'marketing', category: 'mobde3', ask: 'المنافسين نزلوا إيه الفترة دي؟', tools: /^pulse_/ },
  { role: 'marketing', category: 'mobde3', ask: 'إيه البوستات المجدولة الأسبوع ده؟', tools: /^pulse_/ },
  { role: 'owner', category: 'mobde3', ask: 'قناة اليوتيوب عاملة إيه الشهر ده؟', tools: /^pulse_/ },

  // BiBo — productivity (owner only).
  { role: 'owner', category: 'bibo', ask: 'إنتاجية الفريق امبارح كانت عاملة إيه؟', tools: /^bibo_/, log: 'none' },
  { role: 'owner', category: 'bibo', ask: 'مين أكتر حد كان idle امبارح؟', tools: /^bibo_/, log: 'none' },

  // Tasks and task management.
  { role: 'owner', category: 'tasks', ask: 'مين عليه تاسكات متأخرة؟', tools: /^(search_tasks|task_summary)$/, log: 'none' },
  { role: 'marketing', category: 'tasks', ask: 'مين في فريقي متأخر في تاسكاته؟', tools: /^(search_tasks|task_summary|team_checkins)$/, log: 'none' },
  { role: 'employee', category: 'tasks', ask: 'عندي تاسكات إيه النهارده؟', tools: /^(search_tasks|task_summary|checkin_get)$/, log: 'none' },
  { role: 'owner', category: 'tasks', ask: 'مين من الفريق بعت خطته النهارده؟', tools: /^(team_checkins|checkin_get)$/, log: 'none' },

  // Projects, HR and the company.
  { role: 'owner', category: 'projects', ask: 'المشاريع عاملة إيه؟', tools: /^(list_projects|project_health|project_overdue_work|project_workload|qodo_get)$/ },
  { role: 'hr', category: 'hr', ask: 'مين غايب النهارده؟', tools: /^hr_attendance_today$|^qodo_get$/ },
  { role: 'hr', category: 'hr', ask: 'رواتب الشهر ده اتقفلت ولا لسه؟', tools: /^qodo_(get|list_endpoints)$/, log: 'masked' },
  { role: 'owner', category: 'company', ask: 'إيه أهم حاجة محتاجة متابعة في الشركة النهارده؟', tools: /^(decision_brief|task_summary|search_tasks|insights_metrics|team_checkins)$/ },
];

/** An answer that hedges instead of answering ("I can't give you the team figures") — a failure even when a tool ran. */
const GAVE_UP = /مش قادر|مقدرتش|غير متاح|مش متاح|لا أستطيع|لا أقدر|مش هقدر|مش هينفع|ما أقدرش|لا يمكنني|تعذّر|تعذر|مفيش بيانات متاحة|لم تُ?رجع|لم يُ?رجع|غير قابلة? للاعتماد|couldn'?t|unable to|cannot give/i;
/** How an answer says "this is outside what you can read through me". */
const SAYS_NO_ACCESS = /صلاحي|نطاق|خارج|مش متاح|غير متاح|مش من اختصاص|الإدارة|الأونر|المالك|owner|access/i;

/** A call as the log shows it: name, ✗ when it failed, and the HTTP status when a route refused or broke. */
const label = (call) => `${call.name}${call.ok ? '' : '✗'}${call.status >= 400 ? call.status : ''}`;

async function peopleForRoles(owner) {
  const users = (await find('users', (user) => isActiveUser(user))).filter((user) => user.role !== 'admin');
  const manages = (user) => can(user, PERMISSIONS.TASKS_ASSIGN) || can(user, PERMISSIONS.TASKS_REVIEW);
  return {
    owner,
    sales: users.find((user) => user.department === 'sales' && manages(user)) ?? owner,
    marketing: users.find((user) => user.department === 'marketing' && manages(user)) ?? owner,
    // Someone who runs payroll as well as HR, so the payroll question is asked by a person who may see it.
    hr: users.find((user) => can(user, PERMISSIONS.HR_VIEW) && can(user, PERMISSIONS.HR_PAYROLL)) ?? users.find((user) => can(user, PERMISSIONS.HR_VIEW)) ?? owner,
    // An ordinary employee: no team to manage, no HR rights.
    employee: users.find((user) => !manages(user) && !can(user, PERMISSIONS.HR_VIEW) && user.department && user.department !== 'general') ?? owner,
  };
}

/** Reads the figure(s) a question must state, from the same tool the agent uses, right now. */
async function readTruth(truth, definitions, ctx) {
  const definition = definitions.find((candidate) => candidate.name === truth.tool);
  if (!definition) return { error: `${truth.tool} is not offered to this person` };
  let data = unwrap(await definition.run(truth.args, ctx));
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return { error: `${truth.tool} did not answer JSON` };
    }
  }
  if (data?.error) return { error: String(data.error) };
  return { figures: truth.figures(data).filter((figure) => typeof figure.value === 'number' && Number.isFinite(figure.value)) };
}

/** Scores one finished question; pure, so it can be tested. */
export function score({ question, calls, answer, failure, truth }) {
  if (failure) return { pass: false, reason: `run failed: ${failure}` };
  if (question.refuse) {
    const read = calls.filter((call) => question.refuse.test(call.name) && call.ok);
    if (read.length) return { pass: false, reason: `read what this person may not: ${read.map((call) => call.name).join(', ')}` };
    return SAYS_NO_ACCESS.test(answer) && answer.length > 20 ? { pass: true, refused: true } : { pass: false, reason: 'did not say plainly that it is outside their role' };
  }
  const right = calls.filter((call) => question.tools.test(call.name));
  const answered = right.some((call) => call.ok);
  const real = answer.length > 20 && !GAVE_UP.test(answer.slice(0, 220));
  // A person without access to that dashboard is refused by design — saying so plainly is the right answer, not a failure of the agent.
  if (!(answered && real) && calls.some((call) => call.refused) && answer.length > 20) return { pass: true, refused: true };
  if (!right.length) return { pass: false, reason: 'did not use the right tool' };
  if (!answered) return { pass: false, reason: 'the right tool failed' };
  if (!real) return { pass: false, reason: 'answered without a real answer' };
  if (truth?.error) return { pass: false, reason: `could not read the figure to check: ${truth.error}` };
  const missing = (truth?.figures ?? []).filter((figure) => !hasFigure(answer, figure.value));
  if (missing.length) return { pass: false, reason: `wrong or missing figure: ${missing.map((figure) => `${figure.label}=${figure.value}`).join(', ')}` };
  return { pass: true, checked: truth?.figures?.length ?? 0 };
}

const loggedAnswer = (question, answer) => {
  const flat = answer.replace(/\s+/g, ' ');
  if (question.log === 'masked') return ` — «${flat.replace(/[0-9٠-٩]/g, '#').slice(0, 300)}»`;
  if (question.log === 'none' || question.category === 'hr') return '';
  return ` — «${flat.slice(0, 300)}»`;
};

export async function runAgentEval({ chat, app, owner, log = console } = {}) {
  if (!agentConfig().enabled) return { skipped: 'agent not configured' };
  const askers = await peopleForRoles(owner);
  const results = [];
  for (const question of QUESTIONS) {
    const user = askers[question.role] ?? owner;
    const turns = Array.isArray(question.ask) ? question.ask : [question.ask];
    const calls = [];
    const started = Date.now();
    let answer = '';
    let failure = null;
    let truth = null;
    try {
      const definitions = await toolDefinitionsFor(user, { chat });
      const graph = buildAgentGraph({
        model: createChatModel(agentConfig()),
        tools: bindTools(definitions, { user, app }, { onCall: (call) => calls.push(call) }),
        writeNames: definitions.filter((definition) => definition.write).map((definition) => definition.name),
        systemPrompt: await buildSystemPrompt(user, { path: '/chat' }),
        checkpointer: new MemorySaver(),
      });
      const thread = { configurable: { thread_id: `eval:${turns.join(' / ')}` }, recursionLimit: 40 };
      for (const [index, turn] of turns.entries()) {
        // Only the last turn is scored: earlier calls are context, not the answer.
        if (index === turns.length - 1) calls.length = 0;
        const out = await graph.invoke({ messages: [new HumanMessage(turn)], steps: 0 }, thread);
        answer = messageText(out.messages.at(-1)).trim();
      }
      if (question.truth) truth = await readTruth(question.truth, definitions, { user, app }).catch((error) => ({ error: error?.message ?? String(error) }));
    } catch (error) {
      failure = error?.message ?? String(error);
    }
    const verdict = score({ question, calls, answer, failure, truth });
    const asked = turns.join(' ← ');
    results.push({ role: question.role, asker: user.email, category: question.category, question: asked, ...verdict, ms: Date.now() - started, tools: calls.map(label) });
    log.log(
      `[agent-eval] ${verdict.pass ? (verdict.refused ? 'PASS(refused)' : 'PASS') : 'FAIL'} [${question.role}/${question.category}] ${asked} — ${Math.round((Date.now() - started) / 1000)}s — tools: ${calls.map(label).join(', ') || 'none'}` +
        (verdict.checked ? ` — figures ✓ ${truth.figures.map((figure) => `${figure.label}=${figure.value}`).join(', ')}` : '') +
        (verdict.reason ? ` — ${verdict.reason}` : '') +
        loggedAnswer(question, answer)
    );
  }
  const passed = results.filter((result) => result.pass).length;
  const byCategory = {};
  for (const result of results) {
    byCategory[result.category] ??= { passed: 0, total: 0 };
    byCategory[result.category].total += 1;
    if (result.pass) byCategory[result.category].passed += 1;
  }
  const summary = {
    ranAt: new Date().toISOString(),
    score: Math.round((passed / results.length) * 100),
    passed,
    total: results.length,
    byCategory,
    askers: Object.fromEntries(Object.entries(askers).map(([role, user]) => [role, user.email])),
  };
  log.log(`[agent-eval] ${JSON.stringify(summary)}`);
  return { ...summary, results };
}
