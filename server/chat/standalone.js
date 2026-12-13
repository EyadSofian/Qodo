/**
 * Qodo Chat — standalone server.
 *
 *   npm run build:chat && npm run start:chat
 *
 * Serves the chat web app from `dist-chat/` and its API at `/api/chat`, with
 * its own accounts and sessions (see adapters/standalone.js). Needs only a
 * PostgreSQL connection string. Deployed as its own service, it shares
 * nothing with the workspace unless single sign-on is configured.
 */

import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createChatModule } from './module.js';
import { createStandaloneAdapter } from './adapters/standalone.js';
import { createAgentLink } from './agentLink.js';
import { createAppLink } from './appLink.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, '..', '..', 'dist-chat');
const PORT = Number(process.env.PORT) || 3100;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(cookieParser());

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()'); // the mic, for voice messages to Qodo Assistant
  // Defence in depth behind SameSite cookies: a state-changing request from
  // another site's page is refused outright.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    // The one cross-site post this server accepts: the workspace handing over
    // a sign-in token. The route itself checks the origin is that workspace.
    if (req.path === '/api/chat/auth/sso/form') return next();
    if (origin) {
      try {
        if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'cross_origin' });
      } catch {
        return res.status(403).json({ error: 'cross_origin' });
      }
    }
  }
  next();
});

const chat = createChatModule({ adapter: createStandaloneAdapter() });
// Qodo Assistant answered by the workspace's Qodo agent, and the workspace's
// daily check-in delivered here (both signed with the shared SSO secret).
const agentLink = createAgentLink({ chat });
if (agentLink.config.enabled) {
  chat.setAssistantHandler(agentLink.onAssistantMessage);
  chat.setTranscriber(agentLink.transcribe);
  // Talking to Mosaed by voice: the workspace says who (its management only).
  chat.setVoiceAccess(agentLink.voiceAccess);
  // Mosaed in the background of the chats here (@مساعد, group work, «on leave today»).
  if (process.env.CHAT_WATCH !== 'off') chat.setWatch(agentLink.watchHost);
  app.post('/api/chat/bridge/assistant', ...agentLink.deliveryRoute);
}
console.log(`[chat] Qodo agent link ${agentLink.config.enabled ? `on → ${agentLink.config.hub}` : 'off (needs CHAT_SSO_HUB_ORIGIN and CHAT_SSO_SECRET)'}`);
// The app's own tabs (leave, attendance, absences, tasks, reminders), from the linked workspace.
const appLink = createAppLink({ chat });
app.use('/api/chat/app', appLink.router);
// Tasks raised here (from a message, by Mosaed, or by hand) land in Qodo's Task Management.
if (appLink.config.enabled) {
  chat.adapter.createTask = appLink.createTask;
  chat.adapter.taskSystemName = 'qodo-tasks';
}
app.use('/api/chat', chat.router);
app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'qodo-chat', uptime: Math.round(process.uptime()) }));
app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

if (fs.existsSync(DIST)) {
  app.use(
    express.static(DIST, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
        else if (/\.[0-9a-zA-Z_-]{8,}\./.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    })
  );
  app.get('*', (_req, res) => res.sendFile(path.join(DIST, 'index.html')));
} else {
  app.get('*', (_req, res) => res.status(503).type('text/plain; charset=utf-8').send('Run `npm run build:chat` first.'));
}

await chat.start();
const server = app.listen(PORT, () => console.log(`[chat] standalone on http://localhost:${PORT}`));

const shutdown = async () => {
  server.close();
  await chat.stop();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
