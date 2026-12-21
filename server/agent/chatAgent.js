/**
 * The Qodo agent inside Qodo Chat: the person's private "Qodo Assistant"
 * conversation is answered by the same LangGraph agent as the in-app panel —
 * same tools, same permissions (it runs as the person) — plus the daily
 * check-in, whose morning and evening messages land in this conversation.
 *
 * Chat has no confirmation card, so an action (a task, a message to someone)
 * is put to the person in words, and runs only when their next message is a
 * plain yes («موافق», «تمام نفّذ», "yes"). A no, or anything else, declines
 * it; anything else is then answered as a new message.
 *
 * Messages from one person are answered one at a time, in order. Each
 * conversation keeps its own memory, so an old conversation can be picked up again.
 */

import { Command } from '@langchain/langgraph';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { ASSISTANT_ID, plainText } from '../../shared/chat/protocol.js';
import { findOne } from '../store.js';
import { hrWorkspaceOnly, isActiveUser } from '../../shared/permissions.js';
import { chatUser } from '../chat/adapters/qodo.js';
import { WANTS_VIDEO, briefVideoPlan, offerWorkVideo, startWorkVideo, takeWorkVideoOffer } from './biboVideo.js';
import { videoRendererConfig } from './reportVideo/render.js';
import { agentConfig, createChatModel, liteConfig, liteModelGone } from './model.js';
import { bindTools, toolDefinitionsFor, unwrap } from './tools.js';
import { buildAgentGraph } from './graph.js';
import { buildLitePrompt, buildSystemPrompt } from './prompt.js';
import { quickReply } from './quickReplies.js';
import { recordModelCall, recordTurn } from './usage.js';
import { agentCheckpointer } from './checkpointer.js';
import { actionsAsText, describeActions } from './actions.js';
import { checkinPromptSection, getDay, getPrefs, messageText, nowClock, setPrefs, toChatText } from './checkins.js';
import { extractBlocks } from '../../shared/chat/blocks.js';
import { tidyFigures } from './reportFile.js';

