/**
 * Engosoft Workspace — API + static host.
 *
 * In development Vite serves the UI on :5174 and proxies /api here.
 * In production this process serves both: `npm run build && npm start`.
 */

import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { mountLoadReports, serveWebApp } from './webApp.js';
import { createAgentRouter } from './routes/agent.js';
import { createChatAgentHandler, createScheduledActionRunner, createScheduledReportRunner } from './agent/chatAgent.js';
import { transcribeAudio, transcriptionConfig } from './agent/transcribe.js';
import { createTelegram, setTelegram, telegramConfig } from './telegram.js';
import checkinRoutes from './routes/checkins.js';
import { createConversationsRouter } from './routes/conversations.js';
import { setPresenceRecorder } from './presence.js';
import { createAgentBridgeRouter } from './routes/agentBridge.js';
import { createCrmBridgeRouter } from './crmBridge.js';
import { sendAsAssistant } from './agent/checkins.js';
import { chatWatchHost } from './agent/groupWatch.js';
import { startDailyCheckins } from './agent/checkins.js';
import { createAppBridgeRouter } from './routes/appBridge.js';
import { odooTimeOff } from './hr/odooTimeOff.js';
import { startTaskReminders } from './agent/taskReminders.js';
import { startOneOffReminders } from './agent/reminders.js';
import { startSchedules } from './agent/schedules.js';
import { scheduleAgentAudit } from './agent/audit.js';
import cookieParser from 'cookie-parser';

import { attachUser } from './auth.js';
import { hrWorkspaceAccess } from './hrWorkspaceAccess.js';
import { seed } from './seed.js';
import { findOne, getStore } from './store.js';
import { canUseVoiceAI } from '../shared/permissions.js';
import { initPush } from './push.js';
import { startScheduler } from './scheduler.js';

import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import inviteRoutes from './routes/invites.js';
import appRoutes from './routes/apps.js';
import taskRoutes from './routes/tasks.js';
import projectRoutes from './routes/projects/index.js';
import * as projectsStorage from './projects/db.js';
import { ensureDefaults as ensureProjectDefaults } from './projects/metadataService.js';
import learningProductionRoutes, { learningProductionBodyErrors } from './routes/learningProduction/index.js';
import * as learningProductionStorage from './learningProduction/db.js';
import { DEFAULT_ORGANIZATION_ID, organizationOf } from '../shared/organization.js';
import hrOperationsRoutes from './routes/hrOperations.js';
import hrRoutes from './routes/hr.js';
import hrFormRoutes from './routes/hrForms.js';
import { bootRecruitment } from './hr/recruitment/clock.js';
import { odooEmployeeIndex } from './hr/odooPeople.js';
import kpiRoutes from './routes/kpi.js';
import notificationRoutes from './routes/notifications.js';
import searchRoutes from './routes/search.js';
import assistantRoutes from './routes/assistant.js';
import mcpRoutes from './routes/mcp.js';
import { shortMediaRedirect } from './mcpShortMedia.js';
import mcpKeyRoutes from './routes/mcpKeys.js';
import managementRoutes from './routes/management.js';
import pushRoutes from './routes/push.js';
import eventRoutes from './routes/events.js';
import mailRoutes from './routes/mail.js';
import calendarRoutes from './routes/calendar.js';
import officeRoutes from './routes/offices.js';
import bookingRoutes from './routes/booking.js';
import publicBookingRoutes from './routes/publicBooking.js';
import priceRoutes from './routes/prices.js';
import { createChatModule } from './chat/module.js';
import { createQodoAdapter } from './chat/adapters/qodo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, '..', 'dist');
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Railway terminates TLS in front of us.
mountLoadReports(app, 'workspace');

// E-Learning Production autosaves a whole outline or script at once, which a
// long lesson outgrows at 256 KB. Parsed here first, so the workspace-wide
// parser below finds the body already read and leaves it alone.
app.use('/api/learning-production', express.json({ limit: '2mb' }), learningProductionBodyErrors);
// The standalone Qodo Chat's calls into the agent: signed, and read before the
// general JSON parser because the signature covers the exact body.
let chatAgent = null; // set once the chat module exists, below
app.use('/api/agent-bridge', createAgentBridgeRouter({
  turn: (user, text, options) => (chatAgent ? chatAgent.turn(user, text, options) : Promise.reject(new Error('agent_starting'))),
  reset: (user) => chatAgent?.resetUser(user),
  transcribe: (audio, mimeType) => transcribeAudio(audio, mimeType),
}));
// «مساعد» on Telegram: the same turn, for a Telegram chat its owner linked (server/telegram.js).
const telegram = telegramConfig().enabled
  ? createTelegram({
      turn: (user, text, options) => (chatAgent ? chatAgent.turn(user, text, options) : Promise.reject(new Error('agent_starting'))),
      transcribe: transcriptionConfig().enabled ? (audio, mimeType) => transcribeAudio(audio, mimeType) : null,
      record: (user, message) => crmChat?.oversight.record({ id: user.id, orgId: organizationOf(user) }, 'telegram', message),
    })
  : null;
