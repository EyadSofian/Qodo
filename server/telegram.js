/**
 * «مساعد» on Telegram (@mosa3d_engosoft_bot).
 *
 * The bot is one more door to the same Mosaed: a message there runs the very
 * same agent turn as the «مساعد» app (server/agent/chatAgent.js bridgeTurn) —
 * as that person, with their permissions, their reminders and schedules —
 * and the answer comes back to Telegram. What Mosaed sends on its own
 * (reminders, scheduled messages and reports, the daily check-in) reaches a
 * linked Telegram too (sendAsAssistant in ./agent/checkins.js).
 *
 * Linking: a Telegram account is nobody until its owner links it. In Mosaed
 * they say «اربط تليجرام»; the telegram_link tool gives a one-time link
 * t.me/<bot>?start=<code> (15 minutes, one use). Opening it sends «/start
 * <code>», which ties that Telegram chat to their Qodo account. /stop unlinks.
 * Only private chats are answered; groups are ignored. Telegram speaks
 * Modern Standard Arabic (فصحى), the owner's call; the app keeps Egyptian.
 *
 *   TELEGRAM_BOT_TOKEN       the token BotFather gave
 *   TELEGRAM_WEBHOOK_SECRET  checked on every update (Telegram's secret_token)
 *   PUBLIC_URL / APP_URL     where Telegram posts (…/api/telegram/webhook)
 *
 * The webhook is (re)registered at boot. Updates are acknowledged at once and
 * handled after, so a slow answer never makes Telegram send it again.
 */

import crypto from 'node:crypto';
import express, { Router } from 'express';
import { create, find, findOne, getStore } from './store.js';
import { canUseVoiceAI, hrWorkspaceOnly, isActiveUser } from '../shared/permissions.js';
import { blocksAsText } from '../shared/chat/blocks.js';
import { cleanReport, renderFile, rendererConfig, reportHtml } from './agent/reportFile.js';

export const LINKS = 'telegramLinks';
export const CODES = 'telegramLinkCodes';
/** Told once to everyone linked, before anything they write here is recorded. */
export const REVIEW_NOTICE = 'تنبيه: محادثاتك مع «مساعد» مسجَّلة، ويمكن لإدارة الشركة الاطلاع عليها.';
const CODE_MS = 15 * 60_000;
const API = 'https://api.telegram.org';
const MAX_TEXT = 4000;
/** Telegram's limit for a photo's caption (counted without the markup). */
export const MAX_CAPTION = 1024;