const CHAT_SURFACE = `## Where you are
You are answering inside Qodo Chat, in the person's private "Qodo Assistant" conversation (also where your daily check-in messages arrive).
- The chat shows short paragraphs, "•" bullet lists, "1." numbered steps and **bold** — no # headings, no markdown tables, no links in brackets. Bold only the few figures or names that matter.
- Keep replies chat-length: a few lines unless they asked for a report.
- **Visual blocks for figures.** When an answer has figures, put them in ONE fenced block right after your first line, instead of bullets — the chat draws it as cards, bars and coloured notes:
\`\`\`qodo
[{"type":"stats","items":[{"label":"التحصيل","value":"$12,649","change":-37.4},{"label":"أوردرات مدفوعة","value":"42"}]},
 {"type":"progress","title":"تحقيق التارجت","items":[{"label":"وحدة بهاء","value":13.3,"caption":"$9,400 من $70,500"}]},
 {"type":"bars","title":"الليدز حسب المصدر","items":[{"label":"Facebook","value":246},{"label":"LinkedIn","value":77}]},
 {"type":"note","tone":"warning","text":"الصرف زاد أسرع من الإيراد."}]
\`\`\`
  - stats: 2–6 headline figures (value as text with its currency or %, change = % vs the previous period when the tool gives it). progress: percentages of a target (0–100+). bars: 3–12 things compared on one measure (numbers only, largest first). note: one line — tone good / warning / bad / info.
  - Only figures your tools returned, exactly as returned. Valid JSON, one block per answer, and the words around it still carry the answer and «قراءتي» — the block replaces the bullet list of figures, not the reading: never repeat the block's figures as bullets in the text. No block for answers without figures.
- The set daily reports (sales in two pictures, daily marketing, leads distribution, yesterday's productivity, today's attendance, Mobde3 posts) → fixed_report with that template: it computes the figures and sends the pictures; your answer is its "text" as it is. Repeating («ابعتهولي كل يوم ٣») → create_schedule kind "report" with "template". «خلي هدف الليدز اليومي ١٢٠» → set_report_setting.
- A report as a file: «ابعتهولي صورة / PDF / ملف» (or a scheduled report asked for as a file) → get the figures, then make_report_file (png by default, pdf when they say PDF/print). The file goes out with your reply; your words are then just the headline and «قراءتي» in two lines, no visual block.
- Task or reminder: work handed to someone (them or another person) → create_task. «فكّرني / ذكّرني» with a time or a day, a meeting or appointment, a call at a time → create_reminder for the person (a meeting: 15 minutes before; only a day: 09:00). «فكّرني» with no time at all → ask «أفكرك إمتى؟». Say back what you set in one line («⏰ هفكرك الخميس ١٠:٤٥ بـ…»).
- Something that REPEATS («كل يوم ١١ فكّرني…»، «ابعتلي تقرير المبيعات كل يوم ١١ الصبح»، «كل حد ابعتلي ملخص مهام فريقي») → create_schedule: kind "remind" for a plain reminder, kind "report" when they want you to fetch figures or a summary and send it to them at that time (write "text" as the full request you will carry out then). No hour given → ask «الساعة كام؟». Say back in one line what you set and when the first one is («📅 كل يوم ١١:٠٠ هبعتلك تقرير المبيعات — أول مرة بكرة»). «إيه اللي متجدول؟» → list_schedules; «وقّف/الغي التقرير اليومي» → cancel_schedule.
- «اربط تليجرام» / «عايز مساعد على تليجرام» → telegram_link; give them the url it returns as it is, and say: open it on the phone that has Telegram and press Start (it works once, for 15 minutes). After that they can write to Mosaed there and get reminders and scheduled messages there too.
- A message or a task for LATER — at a time that has not come yet, once or repeating («ابعت لهاني بكرة ٩ الصبح قوله…»، «الساعة ٤ ابعت للفريق…»، «كل حد ١٠ اعمل لعمر تاسك…»، «أول الشهر اعملي تاسك…») → create_schedule with kind "message" (message.recipients as they named them, message.body written as it should arrive) or kind "task" (task.title, task.assigneeName, task.dueInDays), and "at" for one time or "repeat" for a repeat. Not chat_send_message / create_task, which act now. If it says a name fits several people, ask which one. Say back in one line («🕘 هبعت لهاني بكرة ٩:٠٠: …»).
- Actions (create_task, create_reminder, create_schedule, chat_send_message, update_task_status): just call the tool — it runs immediately, no confirmation card here, because what they just said already is the go-ahead. Never ask "shall I do it?" first, and never say «موافق»/«إلغاء» — that is the dashboard panel's wording, not chat's. create_task already tells the assignee in Qodo Chat (only when its result says assigneeToldInChat); do not send them a separate message about the same task.`;

const SCHEDULED_RUN = `## This is a scheduled run
The person set this up earlier to run on its own at this time; they are not watching. Carry it out now with your read tools and answer with the result itself, complete, as the report they will read on their phone — figures in the visual block when there are figures. Do not ask questions, do not offer to do anything, and do not create, send or change anything (you only have read tools here). If something they asked for cannot be read, say so in one line and give the rest.`;

/**
 * A scheduled report (./schedules.js): Mosaed runs once as the person, on the
 * full model, read-only, on a thread of its own so their chat history is not touched.
 */
export function createScheduledReportRunner({ chat, app, log = console, graphFactory } = {}) {
  return async function runScheduledReport(user, prompt, schedule) {
    const now = nowClock();
    const graph = graphFactory ? await graphFactory(user, now, { readOnly: true }) : await buildChatGraph({ user, now, readOnly: true, chat, app, log });
    const config = { configurable: { thread_id: `${user.id}:schedule:${schedule.id}:${now.day}:${Date.now()}` }, recursionLimit: 40 };
    await recordTurn(user);
    const result = await graph.invoke({ messages: [new HumanMessage(prompt)], steps: 0 }, config);
    const { text: words, blocks } = extractBlocks(lastAnswer(result.messages));
    const files = [...(graph.outbox ?? [])];
    const reportText = graph.reportReplies?.filter(Boolean).join('\n\n');
    return reportText && files.length ? { text: reportText, blocks: [], files } : { text: tidyFigures(toChatText(words, 7600, { keepBold: true })), blocks, files };
  };
}

