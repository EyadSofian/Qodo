/**
 * Mosaed in the background of every chat.
 *
 * Three things, all after a message has gone out (never in its way):
 *
 * 1. **Asked about a message.** Someone mentions @مساعد in a group or chat
 *    («@مساعد اعمل دي مهمة لعمر»), or picks «اسأل مساعد» on any message. The
 *    message (with the few before it) goes to *their own* Mosaed conversation
 *    as a request, and the agent answers there — with its usual «موافق»
 *    before anything is created. In the group, Mosaed only says it took it.
 *    Nothing private is ever answered in front of the group.
 *
 * 2. **Work said in a group.** «يا عمر محتاجين التقرير قبل الخميس», «فلان
 *    عليه تاسك الحملة ولسه ما خلصش». A cheap word check first; only a
 *    message that passes it is read by the host's small model, which says
 *    whether it is work, for whom and by when. If it is, the people it is
 *    for and the management (workspace admins, the room's owner and
 *    moderators) each get a proposal card in their Mosaed chat — «اعملها
 *    مهمة» opens the task form filled in. Voice notes are read once their
 *    words arrive. Direct chats are never read this way.
 *
 * 3. **Writing to someone who is away.** In a direct chat, when the other
 *    person is on approved leave today, Mosaed adds one line for both:
 *    «🌴 إياد في إجازة النهارده — لحد الخميس». Once a day per chat.
 *
 * The host supplies what the chat cannot know itself (`setWatch`):
 *   detectTask(sender, input) → { task, title, assigneeIds, dueDate, priority, why } | null
 *   awayOf(asker, peer)       → { until, half } | null   (null also when the asker turned the notice off)
 *   allowed(sender, people, switchId) → Set of user ids that want this kind of message
 * Without a host every part stays quiet.
 */

import { ASSISTANT_ID, plainText } from '../../shared/chat/protocol.js';

const S = 'qodo_chat';

// Words that work is being handed out, chased or reported. Only messages with
// one of them are ever shown to a model.
const WORK_WORDS =
  /(محتاج|محتاجين|محتاجه|لازم|مطلوب|ياريت|يا ريت|عايزين|عاوزين|عايزك|عاوزك|ابعت|ابعتلي|ابعتلنا|خلّص|خلص|خلصت|يخلص|تخلص|سلّم|سلم|تسليم|تسلم|ديدلاين|deadline|تاسك|task|مهمة|مهمه|مهام|تاسكات|قبل|بكرة|بكره|النهارده|انهارده|الساعة|الساعه|متأخر|متاخر|اتأخر|اتاخر|فاضل|مستني|مستنيين|عليك|عليه|عليها|عليهم|مسؤول|مسئول|تابع|متابعة|follow ?up|فولو|ريفيو|review|راجع|مراجعة|جهز|جهّز|حضّر|حضر|ارفع|نزّل|نزل|كلم|كلّم|اتصل|رد على)/i;
const MENTIONS_ASSISTANT = (body) => String(body || '').includes(`<@${ASSISTANT_ID}>`) || /^\s*(?:يا\s+)?(?:مساعد|mosaed)[\s,،:!]/i.test(String(body || ''));

export const looksLikeWork = (text) => {
  const value = String(text || '').trim();
  return value.length >= 12 && value.split(/\s+/).length >= 3 && WORK_WORDS.test(value);
};

