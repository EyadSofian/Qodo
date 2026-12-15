#!/usr/bin/env node
/**
 * One set report as a VIDEO (server/agent/reportVideo), built on live data
 * and written to this machine instead of being sent — with its cross-checks.
 *
 *   railway run --service Qodo -- node scripts/try-report-video.mjs <template> --out <dir> [--day YYYY-MM-DD] [--as <name or email>]
 *
 * Reads production and writes nothing (every store write is dropped). Frames
 * come from a borrowed playwright-core; the MP4 from ENCODER (a program taking
 * <framesDir> <out.mp4> <fps>) or else ffmpeg. STILLS=1: one frame per scene only.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : null;
};
const template = args.find((arg, index) => !arg.startsWith('--') && !(index > 0 && args[index - 1].startsWith('--')));
if (!template) {
  console.error('usage: try-report-video.mjs <template> --out <dir> [--day YYYY-MM-DD] [--as <name or email>]');
  process.exit(2);
}
if (!process.env.DATABASE_PUBLIC_URL) {
  console.error('Run it under `railway run --service Qodo` (needs DATABASE_PUBLIC_URL).');
  process.exit(2);
}
process.env.DATABASE_URL = process.env.DATABASE_PUBLIC_URL;
// Nothing in this process may reach people.
for (const key of ['TELEGRAM_BOT_TOKEN', 'VAPID_PRIVATE_KEY', 'SMTP_HOST', 'RESEND_API_KEY', 'GOTENBERG_URL']) delete process.env[key];

const store = await import('../server/store.js');
const real = await store.getStore();
for (const method of ['insert', 'insertIfAbsent', 'update', 'remove', 'putBlob', 'removeBlob']) {
  real[method] = async (collection) => {
    console.warn(`[dry-run] dropped ${method} on ${collection}`);
    return method === 'insertIfAbsent' ? null : undefined;
  };
}

// The routes the tools call into, on loopback, as Qodo serves them.
const { default: express } = await import('express');
const { default: cookieParser } = await import('cookie-parser');
const { attachUser } = await import('../server/auth.js');
const { default: hrRoutes } = await import('../server/routes/hr.js');
const { default: kpiRoutes } = await import('../server/routes/kpi.js');
const { default: taskRoutes } = await import('../server/routes/tasks.js');
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api', attachUser);
app.use('/api/hr', hrRoutes);
app.use('/api/kpi', kpiRoutes);
app.use('/api/tasks', taskRoutes);
const server = await new Promise((resolve) => {
  const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
});
process.env.PORT = String(server.address().port);

const wanted = (flag('as') || 'اياد').toLowerCase();
const users = await store.find('users', () => true);
const user = users.find((u) => String(u.email || '').toLowerCase() === wanted) || users.find((u) => String(u.name || '').toLowerCase() === wanted) || users.find((u) => String(u.name || '').toLowerCase().includes(wanted));
if (!user) {
  console.error(`No user "${wanted}".`);
  process.exit(2);
}
console.log(`as ${user.name} (${user.role})`);

const require = createRequire(process.env.PLAYWRIGHT_CORE || '/Users/eyad/booking_system/node_modules/');
const { chromium } = require('playwright-core');
const { execFileSync } = await import('node:child_process');
const browser = await chromium.launch();
const shot = await browser.newPage({ viewport: { width: 880, height: 600 } });
const pictures = async (html) => { await shot.setContent(html, { waitUntil: 'networkidle' }); await shot.evaluate(() => document.fonts.ready); return shot.screenshot({ fullPage: true, type: 'png' }); };
const dir = flag('out');
fs.mkdirSync(dir, { recursive: true });
const renderVideo = async (html) => {
  fs.writeFileSync(path.join(dir, 'video.html'), html);
  const frames = path.join(dir, 'frames');
  fs.rmSync(frames, { recursive: true, force: true });
  fs.mkdirSync(frames);
  const page = await browser.newPage({ viewport: { width: 720, height: 1280 }, deviceScaleFactor: 1.5 });
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await page.setContent(html, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  const total = await page.evaluate(() => window.TOTAL);
  const stills = process.env.STILLS === '1';
  const starts = await page.evaluate(() => [...document.querySelectorAll('section')].map((s) => +s.dataset.start + +s.dataset.dur * 0.85));
  const times = stills ? starts : Array.from({ length: Math.round(total * 30) }, (_, i) => i / 30);
  for (const [i, t] of times.entries()) {
    await page.evaluate((x) => window.render(x), t);
    await page.screenshot({ path: path.join(frames, `f${String(i).padStart(5, '0')}.png`) });
  }
  await page.close();
  if (stills) return Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(2000)]);
  const out = path.join(dir, 'video.mp4');
  if (process.env.ENCODER) execFileSync(process.env.ENCODER, [frames, out, '30'], { stdio: 'inherit' });
  else execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '30', '-i', path.join(frames, 'f%05d.png'), '-c:v', 'libx264', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: 'inherit' });
  return fs.readFileSync(out);
};
const { runFixedReportVideo } = await import('../server/agent/fixedReports/index.js');
const started = Date.now();
const out = await runFixedReportVideo(template, { user, day: flag('day'), deps: { render: pictures, renderVideo } });
fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ video: out.video, checks: out.checks, failed: out.failed, videoError: out.videoError, look: out.look, seconds: out.seconds }, null, 1));
for (const file of out.files) if (file.mime === 'image/png') fs.writeFileSync(path.join(dir, file.name), file.bytes);
console.log(`\n${out.text}\n`);
console.log(JSON.stringify({ video: out.video, look: out.look, seconds: out.seconds, failed: out.failed, videoError: out.videoError }));
for (const check of out.checks ?? []) console.log(`${check.ok ? 'OK  ' : 'FAIL'} ${check.id} — ${check.detail}`);
console.log(`${((Date.now() - started) / 1000).toFixed(0)} s`);
await browser.close();
server.close();
process.exit(0);