/**
 * A scheduled message or task (./schedules.js): the person's own tool —
 * chat_send_message or create_task — run as them, with their rights today,
 * no model. Returns the tool's result.
 */
export function createScheduledActionRunner({ chat, app } = {}) {
  return async function runScheduledAction(user, name, args) {
    const definitions = await toolDefinitionsFor(user, { chat });
    const tool = definitions.find((definition) => definition.name === name);
    if (!tool) return { error: `${name} is not available to this person any more.` };
    try {
      return unwrap(await tool.run(args, { user, app }));
    } catch (error) {
      return { error: error?.message || 'failed' };
    }
  };
}

/** The lite path's tools: a person's own work, a task for someone, a message, the check-in, their HR file. */
export const LITE_TOOLS = new Set([
  'find_people', 'create_task', 'update_task_status', 'search_tasks', 'task_summary', 'chat_send_message',
  'checkin_get', 'checkin_record_plan', 'checkin_record_update', 'checkin_set_preferences', 'hr_employee_profile',
  'create_reminder', 'list_reminders', 'cancel_reminder', 'create_schedule', 'list_schedules', 'cancel_schedule', 'telegram_link',
]);

/**
 * Qodo Chat has no confirmation card — asking a second time for a yes the
 * person already gave in words is just friction. These three write tools
 * only ever act on what the person themself just said (their own words
 * create the task, pick the recipient, or report their own progress), so
 * inside chat they run straight away, the same as a read tool; create_task
 * and chat_send_message still pause for a dashboard-panel «موافق» / «إلغاء»
 * (see server/routes/agent.js), which is a different, deliberate UI there.
 */
export const CHAT_RUNS_IMMEDIATELY = new Set(['create_task', 'chat_send_message', 'update_task_status', 'create_reminder', 'cancel_reminder', 'create_schedule', 'cancel_schedule', 'set_name_spelling', 'set_report_setting', 'course_plan_change']);

/** Words that mean figures, dashboards or analysis: those always go to the full agent. */
// «تقرير» is not here on purpose: "remind me to send the report" is a plain task; a report of figures names them (sales, target…).
const HEAVY = /مبيع|سيلز|تارجت|تحقيق|ليدز|ليد|ايفنت|ايفينت|محاضر|\be\d{4,5}\b|\b[a-z]{3,6}-\d{2}\b|event|حمل|اعلان|تحليل|ارقام|رقم|ايراد|تحصيل|اوردر|كورس|مشروع|مشاريع|فريق|قسم|الشركه|قارن|مقارن|نسبه|kpi|sales|lead|campaign|revenue|compare|team|project|insight|dashboard|داشبورد|بيبو|bibo|سوشيال|بوست|منافس|pdf|png|بي دي اف|صوره/i;
/** A simple personal request: make a task, remind, message someone, "what's on me". */
const LIGHT = /(اعمل|اعملي|اعملها|اعمله|ضيف|ضيفي|سجل|سجلي|انشئ|حط|create|add|make).{0,40}(مهم|تاسك|task)|^\s*(خلي|خليه|خليها|خلّي|خلّيه|خلّيها)\s|فكرني|ذكرني|فكّرني|ذكّرني|remind|ابعت|ابعتلي|ابعتله|ابعتلها|بلغ|بلّغ|قول ل|send|مهمتي|مهامي|تاسكاتي|خلصت|خلّصت|اتأخرت في|خطتي|خطة النهارده|تليجرام|تلجرام|telegram/i;

/**
 * Whether a message can go to the lite model (only when AGENT_LITE_MODEL is
 * set). `checkinWaiting`: today's check-in asked them for their plan or their
 * update, so this is most likely the answer — recording it is lite work too.
 */
const HANDOVER = /^من «[^»]{1,200}» — [^\n]*:\n«[\s\S]*\nاتصرّف في الرسالة دي من غير ما تسألني:/;

