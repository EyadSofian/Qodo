/**
 * Qodo's report video renderer — a private Railway service.
 *
 *   POST /render   { html, fps?, scale?, crf? }   → video/mp4
 *   GET  /health
 *
 * `html` is a page built by Qodo (server/agent/reportVideo): it holds every
 * figure already and exposes `window.render(t)` and `window.TOTAL`. This
 * steps t frame by frame in Chromium (720×1280 CSS px, scaled), pipes each
 * frame as JPEG into ffmpeg, and answers with an H.264 MP4 that plays on
 * phones, in Telegram and in the chat. No data, no state: one job at a time.
 *
 * Auth: `Authorization: Bearer <RENDER_TOKEN>` when RENDER_TOKEN is set.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const PORT = Number(process.env.PORT || 8080);
const TOKEN = String(process.env.RENDER_TOKEN || '');
const MAX_HTML = 4 * 1024 * 1024;
const MAX_SECONDS = 240;

let browser = null;
async function getBrowser() {
  if (browser?.isConnected()) return browser;
  browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  return browser;
}

let queue = Promise.resolve();
const serial = (work) => {
  const run = queue.then(work, work);
  queue = run.catch(() => {});
  return run;
};

/** Thrown when the caller hung up: the rest of the video is not worth drawing. */
const gone = () => Object.assign(new Error('the caller is gone'), { status: 499 });

async function render({ html, fps = 30, scale = 1.5, crf = 24 }, isGone = () => false) {
  if (isGone()) throw gone();
  const rate = Math.min(Math.max(Math.round(Number(fps) || 30), 12), 30);
  const page = await (await getBrowser()).newPage({ viewport: { width: 720, height: 1280 }, deviceScaleFactor: Math.min(Math.max(Number(scale) || 1.5, 1), 2) });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'render-'));
  const out = path.join(dir, 'video.mp4');
  try {
    await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
    await page.evaluate(() => document.fonts.ready);
    const total = await page.evaluate(() => Number(window.TOTAL));
    if (!(total > 0) || total > MAX_SECONDS) throw Object.assign(new Error(`bad length ${total}`), { status: 422 });
    const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(rate), '-c:v', 'mjpeg', '-i', '-',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(Math.min(Math.max(Number(crf) || 24, 18), 32)), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
    let stderr = '';
    ffmpeg.stderr.on('data', (chunk) => (stderr += chunk));
    const done = new Promise((resolve, reject) => {
      ffmpeg.on('error', reject);
      ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-400)}`))));
    });
    const frames = Math.round(total * rate);
    const started = Date.now();
    for (let i = 0; i < frames; i += 1) {
      // A caller that gave up (or a Qodo that restarted) does not keep the queue busy.
      if (i % 60 === 0 && isGone()) {
        ffmpeg.kill('SIGKILL');
        throw gone();
      }
      await page.evaluate((time) => window.render(time), i / rate);
      const shot = await page.screenshot({ type: 'jpeg', quality: 85 });
      if (!ffmpeg.stdin.write(shot)) await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
    }
    ffmpeg.stdin.end();
    await done;
    const bytes = await fs.readFile(out);
    console.log(`[render] ${frames} frames, ${total}s, ${(bytes.length / 1e6).toFixed(1)} MB in ${((Date.now() - started) / 1000).toFixed(0)}s`);
    return bytes;
  } finally {
    await page.close().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    return;
  }
  if (req.method !== 'POST' || req.url !== '/render') {
    res.writeHead(404).end();
    return;
  }
  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
    res.writeHead(401).end();
    return;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_HTML) {
      res.writeHead(413).end();
      return;
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    res.writeHead(400).end('bad json');
    return;
  }
  if (typeof body?.html !== 'string' || !body.html.includes('window.render')) {
    res.writeHead(400).end('html with window.render required');
    return;
  }
  try {
    let closed = false;
    res.on('close', () => {
      if (!res.writableFinished) closed = true;
    });
    const bytes = await serial(() => render(body, () => closed));
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': bytes.length }).end(bytes);
  } catch (error) {
    if (error?.status === 499) {
      console.log('[render] dropped — the caller is gone');
      return;
    }
    console.error('[render] failed —', error?.message);
    res.writeHead(error?.status ?? 500, { 'content-type': 'text/plain' }).end(String(error?.message || 'render failed'));
  }
});
server.requestTimeout = 15 * 60_000;
server.listen(PORT, () => console.log(`[render] listening on :${PORT}`));