if (telegram) {
  setTelegram(telegram);
  app.use('/api/telegram', telegram.router);
}
// Odoo's CRM AI telling Mosaed what happened with a customer (server/crmBridge.js): signed, raw body first.
let crmChat = null; // set once the chat module exists, below
app.use('/api/crm-bridge', createCrmBridgeRouter({
  deliverAssistant: (user, text, meta) => (crmChat ? sendAsAssistant(crmChat, user, text, meta) : Promise.reject(new Error('chat_starting'))),
}));
// The Qodo Chat app's tabs (leave, attendance, tasks, reminders), signed the same way.
app.use('/api/app-bridge', createAppBridgeRouter());
app.use(express.json({ limit: '256kb' }));
app.use(cookieParser());

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // The hub frames sibling apps; nothing is allowed to frame the hub itself.
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// Outside agents (Nod) authenticate with a bearer token, not a session cookie,
// so this is mounted before the cookie and HR-workspace guards.
app.use('/api/mcp', mcpRoutes);
// Public: redirects only to media URLs the MCP already returned (mcpShortMedia.js).
app.get('/api/m/:id', shortMediaRedirect);

app.use('/api', attachUser);
app.use('/api', hrWorkspaceAccess);
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
// Two of these are public by design — the join page has no session yet.
app.use('/api/invites', inviteRoutes);
app.use('/api/apps', appRoutes);
app.use('/api/tasks', taskRoutes);
// Qodo Projects. The only module in this app that needs a real database — it
// answers 503 with the one-line docker command when DATABASE_URL is unset,
// rather than carrying a second implementation of every query against the JSON
// store. See docs/QODO_PROJECTS_ARCHITECTURE.md, ADR-2.
app.use('/api/projects', projectRoutes);
// E-Learning Production — courses from outline to final video. Its own schema
// and API; it shares users, sessions, blobs and notifications with the
// workspace and nothing with Projects. See docs/ELEARNING_PRODUCTION.md.
app.use('/api/learning-production', learningProductionRoutes);
app.use('/api/hr-operations', hrOperationsRoutes);
app.use('/api/hr', hrRoutes);
// The New Employee Form — a one-time token link for somebody who has no
// account yet. Throttled, hashed and single-use; see routes/hrForms.js.
app.use('/api/hr-forms', hrFormRoutes);
app.use('/api/kpi', kpiRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/assistant', assistantRoutes);
// The two webhook routes inside are the only unauthenticated ones — a Telegram
// bot has no session. They carry a shared secret instead.
app.use('/api/management', managementRoutes);
app.use('/api/push', pushRoutes);
// Courses, read out of Odoo. Read-only and optional — see server/odoo.js.
app.use('/api/events', eventRoutes);
app.use('/api/mail', mailRoutes);
// Meetings and appointments. Every member has one; what an entry reaches is
// decided per entry, not by role.
app.use('/api/calendar', calendarRoutes);
// The seating plan. Reading it needs a session and nothing more; moving anyone
// needs `offices.manage`, which belongs to no role.
app.use('/api/offices', officeRoutes);
// Publishing a booking page and reading who took an hour — behind
// `calendar.booking`, which an administrator grants one person at a time.
app.use('/api/booking', bookingRoutes);
// The only router in this app a stranger can reach. Every handler inside is
// throttled per address and answers with nothing that identifies an employee
// beyond the name they chose to publish — see routes/publicBooking.js.
app.use('/api/book', publicBookingRoutes);
// The price a seller may quote, proxied from the Insights Hub — see routes/prices.js.
app.use('/api/prices', priceRoutes);
app.use('/api/mcp-keys', mcpKeyRoutes);
// Qodo Chat — groups, channels, direct messages and the assistant. A
// self-contained module (server/chat/) that also deploys on its own; here it
// borrows the workspace's sessions, people, push and Task Management through
// adapters/qodo.js. Like Projects, it needs DATABASE_URL and answers 503
// without one. See docs/QODO_CHAT.md.
const chat = createChatModule({ adapter: createQodoAdapter() });
crmChat = chat;
setPresenceRecorder((user) => chat.oversight.seen({ id: user.id, orgId: organizationOf(user) }));
app.use('/api/chat', chat.router);
// The Qodo agent (LangGraph): answers and acts across the workspace as the
// signed-in person, with the MCP tools plus Qodo Chat. See docs/AGENT.md.
app.use('/api/agent', createAgentRouter({ chat }));
app.use('/api/checkins', checkinRoutes);
// «محادثات مساعد»: every conversation with Mosaed, for administrators; each read is audited.
app.use('/api/assistant-conversations', createConversationsRouter({ chat }));

app.get('/api/health', async (_req, res) => {
  const store = await getStore();
  res.json({ ok: true, storage: store.kind, uptime: Math.round(process.uptime()) });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

// eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity.
app.use((err, _req, res, _next) => {
  console.error('[api]', err);
  res.status(500).json({ error: 'server_error' });
});

serveWebApp(app, DIST, 'لسه مفيش build. شغّل: npm run build  (أو npm run dev للتطوير)');

const store = await seed();

/**
 * Give Projects its modules and statuses.
 *
 * Only when a database is configured — the workspace itself runs happily
 * without one and Projects says so with a 503. Idempotent, so a Railway restart
 * on every deploy is safe, and `ON CONFLICT DO NOTHING` means a status an
 * administrator has renamed or retired is never resurrected by a reboot.
 *
 * A failure here must not stop the workspace booting: every other module works
 * without Projects, and taking the whole hub down because one module could not
 * seed would be a bad trade.
 */
if (projectsStorage.isAvailable()) {
  try {
    await projectsStorage.init();
    await ensureProjectDefaults(DEFAULT_ORGANIZATION_ID);
    console.log('[projects] schema ready');
  } catch (error) {
    console.error('[projects] storage unavailable —', error.message);
  }
}

// Same bargain as Projects: without a database the module answers 503 and the
// workspace boots regardless.
if (learningProductionStorage.isAvailable()) {
  try {
    await learningProductionStorage.init();
    console.log('[learning-production] schema ready');
  } catch (error) {
    console.error('[learning-production] storage unavailable —', error.message);
  }
}

// Same bargain again: a chat that cannot reach its database answers 503 and
// nothing else is held up by it.
try {
  await chat.start();
} catch (error) {
  console.error('[chat] storage unavailable —', error.message);
}
// The Qodo agent answers in the Qodo Assistant chat (when a model key is set),
// and runs the daily check-in when AGENT_CHECKINS is on.
chatAgent = createChatAgentHandler({ chat, app });
chat.setAssistantHandler(chatAgent);
// Voice messages to Qodo Assistant (here and, through the bridge, in the standalone chat).
if (transcriptionConfig().enabled) chat.setTranscriber((_user, audio, mimeType) => transcribeAudio(audio, mimeType));
// …talking to it by voice is for management only (anyone with the admin pages).
chat.setVoiceAccess(async (chatUser) => canUseVoiceAI(await findOne('users', (user) => user.id === chatUser.id)));
// Mosaed in the background of chats here (@مساعد, group work, «on leave today»); CHAT_WATCH=off turns it off.
if (process.env.CHAT_WATCH !== 'off') chat.setWatch(chatWatchHost());
// AGENT_AUDIT=on: production calls every read tool and endpoint once and logs what fails.
scheduleAgentAudit({ chat, app });
startDailyCheckins({ chat });
// Task reminders at the times each person picked in the chat app (a template, no AI).
startTaskReminders({ chat });
// «فكّرني بكرة ١٠ …»: one-off reminders Mosaed sends at their time (a template, no AI).
startOneOffReminders({ chat });
// «كل يوم ١١ ابعتلي تقرير …»: repeating reminders, and reports Mosaed runs in the background (read-only).
startSchedules({ chat, runReport: createScheduledReportRunner({ chat, app }), runAction: createScheduledActionRunner({ chat, app }) });

// Recruitment moved off the workbook: bring any rows not yet in Qodo across.
// Idempotent by construction, so every deploy may run it.
await bootRecruitment();
// Warm the Odoo employee index (photos, departments) without holding the boot.
void odooEmployeeIndex({ wait: false });
// …and time off, so the first leave read (an employee brief, the app's Leave tab) does not wait for Odoo.
void odooTimeOff({ wait: false });

await initPush();
startScheduler();
// Tell Telegram where to post (every boot: the address or the secret may have changed).
if (telegram) void telegram.register().catch((error) => console.warn('[telegram] webhook not registered —', error?.message));
app.listen(PORT, () => {
  console.log(`[engosoft-workspace] API on :${PORT} — storage: ${store.kind}`);
  if (!fs.existsSync(DIST)) console.log('[engosoft-workspace] no dist/ yet — dev mode');
});