export function wantsLite(text, { checkinWaiting = false } = {}) {
  const value = String(text || '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  // A message handed over with «خلّي مساعد يتصرف» / @مساعد (watcher.js handoverRequest): its job is
  // only «task, reminder, or a short summary», whatever the message talks about — the light model's work.
  if (HANDOVER.test(String(text || '')) && value.length <= 2500) return true;
  if (HEAVY.test(value)) return false;
  if (checkinWaiting && value.length <= 1500) return true;
  if (value.length > 400) return false;
  return LIGHT.test(value);
}

const YES_WORDS = new Set(['موافق', 'موافقه', 'نفذ', 'نفذها', 'نفذه', 'اه', 'ايوه', 'ايوا', 'تمام', 'ماشي', 'اوكي', 'اوك', 'يلا', 'اكيد', 'ok', 'okay', 'yes', 'yep', 'yeah', 'sure', 'confirm', 'confirmed', 'go', 'do', 'it', 'please', 'من', 'فضلك', 'لو', 'سمحت']);
const NO_WORDS = new Set(['لا', 'لأ', 'لاء', 'مش', 'موافق', 'الغي', 'الغيها', 'الغاء', 'بلاش', 'no', 'nope', 'cancel', 'dont', 'stop']);

const normalise = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** Arabic typed loosely («أيوه اعمله!») → the shape WANTS_VIDEO reads. */
const normaliseVideo = (text) => normalise(text).join(' ');

/** A plain yes: every word is a yes-word ("تمام نفّذ" yes; "تمام بس غيّر التاريخ" no). */
export function isApproval(text) {
  const words = normalise(text);
  return words.length > 0 && words.length <= 5 && words.every((word) => YES_WORDS.has(word)) && !words.includes('مش');
}

/** A plain no. */
export function isRefusal(text) {
  const words = normalise(text);
  return words.length > 0 && words.length <= 4 && words.every((word) => NO_WORDS.has(word)) && words.some((word) => word !== 'موافق');
}

const pendingInterrupt = (state) => state?.tasks?.flatMap((task) => task.interrupts ?? [])[0] ?? null;

function lastAnswer(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    const type = message?.getType?.() ?? message?.type;
    if (type === 'human') break;
    if (type === 'ai') {
      const text = messageText(message).trim();
      if (text) return text;
    }
  }
  return '';
}

/**
 * The graph that answers one person in Qodo Assistant: the full agent, or —
 * for simple personal requests, when AGENT_LITE_MODEL is set — the lite one:
 * the cheaper model, a tenth of the prompt and only the tools those requests
 * need. Both write to the same thread. Exported so the lite evaluation
 * (./liteEval.js) runs exactly this.
 */
/**
 * Telegram (server/telegram.js) speaks Modern Standard Arabic — the owner's
 * call, 2026-12-14 — while the «مساعد» app keeps its Egyptian Arabic.
 */
export const FUSHA = `## Language on this channel
This conversation is on Telegram. Write in Modern Standard Arabic (العربية الفصحى): clear, simple, professional and warm — not Egyptian dialect («تمام» → «حسنًا»، «إيه» → «ما»، «عايز» → «تريد»، «النهارده» → «اليوم»، «بكرة» → «غدًا»). This overrides any instruction above to write in Egyptian Arabic; every other rule (length, bullets, bold, figures, tools) stays. Names, product names and figures stay exactly as the tools give them.`;

export async function buildChatGraph({ user, now = nowClock(), lite = false, readOnly = false, dialect = null, chat, app, log = console, checkpointer, observe = {} } = {}) {
  const all = await toolDefinitionsFor(user, { chat });
  const cheap = lite ? liteConfig() : null;
  const config = cheap ?? agentConfig();
  // A scheduled run in the background: nobody is there to say yes, so it only reads.
  const usable = readOnly ? all.filter((definition) => !definition.write) : all;
  const definitions = cheap ? usable.filter((definition) => LITE_TOOLS.has(definition.name)) : usable;
  const systemPrompt = [
    ...(cheap
      ? [buildLitePrompt(user), await checkinPromptSection(user, { now })]
      : [await buildSystemPrompt(user, { path: '/chat' }), CHAT_SURFACE, readOnly ? SCHEDULED_RUN : '', readOnly ? '' : await checkinPromptSection(user, { now })]),
    dialect === 'fusha' ? FUSHA : '',
  ].filter(Boolean).join('\n\n');
  // Files a tool made this turn (a report as PNG/PDF) — they go out with the reply.
  const outbox = [];
  const reportReplies = [];
  const graph = buildAgentGraph({
    model: createChatModel(config, { cacheKey: `qodo:${cheap ? 'lite' : 'full'}:${user.role}:${user.department ?? 'general'}${dialect === 'fusha' ? ':fusha' : ''}` }),
    tools: bindTools(definitions, { user, app, outbox, reportReplies }, { onCall: observe.onCall }),
    writeNames: definitions.filter((definition) => definition.write && !CHAT_RUNS_IMMEDIATELY.has(definition.name)).map((definition) => definition.name),
    systemPrompt,
    checkpointer: checkpointer ?? (await agentCheckpointer()),
    onUsage: (message) => {
      observe.onModel?.(message, config.model);
      return recordModelCall(user, config.model, message, { log });
    },
  });
  graph.outbox = outbox;
  graph.reportReplies = reportReplies;
  return graph;
}

