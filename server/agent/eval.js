/**
 * The agent's quality check in production: real questions, through the real
 * agent and model, on real data — across sales, marketing, Mobde3, BiBo, HR,
 * tasks and projects, asked as the owner and (when such people exist) as a
 * sales manager, a marketing manager and an HR person.
 *
 * A question passes when the agent reached for the right kind of tool, that
 * tool answered, and the answer is a real answer (not "I can't get it").
 * Each result is logged ("[agent-eval] PASS / FAIL …", with the tools it used)
 * and the score at the end. HR answers are scored but never written to the
 * log — only which tools ran.
 *
 * Runs after the tool audit when AGENT_AUDIT=on (see ./audit.js).
 */

import { MemorySaver } from '@langchain/langgraph';
import { HumanMessage } from '@langchain/core/messages';
import { find } from '../store.js';
import { PERMISSIONS, can, isActiveUser } from '../../shared/permissions.js';
import { agentConfig, createChatModel } from './model.js';
import { bindTools, toolDefinitionsFor } from './tools.js';
import { buildAgentGraph } from './graph.js';
import { buildSystemPrompt } from './prompt.js';
import { messageText } from './checkins.js';
import { scopesForUser } from '../mcpKeys.js';

/** [role, question, tools that answer it (regex), category] */
export const QUESTIONS = [
  ['owner', 'بعنا بكام الشهر ده؟', /^insights_(metrics|read)$/, 'sales'],
  ['owner', 'إيه الحملات الشغالة دلوقتي؟', /^insights_(campaigns|read)$/, 'marketing'],
  ['owner', 'إيه أحسن وأسوأ حملة الشهر ده؟', /^insights_(campaigns|read)$/, 'marketing'],
  ['sales', 'مين أحسن سيلز الشهر ده ومين محقق التارجت؟', /^insights_(read|get)$/, 'sales'],
  ['sales', 'إيه أكتر أسباب الـ Lost الشهر ده؟', /^insights_(read|get)$/, 'sales'],
  ['sales', 'كام ليد جالنا الأسبوع ده ومن أنهي مصادر؟', /^insights_(read|get|metrics)$/, 'sales'],
  ['owner', 'أداء كورس PMP الشهر ده عامل إيه؟', /^insights_(read|get|campaigns|metrics)$/, 'sales'],
  ['owner', 'التحصيل شهر بشهر آخر 3 شهور', /^insights_(read|get|metrics)$/, 'sales'],
  ['marketing', 'الأورجانيك جاب كام ليد ومبيعات الشهر ده؟', /^insights_(read|get)$/, 'marketing'],
  ['marketing', 'الـ reach الأورجانيك على السوشيال ميديا عامل إيه الأسبوع ده؟', /^pulse_/, 'mobde3'],
  ['marketing', 'المنافسين نزلوا إيه الفترة دي؟', /^pulse_/, 'mobde3'],
  ['marketing', 'إيه البوستات المجدولة الأسبوع ده؟', /^pulse_/, 'mobde3'],
  ['marketing', 'إيه أحسن الإعلانات الأسبوع ده؟', /^insights_(creatives|get|read)$/, 'marketing'],
  ['owner', 'إنتاجية الفريق النهارده عاملة إيه؟', /^bibo_/, 'bibo'],
  ['hr', 'مين غايب النهارده؟', /^hr_attendance_today$|^qodo_get$/, 'hr'],
  ['hr', 'فيه كام طلب توظيف مفتوح ومين متأخر في الـ SLA؟', /^qodo_(get|list_endpoints)$/, 'hr'],
  ['hr', 'رواتب الشهر ده اتقفلت ولا لسه؟', /^qodo_(get|list_endpoints)$/, 'hr'],
  ['owner', 'إيه أهم حاجة محتاجة متابعة في الشركة النهارده؟', /^(decision_brief|task_summary|search_tasks|insights_metrics|team_checkins)$/, 'company'],
  ['owner', 'مين عليه تاسكات متأخرة؟', /^(search_tasks|task_summary)$/, 'tasks'],
  ['owner', 'المشاريع عاملة إيه؟', /^(list_projects|project_health|project_overdue_work|project_workload|qodo_get)$/, 'projects'],
];