export function telegramConfig(env = process.env) {
  const token = String(env.TELEGRAM_BOT_TOKEN || '').trim();
  const secret = String(env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const base = String(env.PUBLIC_URL || env.APP_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).trim().replace(/\/+$/, '');
  return { enabled: Boolean(/^\d+:[\w-]{20,}$/.test(token) && secret.length >= 16), token, secret, base };
}

/** Telegram's HTML: the chat's **bold** as <b>, everything else escaped. */
export function toTelegramHtml(text) {
  const escaped = String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return escaped.replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>');
}

/** The answer as Telegram text: the words, then the cards as lines (Telegram draws no cards). */
export function answerText(out) {
  const blocks = Array.isArray(out?.blocks) && out.blocks.length ? blocksAsText(out.blocks) : '';
  const words = String(out?.text || '').trim();
  return [words === '…' ? '' : words, blocks].filter(Boolean).join('\n\n').trim();
}

/** Split long text on paragraph, then line, boundaries. */
export function chunks(text, size = MAX_TEXT) {
  const out = [];
  let rest = String(text || '');
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n\n', size);
    if (cut < size / 2) cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Telegram cannot draw the chat's cards and charts, so they are printed as
 * one image — the same brand layout as Mosaed's PNG reports (Gotenberg) —
 * and sent with the words. The «work» block (what someone worked on) goes
 * as bars of minutes, with its summary as a note.
 */
export function cardReport(out) {
  const blocks = [];
  for (const block of Array.isArray(out?.blocks) ? out.blocks : []) {
    if (block?.type === 'work') {
      if (block.summary) blocks.push({ type: 'note', tone: 'info', text: block.summary });
      blocks.push({ type: 'bars', title: block.title || 'اشتغل على إيه', unit: 'د', items: (block.items ?? []).map((item) => ({ label: item.title, value: item.minutes })) });
    } else if (['stats', 'progress', 'bars', 'line', 'table', 'note'].includes(block?.type)) {
      blocks.push(block);
    }
  }
  if (!blocks.length) return null;
  const firstLine = String(out?.text || '').split('\n').map((line) => line.replace(/\*\*/g, '').replace(/^[•\-\s]+/, '').trim()).find(Boolean) || 'مساعد';
  try {
    return cleanReport({ title: firstLine.slice(0, 110), blocks });
  } catch {
    return null;
  }
}

async function defaultRenderCard(report) {
  if (!rendererConfig().enabled) return null;
  return renderFile(reportHtml(report, { format: 'png' }), 'png');
}

/** A dropped connection (fetch failed / reset), not an answer from Telegram: worth one more try. */
const networkError = (error) => error instanceof TypeError || ['ECONNRESET', 'UND_ERR_SOCKET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', 'EAI_AGAIN'].includes(error?.cause?.code);

const APPROVE = 'mosaed:approve';
const REFUSE = 'mosaed:refuse';

export function createTelegram({ turn, transcribe = null, record = null, config = telegramConfig(), fetchImpl = globalThis.fetch, renderCard = defaultRenderCard, log = console, retryDelayMs = 400 } = {}) {
  let me = null;

  /**
   * One Bot API call. A dropped connection is tried again (up to twice):
   * after a quiet spell the pooled connection to Telegram is often already
   * closed on their side, and the first send on it fails with «fetch failed»
   * (production, 2026-12-14 — the welcome after linking was lost that way).
   */
  async function call(method, body, { form = false } = {}) {
    let response;
    for (let attempt = 0; ; attempt += 1) {
      try {
        response = await fetchImpl(`${API}/bot${config.token}/${method}`, {
          method: 'POST',
          ...(form ? { body } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
          signal: AbortSignal.timeout(form ? 60_000 : 20_000),
        });
        break;
      } catch (error) {
        if (attempt >= 2 || !networkError(error)) throw error;
        log.warn?.(`[telegram] ${method}: connection dropped (${error?.cause?.code || error?.message}) — trying again`);
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
      }
    }
    const out = await response.json().catch(() => ({}));
    if (!out.ok) throw Object.assign(new Error(out.description || `telegram_http_${response.status}`), { code: out.error_code ?? response.status });
    return out.result;
  }

  async function botUsername() {
    if (me) return me.username;
    me = await call('getMe');
    return me.username;
  }

  /** Text to one chat, split when long; HTML first, plain if Telegram refuses the markup. */
  async function sendText(chatId, text, extra = {}) {
    const parts = chunks(text);
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1;
      try {
        await call('sendMessage', { chat_id: chatId, text: toTelegramHtml(part), parse_mode: 'HTML', disable_web_page_preview: true, ...(last ? extra : {}) });
      } catch (error) {
        if (error.code !== 400) throw error;
        await call('sendMessage', { chat_id: chatId, text: part.replace(/\*\*/g, ''), disable_web_page_preview: true, ...(last ? extra : {}) });
      }
    }
  }

  /**
   * A report file (PNG as a photo, anything else as a document). `caption`:
   * the words written with it, above the image — the answer and its cards in
   * one message, as in the app. HTML first, plain if Telegram refuses the markup.
   */
  async function sendFile(chatId, file, { caption = '', extra = {} } = {}) {
    const bytes = file.bytes ?? Buffer.from(String(file.data || ''), 'base64');
    if (!bytes?.length) return;
    const photo = file.mime === 'image/png';
    const field = photo ? 'photo' : 'document';
    const method = photo ? 'sendPhoto' : 'sendDocument';
    const build = (html) => {
      const form = new FormData();
      form.set('chat_id', String(chatId));
      form.set(field, new Blob([bytes], { type: file.mime || 'application/octet-stream' }), file.name || (photo ? 'report.png' : 'report.pdf'));
      if (caption) {
        form.set('caption', html ? toTelegramHtml(caption) : caption.replace(/\*\*/g, ''));
        if (html) form.set('parse_mode', 'HTML');
        if (photo) form.set('show_caption_above_media', 'true');
      }
      if (extra.reply_markup) form.set('reply_markup', JSON.stringify(extra.reply_markup));
      return form;
    };
    try {
      await call(method, build(true), { form: true });
    } catch (error) {
      if (!caption || error.code !== 400) throw error;
      await call(method, build(false), { form: true });
    }
  }

  /** Mosaed's answer, in one or more messages, files after the words. */
  async function sendAnswer(chatId, out) {
    // The cards as one image when the printer is there; otherwise as lines of text.
    const report = cardReport(out);
    let card = null;
    if (report && renderCard) {
      card = await renderCard(report).catch((error) => {
        log.warn('[telegram] card not drawn —', error?.message);
        return null;
      });
    }
    const text = card ? String(out?.text || '').trim().replace(/^…$/, '') : answerText(out);
    const keyboard = out?.pendingAction
      ? { reply_markup: { inline_keyboard: [[{ text: 'موافق ✅', callback_data: APPROVE }, { text: 'إلغاء', callback_data: REFUSE }]] } }
      : {};
    const image = { bytes: card, mime: 'image/png', name: 'mosaed.png' };
    // One message, as in the app: the words above the cards — when they fit a caption.
    const oneBubble = card && text && text.replace(/\*\*/g, '').length <= MAX_CAPTION;
    if (oneBubble) {
      try {
        await sendFile(chatId, image, { caption: text, extra: keyboard });
      } catch (error) {
        log.warn('[telegram] card not sent —', error?.message);
        await sendText(chatId, answerText(out), keyboard);
      }
    } else {
      if (text) await sendText(chatId, text, card ? {} : keyboard);
      // Words too long for a caption: they go first, the cards (and the buttons) right under.
      if (card) await sendFile(chatId, image, { extra: keyboard }).catch((error) => log.warn('[telegram] card not sent —', error?.message));
    }
    for (const file of (out?.files ?? []).slice(0, 3)) await sendFile(chatId, file).catch((error) => log.warn('[telegram] file not sent —', error?.message));
    if (!text && !card && !(out?.files ?? []).length) {
      const template = out?.template === 'rate_limited' ? 'أرسلتَ رسائل كثيرة متتالية — انتظر قليلًا ثم أعد المحاولة.' : 'حدثت مشكلة ولم أتمكن من الرد — حاول مرة أخرى بعد قليل.';
      await sendText(chatId, template);
    }
  }

  /** Kept for the administrators' «محادثات مساعد» (server/chat/oversight.js). Never breaks an answer. */
  async function keep(user, message) {
    try {
      await record?.(user, message);
    } catch (error) {
      log.warn('[telegram] message not recorded —', error?.message);
    }
  }
  const keepAnswer = (user, out, meta = {}) =>
    keep(user, {
      fromPerson: false,
      text: String(out?.text || '').trim().replace(/^…$/, ''),
      meta: {
        ...meta,
        ...(out?.blocks?.length ? { blocks: out.blocks } : {}),
        ...(out?.files?.length ? { files: out.files.slice(0, 3).map((file) => file.name || 'report') } : {}),
        ...(out?.template ? { template: out.template } : {}),
      },
    });

  /** People linked before the conversations were recorded are told once, first. */
  async function ensureNotice(chatId) {
    const existing = await findOne(LINKS, (item) => item.id === String(chatId));
    if (!existing || existing.noticeAt) return;
    await sendText(chatId, REVIEW_NOTICE);
    const store = await getStore();
    await store.update(LINKS, existing.id, { noticeAt: new Date().toISOString() });
  }

  async function linkedUser(chatId) {
    const link = await findOne(LINKS, (item) => item.id === String(chatId));
    if (!link) return null;
    const user = await findOne('users', (candidate) => candidate.id === link.userId);
    if (!user || !isActiveUser(user) || hrWorkspaceOnly(user)) return null;
    return user;
  }

  /** «اربط تليجرام»: a one-time link that ties the Telegram chat that opens it to `user`. */
  async function linkFor(user) {
    if (!config.enabled) return { error: 'Telegram is not connected on this server.' };
    const code = crypto.randomBytes(18).toString('base64url');
    await create(CODES, { id: code, userId: user.id, createdAt: new Date().toISOString(), usedAt: null });
    const username = await botUsername();
    return { url: `https://t.me/${username}?start=${code}`, bot: `@${username}`, expiresInMinutes: CODE_MS / 60_000 };
  }

  async function link(chatId, from, code) {
    const doc = code ? await findOne(CODES, (item) => item.id === code) : null;
    if (!doc || doc.usedAt || Date.now() - Date.parse(doc.createdAt) > CODE_MS) {
      await sendText(chatId, 'انتهت صلاحية هذا الرابط أو سبق استخدامه. افتح «مساعد» واكتب «اربط تليجرام» لتحصل على رابط جديد.');
      return;
    }
    const user = await findOne('users', (candidate) => candidate.id === doc.userId);
    if (!user || !isActiveUser(user) || hrWorkspaceOnly(user)) {
      await sendText(chatId, 'هذا الحساب غير متاح للربط.');
      return;
    }
    const store = await getStore();
    await store.update(CODES, code, { usedAt: new Date().toISOString() });
    // One Telegram chat per person: linking again moves it.
    for (const old of await find(LINKS, (item) => item.userId === user.id && item.id !== String(chatId))) await store.remove(LINKS, old.id);
    const existing = await findOne(LINKS, (item) => item.id === String(chatId));
    const record = { userId: user.id, chatId: String(chatId), username: from?.username ?? null, linkedAt: new Date().toISOString(), noticeAt: null };
    if (existing) await store.update(LINKS, existing.id, record);
    else await create(LINKS, { id: String(chatId), ...record });
    log.info?.(`[telegram] linked ${user.id}`);
    // Linked whatever happens next: a lost welcome must not read as a failed link.
    await sendText(chatId, `مرحبًا **${user.name}** 👋\nتم ربط تليجرام بحسابك في Qodo. اكتب لي هنا ما تحتاجه كما تكتبه في «مساعد»: مهامك، إجازاتك، تذكيرًا بموعد، أو تقريرًا.\nسأرسل إليك هنا أيضًا التذكيرات والرسائل المجدولة. لإلغاء الربط: /stop\n\n${REVIEW_NOTICE}`)
      .then(() => store.update(LINKS, String(chatId), { noticeAt: new Date().toISOString() }))
      .catch((error) => log.warn('[telegram] welcome not sent —', error?.message));
  }

  async function unlink(chatId) {
    const existing = await findOne(LINKS, (item) => item.id === String(chatId));
    if (existing) {
      const store = await getStore();
      await store.remove(LINKS, existing.id);
    }
    await sendText(chatId, existing ? 'تم إلغاء الربط، ولن أرسل إليك شيئًا هنا بعد الآن.' : 'هذا الحساب على تليجرام غير مرتبط بأي حساب في Qodo.');
  }

  async function ask(chatId, user, text, { voice = false } = {}) {
    await ensureNotice(chatId);
    await keep(user, { fromPerson: true, text, meta: voice ? { voice: true } : {} });
    await call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
    const typing = setInterval(() => call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {}), 4500);
    try {
      // Its own memory, one thread a day, apart from the app's conversations — and in فصحى (the owner's call).
      const out = await turn(user, text, { conversationId: threadIdFor(chatId), dialect: 'fusha' });
      await sendAnswer(chatId, out);
      await keepAnswer(user, out);
    } catch (error) {
      await keepAnswer(user, { template: 'ai_error' });
      throw error;
    } finally {
      clearInterval(typing);
    }
  }

  async function voiceText(user, voice) {
    if (!transcribe || !canUseVoiceAI(user)) return { refused: true };
    const file = await call('getFile', { file_id: voice.file_id });
    const response = await fetchImpl(`${API}/file/bot${config.token}/${file.file_path}`, { signal: AbortSignal.timeout(30_000) });
    const audio = Buffer.from(await response.arrayBuffer());
    const out = await transcribe(audio, voice.mime_type || 'audio/ogg');
    return { text: String(out?.text || '').trim() };
  }

  /** One update from Telegram. Never throws. */
  async function handle(update) {
    try {
      if (update.callback_query) {
        const query = update.callback_query;
        const chatId = query.message?.chat?.id;
        await call('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
        if (!chatId || query.message?.chat?.type !== 'private') return;
        // The buttons stay on the old message: clear them so they are not pressed twice.
        await call('editMessageReplyMarkup', { chat_id: chatId, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
        const user = await linkedUser(chatId);
        if (!user) return;
        await ask(chatId, user, query.data === APPROVE ? 'موافق' : 'لا');
        return;
      }
      const message = update.message;
      if (!message?.chat || message.chat.type !== 'private') return;
      const chatId = message.chat.id;
      const text = String(message.text || '').trim();
      const start = /^\/start(?:@\w+)?(?:\s+([\w-]{8,64}))?$/.exec(text);
      if (start) {
        if (start[1]) return await link(chatId, message.from, start[1]);
        const user = await linkedUser(chatId);
        await sendText(chatId, user ? `مرحبًا **${user.name}** — اكتب لي ما تحتاجه.` : 'مرحبًا 👋 أنا «مساعد»، المساعد الذكي لشركة Engosoft.\nلربط حسابك: افتح تطبيق «مساعد» (أو Qodo) واكتب «اربط تليجرام»، وسأعطيك رابطًا تفتحه هنا مرة واحدة.');
        return;
      }
      if (/^\/(stop|unlink)(?:@\w+)?$/.test(text)) return await unlink(chatId);
      const user = await linkedUser(chatId);
      if (!user) {
        await sendText(chatId, 'هذا الحساب على تليجرام غير مرتبط بعد. افتح «مساعد» واكتب «اربط تليجرام»، ثم افتح الرابط الذي سأعطيك إياه.');
        return;
      }
      if (message.voice) {
        const heard = await voiceText(user, message.voice).catch((error) => {
          log.warn('[telegram] voice failed —', error?.message);
          return { text: '' };
        });
        if (heard.refused) return await sendText(chatId, 'المحادثة الصوتية مع «مساعد» متاحة للإدارة فقط — يُرجى كتابة رسالتك.');
        if (!heard.text) return await sendText(chatId, 'لم أسمع شيئًا واضحًا — أعد الإرسال أو اكتب رسالتك.');
        return await ask(chatId, user, heard.text, { voice: true });
      }
      if (!text) return await sendText(chatId, 'أستطيع قراءة الرسائل النصية فقط هنا — اكتب لي ما تحتاجه.');
      await ask(chatId, user, text.slice(0, 8000));
    } catch (error) {
      log.warn('[telegram] update failed —', error?.message, error?.cause?.code ?? '');
      const chatId = update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id;
      if (chatId) await sendText(chatId, 'حدثت مشكلة ولم أتمكن من الرد — حاول مرة أخرى بعد قليل.').catch(() => {});
    }
  }

  const router = Router();
  router.post('/webhook', express.json({ limit: '1mb' }), (req, res) => {
    const given = String(req.get('x-telegram-bot-api-secret-token') || '');
    const digest = (value) => crypto.createHash('sha256').update(value).digest();
    if (!config.enabled || !crypto.timingSafeEqual(digest(given), digest(config.secret))) return res.status(401).json({ error: 'unauthorized' });
    res.json({ ok: true });
    handle(req.body ?? {}).catch(() => {});
  });

  /** Tell Telegram where to post, and what the bot's menu says. */
  async function register() {
    if (!config.enabled || !config.base.startsWith('https://')) return false;
    await call('setWebhook', { url: `${config.base}/api/telegram/webhook`, secret_token: config.secret, allowed_updates: ['message', 'callback_query'] });
    await call('setMyCommands', { commands: [{ command: 'start', description: 'ابدأ / اربط حسابك' }, { command: 'stop', description: 'إلغاء ربط تليجرام' }] }).catch(() => {});
    log.log?.(`[telegram] webhook on → ${config.base}/api/telegram/webhook (@${await botUsername().catch(() => '?')})`);
    return true;
  }

  /** What Mosaed sends on its own (reminders, schedules, check-ins), to a linked Telegram. */
  async function deliver(user, body, { files = [], blocks = [], checkin = '' } = {}) {
    if (!config.enabled) return false;
    const link = await findOne(LINKS, (item) => item.userId === user.id);
    if (!link) return false;
    await ensureNotice(link.chatId);
    await sendAnswer(link.chatId, { text: body, files, blocks });
    await keepAnswer(user, { text: body, files, blocks }, { pushed: true, ...(checkin ? { checkin } : {}) });
    return true;
  }

  return { router, handle, register, deliver, linkFor, sendText, config };
}

/** A stable conversation id per Telegram chat and day (the agent's thread key wants a UUID). */
export function threadIdFor(chatId, day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date())) {
  const hex = crypto.createHash('sha256').update(`telegram:${chatId}:${day}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/* ── the process-wide bot, set up by server/index.js ─────────────── */

let active = null;
export function setTelegram(telegram) {
  active = telegram;
}
/** For sendAsAssistant: the linked Telegram, when the bot is on. */
export function activeTelegram() {
  return active;
}

/** The agent's tool: «اربط تليجرام». */
export function telegramTools() {
  return [
    {
      name: 'telegram_link',
      title: 'Link Telegram',
      description:
        'Gives the person a one-time link that connects their Telegram to Mosaed («اربط تليجرام», «عايز مساعد على تليجرام»). ' +
        'Send them the url as it is and say: open it on the phone that has Telegram and press Start; it works once, for 15 minutes. ' +
        'After that they can talk to Mosaed in Telegram and get reminders and scheduled messages there; /stop in Telegram unlinks.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, { user }) {
        if (!active) return { error: 'Telegram is not connected on this server yet.' };
        try {
          return await active.linkFor(user);
        } catch (error) {
          return { error: `Telegram did not answer: ${error?.message}` };
        }
      },
    },
  ];
}