/** Files on the wire between the workspace and the «مساعد» app: base64, PNG/PDF only. */
export function filesToWire(files = []) {
  return files.map((file) => ({ name: file.name, mime: file.mime, data: Buffer.from(file.bytes).toString('base64') }));
}

const WIRE_TYPES = new Set(['image/png', 'application/pdf', 'video/mp4']);
export function filesFromWire(files) {
  return (Array.isArray(files) ? files : [])
    .slice(0, 3)
    .filter((file) => WIRE_TYPES.has(file?.mime) && typeof file?.data === 'string')
    .map((file) => ({ name: String(file.name || 'report').slice(0, 120), mime: file.mime, bytes: Buffer.from(file.data, 'base64') }))
    .filter((file) => file.bytes.length > 0);
}

/** Uploads files into a conversation as `identity` (their own Mosaed chat) → the ids to attach. */
export async function uploadAll(chat, identity, conversationId, files = []) {
  const ids = [];
  for (const file of files) {
    const stored = await chat.files.upload(identity, conversationId, { bytes: file.bytes, name: file.name, type: file.mime });
    ids.push(stored.id);
  }
  return ids;
}

/**
 * The handler the chat module calls for every person's message to Qodo
 * Assistant. Returns false to let the chat's own assistant answer (agent not
 * configured, or a person the agent does not serve).
 */