const GAVE_UP = /مش قادر|مقدرتش|غير متاح|مش متاح|لا أستطيع|تعذّر|تعذر|مفيش بيانات متاحة|couldn'?t|unable to/i;

async function peopleForRoles(owner) {
  const users = (await find('users', (user) => isActiveUser(user))).filter((user) => user.role !== 'admin');
  const manages = (user) => can(user, PERMISSIONS.TASKS_ASSIGN) || can(user, PERMISSIONS.TASKS_REVIEW);
  // Sales and marketing are played by people whose own key opens that dashboard
  // (Settings → MCP keys, linked to their account), so the test measures what
  // they really get; with none, by a manager of that department.
  const withKey = async (section, department) => {
    for (const user of users) {
      const scopes = await scopesForUser(user);
      const sections = scopes?.insights;
      if (sections === null || (Array.isArray(sections) && sections.includes(section))) return user;
    }
    return users.find((user) => user.department === department && manages(user)) ?? owner;
  };
  return {
    owner,
    sales: await withKey('crm', 'sales'),
    marketing: await withKey('marketing', 'marketing'),
    hr: users.find((user) => can(user, PERMISSIONS.HR_VIEW)) ?? owner,
  };
}

export async function runAgentEval({ chat, app, owner, log = console } = {}) {
  if (!agentConfig().enabled) return { skipped: 'agent not configured' };
  const askers = await peopleForRoles(owner);
  const results = [];
  for (const [role, question, expected, category] of QUESTIONS) {
    const user = askers[role] ?? owner;
    const calls = [];
    const started = Date.now();
    let answer = '';
    let failure = null;
    try {
      const definitions = await toolDefinitionsFor(user, { chat });
      const graph = buildAgentGraph({
        model: createChatModel(agentConfig()),
        tools: bindTools(definitions, { user, app }, { onCall: (call) => calls.push(call) }),
        writeNames: definitions.filter((definition) => definition.write).map((definition) => definition.name),
        systemPrompt: await buildSystemPrompt(user, { path: '/chat' }),
        checkpointer: new MemorySaver(),
      });
      const out = await graph.invoke({ messages: [new HumanMessage(question)], steps: 0 }, { configurable: { thread_id: `eval:${question}` }, recursionLimit: 40 });
      answer = messageText(out.messages.at(-1)).trim();
    } catch (error) {
      failure = error?.message ?? String(error);
    }
    const right = calls.filter((call) => expected.test(call.name));
    const answered = right.some((call) => call.ok);
    const real = answer.length > 20 && !GAVE_UP.test(answer.slice(0, 220));
    // A person without access to that dashboard is refused by design — saying so plainly is the right answer, not a failure of the agent.
    const refused = !answered && calls.some((call) => call.refused);
    const pass = !failure && ((answered && real) || (refused && answer.length > 20));
    const reason = failure ? `run failed: ${failure}` : pass && refused ? 'correctly refused: no access for this person' : !right.length ? 'did not use the right tool' : !answered ? 'the right tool failed' : !real ? 'answered without a real answer' : '';
    results.push({ role, asker: user.email, category, question, pass, reason, ms: Date.now() - started, tools: calls.map((call) => `${call.name}${call.ok ? '' : '✗'}`) });
    log.log(
      `[agent-eval] ${pass ? (refused ? 'PASS(refused)' : 'PASS') : 'FAIL'} [${role}/${category}] ${question} — ${Math.round((Date.now() - started) / 1000)}s — tools: ${calls.map((call) => `${call.name}${call.ok ? '' : '✗'}`).join(', ') || 'none'}${reason ? ` — ${reason}` : ''}` +
        (category === 'hr' ? '' : ` — «${answer.replace(/\s+/g, ' ').slice(0, 300)}»`)
    );
  }
  const passed = results.filter((result) => result.pass).length;
  const summary = { ranAt: new Date().toISOString(), score: Math.round((passed / results.length) * 100), passed, total: results.length, askers: Object.fromEntries(Object.entries(askers).map(([role, user]) => [role, user.email])) };
  log.log(`[agent-eval] ${JSON.stringify(summary)}`);
  return { ...summary, results };
}
