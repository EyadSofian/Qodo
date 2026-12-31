/**
 * Qodo Chat — the module.
 *
 * One function builds the whole thing from an identity adapter and a
 * database. The Qodo workspace calls it with the workspace adapter; the
 * standalone server calls it with its own. Nothing in `server/chat/` imports
 * from the rest of the workspace except `adapters/qodo.js`, which is the one
 * file that knows Qodo exists.
 *
 *   const chat = createChatModule({ adapter });
 *   app.use('/api/chat', chat.router);
 *   await chat.start();
 */

import { chatDatabaseUrl, createDatabase } from './db.js';
import { createRealtime } from './realtime.js';
import { createChatService } from './service.js';
import { createNotifier } from './notifications.js';
import { createFileService } from './files.js';
import { createTaskService } from './tasks.js';
import { createAi, createProvider } from './ai.js';
import { createChatRouter } from './router.js';
import { createOversight } from './oversight.js';
import { createWatcher } from './watcher.js';
import { fail } from './policy.js';

export function createChatModule({
  adapter,
  databaseUrl = chatDatabaseUrl(),
  // Postgres LISTEN/NOTIFY whenever there is a database to carry it — a second
  // process (another replica, or a second deployment sharing this database)
  // only ever reaches a live tab through this channel, and one idle LISTEN
  // connection costs nothing on a single instance. CHAT_REALTIME_FANOUT=local
  // opts back out, for a database that cannot run LISTEN/NOTIFY.
  fanout = process.env.CHAT_REALTIME_FANOUT || 'postgres',
  aiProvider = createProvider(),
  log = console,
} = {}) {
  if (!adapter) throw new Error('createChatModule needs an identity adapter');
  const db = createDatabase({ url: databaseUrl, log });
  const realtime = createRealtime({ db, fanout, log });

  // Hooks are late-bound: the notifier and the assistant need the service,
  // and the service calls them after each message.
  const hooks = {};
  const service = createChatService({ db, adapter, realtime, hooks, log });
  const notifier = createNotifier({ db, adapter, realtime, log });
  const files = createFileService({ db, service });
  const oversight = createOversight({ db, adapter, log });
  const tasks = createTaskService({ db, adapter, service, realtime, log });
  const ai = createAi({ db, service, provider: aiProvider, log });

  // The host may put a stronger assistant in front of the built-in one (the
  // workspace's Qodo agent); it returns false for messages it leaves to us.
  let assistantHandler = null;
  hooks.ai = ai;
  // Mosaed in the background of every chat (watcher.js): asked with @مساعد or
  // «اسأل مساعد», work said in a group, and «X is on leave today» in a DM.
  const watcher = createWatcher({ db, service, log });
  hooks.afterTranscript = (event) => watcher.afterTranscript(event);
  hooks.watchEnabled = () => watcher.enabled;
  hooks.afterMessage = async (event) => {
    await notifier.afterMessage(event);
    if (event.conversation.kind !== 'assistant') {
      if (!event.asAssistant) await watcher.afterMessage(event);
      return;
    }
    if (event.asAssistant) return;
    const handled = assistantHandler ? await assistantHandler(event) : false;
    if (!handled) await ai.onAssistantMessage(event);
  };
  hooks.onAddedToRoom = (actor, conversation, userIds) => notifier.addedToRoom(actor, conversation, userIds);

  /**
   * "New conversation" in the Qodo Assistant chat: the current conversation is
   * filed in the assistant's history and an empty one starts — its own messages,
   * and (keyed by conversation) its own memory in the host's agent. Hosts whose
   * agent still keys memory by person are told to start afresh too.
   */
  async function newAssistantConversation(user) {
    const { conversationId, created } = await service.startAssistantConversation(user);
    if (created) await assistantHandler?.reset?.(user);
    return { conversationId, created, agent: Boolean(assistantHandler) };
  }

  /*
   * Voice messages to Qodo Assistant: the host transcribes (the workspace with
   * OpenAI, the standalone chat through the workspace), and the words are sent
   * as the person's own message in their current assistant conversation — so
   * the assistant answers them like typed text. Only the transcript is kept.
   */
  let transcriber = null;
  // Who may talk to the assistant by voice (the host decides: management only).
  // Without a host rule nobody may — failing closed.
  let voiceAccess = async () => false;
  const mayTalkToAssistant = async (user) => {
    try {
      return Boolean(await voiceAccess(user));
    } catch (error) {
      log.warn('[chat] voice access check failed —', error?.message);
      return false;
    }
  };
  hooks.voiceEnabled = async (user) => Boolean(transcriber) && (await mayTalkToAssistant(user));
  async function voiceMessage(user, { audio, mimeType, seconds, clientId }) {
    if (!transcriber) fail('voice_not_configured', 503);
    if (!(await mayTalkToAssistant(user))) fail('voice_admin_only', 403);
    let text;
    try {
      ({ text } = await transcriber(user, audio, mimeType, 'assistant'));
    } catch (error) {
      log.warn('[chat] voice transcription failed —', error?.message);
      const code = ['empty_recording', 'recording_too_long', 'nothing_heard', 'voice_not_configured', 'voice_admin_only'].includes(error?.code) ? error.code : 'transcription_failed';
      fail(code, code === 'voice_not_configured' ? 503 : code === 'voice_admin_only' ? 403 : code === 'transcription_failed' ? 502 : 400);
    }
    const conversationId = await service.ensureAssistantConversation(user);
    const duration = Math.max(0, Math.min(Math.round(Number(seconds) || 0), 600));
    const message = await service.sendMessage(user, conversationId, { body: text, clientId }, { meta: { voice: { seconds: duration } } });
    return { conversationId, message };
  }

  /*
   * A voice note in a chat, group or channel: kept as the recording itself
   * (an audio file on the message, `meta.voice.seconds`), played back like on
   * WhatsApp. When the host can transcribe, the words follow a moment later
   * as `meta.voice.transcript` — shown under the note, and read by the
   * assistant like any message.
   */
  const VOICE_EXTENSIONS = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'audio/x-m4a': 'm4a' };
  async function roomVoice(user, conversationId, { audio, mimeType, seconds, clientId, replyToId }) {
    const type = String(mimeType || '').split(';')[0].trim().toLowerCase();
    if (!VOICE_EXTENSIONS[type]) fail('unsupported_audio');
    if (!Buffer.isBuffer(audio) || audio.length < 200) fail('empty_recording');
    const duration = Math.max(1, Math.min(Math.round(Number(seconds) || 0), 600));
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    const file = await files.upload(user, conversationId, { bytes: audio, name: `voice-${stamp}.${VOICE_EXTENSIONS[type]}`, type });
    const message = await service.sendMessage(
      user,
      conversationId,
      { body: '', fileIds: [file.id], clientId, ...(replyToId ? { replyToId } : {}) },
      { meta: { voice: { seconds: duration } } }
    );
    if (transcriber && !message.meta?.voice?.transcript) {
      setImmediate(() => {
        transcriber(user, audio, type, 'note')
          .then(({ text }) => (String(text || '').trim() ? service.patchMessageMeta(message.id, { voice: { seconds: duration, transcript: String(text).trim().slice(0, 4000) } }, user) : null))
          .then((updated) => updated && hooks.afterTranscript?.({ user, message: updated }))
          .catch((error) => log.warn('[chat] voice note transcript failed —', error?.message));
      });
    }
    return { message };
  }

  const router = createChatRouter({ adapter, service, files, tasks, ai, realtime, db, log, newAssistantConversation, voiceMessage, roomVoice, watcher, oversight });
  let sweeper = null;

  async function start() {
    if (!db.isAvailable()) {
      log.warn('[chat] no DATABASE_URL — Qodo Chat answers 503 until one is configured');
      return false;
    }
    await db.init();
    await adapter.init?.(db);
    await realtime.start();
    sweeper = setInterval(() => {
      files.sweepDrafts().catch((error) => log.warn('[chat] draft sweep failed —', error.message));
      service.sweepReceiptMarks().catch((error) => log.warn('[chat] receipt-time sweep failed —', error.message));
      adapter.sweep?.().catch((error) => log.warn('[chat] session-event sweep failed —', error.message));
    }, 60 * 60_000);
    sweeper.unref?.();
    log.log(`[chat] ready (${adapter.mode}, realtime ${realtime.fanout}, ai ${ai.enabled ? 'on' : 'off'})`);
    return true;
  }

  async function stop() {
    if (sweeper) clearInterval(sweeper);
    await realtime.stop();
    await db.close();
  }

  /** `fn(event) → Promise<boolean>`: answer a message to Qodo Assistant, or return false to leave it to the built-in one. */
  function setAssistantHandler(fn) {
    assistantHandler = typeof fn === 'function' ? fn : null;
  }

  /**
   * `fn(user, audioBuffer, mimeType, purpose) → Promise<{ text }>`: turns a
   * recording into words (null turns voice off). `purpose` is 'assistant'
   * (talking to the AI) or 'note' (a voice note's transcript in a chat).
   */
  function setTranscriber(fn) {
    transcriber = typeof fn === 'function' ? fn : null;
  }

  /** `fn(user) → boolean | Promise<boolean>`: may this person talk to the assistant by voice. */
  function setVoiceAccess(fn) {
    voiceAccess = typeof fn === 'function' ? fn : async () => false;
  }

  /** The host's eyes for Mosaed in the background (see watcher.js): detectTask, awayOf, allowed. */
  function setWatch(host) {
    watcher.setHost(host);
  }

  return { router, start, stop, db, service, oversight, files, tasks, ai, realtime, adapter, watcher, setAssistantHandler, setTranscriber, setVoiceAccess, setWatch };
}