const clip = (text, max) => {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

/** Cairo's date, `YYYY-MM-DD` (the day an away notice belongs to). */
const cairoDay = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(date);

export function createWatcher({ db, service, log = console, now = () => new Date() }) {
  let host = null;
  const handled = new Set();
  const roomBudget = new Map(); // conversationId → timestamps of model calls (at most 30 an hour)

  function budget(conversationId) {
    const hourAgo = Date.now() - 60 * 60_000;
    const list = (roomBudget.get(conversationId) ?? []).filter((at) => at > hourAgo);
    if (list.length >= 30) return false;
    list.push(Date.now());
    roomBudget.set(conversationId, list);
    return true;
  }

  function once(key) {
    if (handled.has(key)) return false;
    handled.add(key);
    if (handled.size > 5000) handled.delete(handled.values().next().value);
    return true;
  }

  async function nameMap(orgId) {
    const directory = await service.people(orgId);
    return { directory, nameOf: (id) => (id === ASSISTANT_ID ? 'مساعد' : directory.get(id)?.name ?? 'حد') };
  }

  /** The words of a message: its text, or a voice note's transcript. */
  const wordsOf = (message, nameOf) => plainText(message.body, nameOf).trim() || String(message.meta?.voice?.transcript || '').trim();

  async function recentBefore(conversationId, seq, nameOf, limit = 4) {
    const rows = await db.rows(
      `SELECT sender_id, body, meta FROM ${S}.messages
        WHERE conversation_id = $1 AND seq < $2 AND kind <> 'system' AND deleted_at IS NULL
        ORDER BY seq DESC LIMIT $3`,
      [conversationId, seq, limit]
    );
    return rows
      .reverse()
      .map((row) => ({ from: nameOf(row.sender_id), text: clip(plainText(row.body, nameOf) || row.meta?.voice?.transcript || '', 240) }))
      .filter((row) => row.text);
  }

  const roomName = (conversation, user, nameOf, members) =>
    conversation.title || (conversation.kind === 'direct' ? `شات ${members.filter((id) => id !== user.id).map(nameOf).join('، ') || ''}` : 'جروب');

  /* ── 1. asked about a message ─────────────────────────────────────── */

  /**
   * Sends the message, with a little context, to the asker's own Mosaed
   * conversation as their request; the agent answers there.
   */
  async function ask(user, conversationId, messageId, { mentioned = false } = {}) {
    const { conversation } = await service.readable(user, conversationId);
    if (conversation.kind === 'assistant') return null;
    const message = await db.row(`SELECT * FROM ${S}.messages WHERE id = $1 AND conversation_id = $2 AND deleted_at IS NULL`, [messageId, conversation.id]);
    if (!message || message.kind === 'system') return null;
    const { nameOf } = await nameMap(user.orgId);
    const members = await service.activeMemberIds(conversation.id);
    const words = wordsOf({ body: message.body, meta: message.meta }, nameOf).replace(new RegExp(`@مساعد\\s*`, 'g'), '').trim();
    if (!words) return null;
    const context = await recentBefore(conversation.id, message.seq, nameOf, 4);
    const where = roomName(conversation, user, nameOf, members);
    const lines = [
      `من «${where}» — ${message.sender_id === user.id ? 'أنا كتبت' : `${nameOf(message.sender_id)} كتب`}:`,
      `«${clip(words, 1500)}»`,
      ...(context.length ? ['', 'اللي قبلها:', ...context.map((row) => `• ${row.from}: ${row.text}`)] : []),
      '',
      mentioned
        ? 'نفّذ اللي اتطلب منك في الرسالة دي. لو فيها مهمة اقترح أعملها لمين وإمتى.'
        : 'افهمها ولخّصلي المطلوب. لو فيها مهمة اقترح أعملها لمين وإمتى.',
    ];
    const assistantConversationId = await service.ensureAssistantConversation(user);
    const request = await service.sendMessage(
      user,
      assistantConversationId,
      { body: lines.join('\n').slice(0, 7900) },
      { internal: true, meta: { about: { conversationId: conversation.id, messageId: message.id, title: where } } }
    );
    return { conversationId: assistantConversationId, messageId: request.id };
  }

  /* ── 2. work said in a group ──────────────────────────────────────── */

  async function detect(user, conversation, message) {
    if (!host?.detectTask) return;
    if (conversation.kind !== 'group' && conversation.kind !== 'channel') return;
    if (!once(`detect:${message.id}`)) return;
    const { directory, nameOf } = await nameMap(user.orgId);
    const words = wordsOf(message, nameOf);
    if (!looksLikeWork(words)) return;
    if (!budget(conversation.id)) return;
    const memberIds = await service.activeMemberIds(conversation.id);
    const members = memberIds.filter((id) => directory.has(id)).map((id) => ({ id, name: directory.get(id).name, title: directory.get(id).title || '' }));
    const recent = await recentBefore(conversation.id, message.seq, nameOf, 3);
    const found = await host.detectTask(user, {
      room: conversation.title || 'جروب',
      sender: { id: user.id, name: nameOf(user.id) },
      text: clip(words, 1500),
      recent,
      members,
      today: cairoDay(now()),
    });
    if (!found?.task || !found.title) return;
    const assigneeIds = (found.assigneeIds ?? []).filter((id) => memberIds.includes(id)).slice(0, 10);
    // The people it is for, and the management: workspace admins and the room's owner and moderators.
    const moderators = await db.rows(
      `SELECT user_id FROM ${S}.members WHERE conversation_id = $1 AND left_at IS NULL AND role IN ('owner', 'admin')`,
      [conversation.id]
    );
    const admins = [...directory.values()].filter((person) => person.isAdmin).map((person) => person.id);
    const candidates = [...new Set([...assigneeIds, ...moderators.map((row) => row.user_id), ...admins])].filter((id) => id !== user.id && directory.has(id));
    if (!candidates.length) return;
    const allowed = host.allowed ? await host.allowed(user, candidates.map((id) => directory.get(id)), 'groupAlerts') : new Set(candidates);
    const forWhom = assigneeIds.length ? assigneeIds.map(nameOf).join(' و') : null;
    for (const id of candidates.filter((candidate) => allowed.has(candidate))) {
      const person = directory.get(id);
      const mine = assigneeIds.includes(id);
      const note = [
        `في «${conversation.title || 'جروب'}» ${nameOf(user.id)} ${message.meta?.voice ? 'قال في رسالة صوتية' : 'كتب'}: «${clip(words, 280)}»`,
        mine ? 'شكلها مهمة عليك.' : forWhom ? `شكلها مهمة على ${forWhom}.` : 'شكلها مهمة محتاجة حد ياخدها.',
        found.why ? clip(found.why, 160) : '',
      ].filter(Boolean).join('\n');
      try {
        const target = await service.ensureAssistantConversation(person);
        await service.sendMessage(person, target, { body: '' }, {
          asAssistant: true,
          internal: true,
          meta: {
            template: 'proposal',
            proposal: {
              action: 'task',
              assigneeIds: assigneeIds.length ? assigneeIds : [],
              title: clip(found.title, 200),
              details: clip(words, 1800),
              dueDate: /^\d{4}-\d{2}-\d{2}$/.test(found.dueDate ?? '') ? found.dueDate : null,
              priority: ['low', 'normal', 'high', 'urgent'].includes(found.priority) ? found.priority : 'normal',
              note,
            },
            groupAlert: { conversationId: conversation.id, messageId: message.id },
          },
        });
      } catch (error) {
        log.warn('[chat] group alert failed —', error?.message);
      }
    }
  }

  /* ── 3. writing to someone who is away ────────────────────────────── */

  async function away(user, conversation) {
    if (!host?.awayOf || conversation.kind !== 'direct') return;
    const members = await service.activeMemberIds(conversation.id);
    const peerId = members.find((id) => id !== user.id);
    if (!peerId) return;
    const day = cairoDay(now());
    if (!once(`away:${conversation.id}:${user.id}:${day}`)) return;
    const { directory } = await nameMap(user.orgId);
    const peer = directory.get(peerId);
    if (!peer) return;
    const leave = await host.awayOf(user, peer);
    if (!leave) return;
    await service.postNotice(user, conversation.id, { event: 'away', targetIds: [peerId], away: { until: leave.until ?? null, half: Boolean(leave.half) } }, `away:${peerId}:${day}`);
  }

  /* ── the hooks ────────────────────────────────────────────────────── */

  /** After every message (module.js afterMessage). */
  async function afterMessage({ user, conversation, message, asAssistant }) {
    if (!host || asAssistant || message.senderId === ASSISTANT_ID || message.kind === 'system') return;
    if (conversation.kind === 'assistant') return;
    const work = [];
    if (conversation.kind === 'direct') work.push(away(user, conversation));
    if (MENTIONS_ASSISTANT(message.body)) {
      work.push(
        (async () => {
          const asked = await ask(user, conversation.id, message.id, { mentioned: true });
          if (asked && conversation.kind !== 'direct') {
            await service.sendMessage(user, conversation.id, { body: `تمام يا ${String(user.name || '').split(' ')[0]} 👍 بعتلك التفاصيل على الخاص.` }, { asAssistant: true, internal: true, meta: { assistantAck: true } });
          }
        })()
      );
    } else if (!message.meta?.voice) work.push(detect(user, conversation, message));
    for (const result of await Promise.allSettled(work)) if (result.status === 'rejected') log.warn('[chat] watcher —', result.reason?.message);
  }

  /** A voice note's words arrived (module.js roomVoice). */
  async function afterTranscript({ user, message }) {
    if (!host) return;
    const conversation = await db.row(`SELECT * FROM ${S}.conversations WHERE id = $1`, [message.conversationId]);
    if (!conversation) return;
    if (/^\s*(?:يا\s+)?(?:مساعد|mosaed)[\s,،:!]/i.test(String(message.meta?.voice?.transcript || ''))) {
      await ask(user, conversation.id, message.id, { mentioned: true }).catch((error) => log.warn('[chat] watcher ask —', error?.message));
      return;
    }
    await detect(user, conversation, message).catch((error) => log.warn('[chat] watcher detect —', error?.message));
  }

  return {
    ask,
    afterMessage,
    afterTranscript,
    setHost(next) {
      host = next && typeof next === 'object' ? next : null;
    },
    get enabled() {
      return Boolean(host);
    },
    __test: { detect, away, MENTIONS_ASSISTANT },
  };
}