export function createChatAgentHandler({ chat, app, log = console, graphFactory } = {}) {
  const queues = new Map();
  const hits = new Map();

  function allowed(userId) {
    const now = Date.now();
    const recent = (hits.get(userId) ?? []).filter((at) => now - at < 10 * 60_000);
    if (recent.length >= 40) return false;
    recent.push(now);
    hits.set(userId, recent);
    return true;
  }

  async function reply(identity, conversationId, body, meta = {}, files = []) {
    const fileIds = files.length ? await uploadAll(chat, identity, conversationId, files) : [];
    return chat.service.sendMessage(identity, conversationId, { body, ...(fileIds.length ? { fileIds } : {}) }, { asAssistant: true, internal: true, meta: { ...meta, assistantReply: true, agent: true } });
  }

  async function graphFor(user, now, { lite = false, dialect = null } = {}) {
    if (graphFactory) return graphFactory(user, now, { lite, dialect });
    return buildChatGraph({ user, now, lite, dialect, chat, app, log });
  }

  /** Which path each thread's last turn took, so a «موافق» resumes on the same one. */
  const tiers = new Map();

  /**
   * One turn: the reply text, and whether it waits for «موافق». Each Qodo
   * Assistant conversation has its own memory (keyed by its id), so going back
   * to an old conversation picks up where it left off. Without a conversation
   * (an older standalone chat) it is one thread per person per day.
   */
  async function turn(user, text, { conversationId, dialect = null } = {}) {
    const now = nowClock();
    let threadId;
    if (typeof conversationId === 'string' && /^[0-9a-f-]{36}$/i.test(conversationId)) threadId = `${user.id}:chat:c:${conversationId}`;
    else {
      const { threadEpoch } = await getPrefs(user.id);
      threadId = `${user.id}:chat:${now.day}${threadEpoch ? `:${threadEpoch}` : ''}`;
    }
    const config = { configurable: { thread_id: threadId }, recursionLimit: 40 };
    let lite = tiers.get(threadId) ?? false;
    // A bare graph (no tools, no prompt) is enough to read the thread: the
    // instant replies must not wait for the agent's tools and prompt to be built.
    const probe = graphFactory ? null : buildAgentGraph({ model: null, tools: [], writeNames: [], systemPrompt: '', checkpointer: await agentCheckpointer() });
    let graph = probe ?? (await graphFor(user, now, { lite, dialect }));
    const waiting = pendingInterrupt(await graph.getState(config));
    if (!waiting) {
      // «آه» to «تحب أعملك فيديو بشغله؟» after a brief: the video starts, no model.
      const offer = takeWorkVideoOffer(user.id);
      if (offer && (isApproval(text) || (normaliseVideo(text) && WANTS_VIDEO.test(normaliseVideo(text))))) {
        startWorkVideo(user, { employee: offer.name, known: offer, date: offer.date, chat });
        const said = `تمام، بجهزلك فيديو بشغل ${offer.name} — هيوصلك هنا كمان دقايق.`;
        await graph.updateState(config, { messages: [new HumanMessage(text), new AIMessage(said)] }, 'agent').catch(() => {});
        await recordTurn(user, { quick: true });
        return { text: said, pendingAction: false, blocks: [] };
      }
      // "مهامي" / "رصيد اجازاتي" / "بصمتي" / «تفاصيل فلان»: answered from the data, no model, no tokens.
      const quick = await quickReply(user, text, { log });
      if (quick) {
        // After a brief: the video of that day — sent at once when the day is over, offered while it runs.
        const plan = quick.video && videoRendererConfig().enabled ? briefVideoPlan(quick.video) : null;
        if (plan === 'auto' && startWorkVideo(user, { employee: quick.video.name, known: quick.video, date: quick.video.date, chat })) {
          quick.text = `${quick.text}\n\n🎬 وبجهزلك فيديو بشغله في اليوم ده — هيوصلك هنا كمان دقايق.`;
        } else if (plan === 'offer') {
          offerWorkVideo(user.id, quick.video);
          quick.text = `${quick.text}\n\n🎬 تحب أعملك فيديو بشغله لحد دلوقتي؟ قولّي «آه».`;
        }
        // Kept in the thread, so a follow-up («طب الأولى فيها إيه؟») has the context.
        await graph.updateState(config, { messages: [new HumanMessage(text), new AIMessage(quick.text)] }, 'agent').catch((error) => log.warn('[agent] quick reply not kept in the thread —', error?.message));
        await recordTurn(user, { quick: true });
        return { text: toChatText(quick.text, 7800, { keepBold: true }), pendingAction: false, blocks: quick.blocks ?? [] };
      }
      const checkinWaiting = ['awaiting_plan', 'awaiting_update'].includes((await getDay(user.id, now.day).catch(() => null))?.state);
      const wanted = Boolean(liteConfig()) && wantsLite(text, { checkinWaiting });
      if (wanted !== lite || graph === probe) {
        lite = wanted;
        graph = await graphFor(user, now, { lite, dialect });
      }
    } else if (graph === probe) {
      graph = await graphFor(user, now, { lite, dialect });
    }
    if (tiers.size > 5000) tiers.clear();
    tiers.set(threadId, lite);
    await recordTurn(user);
    graph.outbox?.splice(0);
    graph.reportReplies?.splice(0);
    let result;
    if (waiting) {
      if (isApproval(text)) {
        result = await graph.invoke(new Command({ resume: { approved: true } }), config);
      } else {
        result = await graph.invoke(new Command({ resume: { approved: false } }), config);
        // Anything but a plain no is a new request, answered on its own.
        if (!isRefusal(text)) result = await graph.invoke({ messages: [new HumanMessage(text)], steps: 0 }, config);
      }
    } else {
      try {
        result = await graph.invoke({ messages: [new HumanMessage(text)], steps: 0 }, config);
      } catch (error) {
        // The lite model is gone (retired by the provider): this turn, and the next six hours, on the main model.
        if (!lite || !liteModelGone(error)) throw error;
        lite = false;
        tiers.set(threadId, false);
        graph = await graphFor(user, now, { lite: false, dialect });
        result = await graph.invoke({ messages: [new HumanMessage(text)], steps: 0 }, config);
      }
    }
    const interrupt = pendingInterrupt(await graph.getState(config));
    const files = [...(graph.outbox ?? [])];
    // Visual blocks (stat cards, bars…) travel beside the words, not inside them.
    const { text: words, blocks } = extractBlocks(lastAnswer(result.messages));
    const reportText = graph.reportReplies?.filter(Boolean).join('\n\n');
    if (!interrupt && reportText && files.length) return { text: reportText, pendingAction: false, blocks: [], files };
    const said = toChatText(words, 7800, { keepBold: true });
    if (interrupt) {
      const actions = actionsAsText(await describeActions(interrupt.value?.actions ?? [], 'ar'));
      return { text: [said, `هعمل الآتي:\n${actions}`, 'اضغط «موافق» عشان أنفّذ، أو قولّي تعدّل إيه.'].filter(Boolean).join('\n\n'), pendingAction: true, blocks, files };
    }
    return { text: said || (files.length ? '📎' : '…'), pendingAction: false, blocks, files };
  }

  /** One person's messages are answered one at a time, in order. */
  function enqueue(userId, work) {
    const previous = queues.get(userId) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(work);
    queues.set(userId, run);
    run.finally(() => {
      if (queues.get(userId) === run) queues.delete(userId);
    }).catch(() => {});
    return run;
  }

  async function answer({ user, identity, conversationId, text }) {
    const typing = setInterval(() => chat.realtime.publish([user.id], 'typing', { conversationId, userId: ASSISTANT_ID }), 3000);
    chat.realtime.publish([user.id], 'typing', { conversationId, userId: ASSISTANT_ID });
    try {
      const out = await turn(user, text, { conversationId });
      await reply(identity, conversationId, out.text, { ...(out.pendingAction ? { pendingAction: true } : {}), ...(out.blocks?.length ? { blocks: out.blocks } : {}) }, out.files ?? []);
    } finally {
      clearInterval(typing);
    }
  }

  /**
   * For the standalone chat (server/routes/agentBridge.js): the same turn,
   * queued and rate-limited the same way, returned instead of posted.
   */
  async function bridgeTurn(user, text, options = {}) {
    return enqueue(user.id, async () => {
      if (!text) return { text: 'لسه مش بقدر أقرا الملفات والصور هنا — اكتبلي اللي محتاجه في رسالة.', pendingAction: false };
      if (!allowed(user.id)) return { text: '', template: 'rate_limited', pendingAction: false };
      const out = await turn(user, text, options);
      return { ...out, files: filesToWire(out.files) };
    });
  }

  const onAssistantMessage = async function onAssistantMessage({ user: chatIdentity, conversation, message }) {
    if (message.senderId === ASSISTANT_ID) return true;
    if (!agentConfig().enabled && !graphFactory) return false;
    const user = await findOne('users', (candidate) => candidate.id === chatIdentity.id);
    if (!user || !isActiveUser(user) || hrWorkspaceOnly(user)) return false;
    const identity = chatUser(user);
    const directory = await chat.service.people(identity.orgId);
    const text = plainText(message.body, (id) => directory.get(id)?.name ?? id).trim().slice(0, 8000);

    enqueue(user.id, async () => {
      if (!text) {
        await reply(identity, conversation.id, 'لسه مش بقدر أقرا الملفات والصور هنا — اكتبلي اللي محتاجه في رسالة.');
        return;
      }
      if (!allowed(user.id)) {
        await reply(identity, conversation.id, '', { template: 'rate_limited' });
        return;
      }
      try {
        await answer({ user, identity, conversationId: conversation.id, text });
      } catch (error) {
        log.warn('[agent] chat answer failed —', error?.message);
        await reply(identity, conversation.id, '', { template: 'ai_error' }).catch(() => {});
      }
    }).catch(() => {});
    return true;
  };
  onAssistantMessage.turn = bridgeTurn;
  /** "New conversation": the next message starts a fresh thread (today's check-in stays). */
  async function reset(identity) {
    const user = identity?.id ? await findOne('users', (candidate) => candidate.id === identity.id) : null;
    if (user) await setPrefs(user.id, { threadEpoch: Date.now() });
  }
  onAssistantMessage.reset = reset;
  onAssistantMessage.resetUser = (user) => setPrefs(user.id, { threadEpoch: Date.now() });
  return onAssistantMessage;
}
