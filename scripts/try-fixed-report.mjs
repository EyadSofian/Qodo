#!/usr/bin/env node
/**
 * One fixed report (server/agent/fixedReports), built on live data and printed
 * to PNG files on this machine instead of being sent.
 *
 *   railway run --service Qodo -- node scripts/try-fixed-report.mjs <template> [--day YYYY-MM-DD] [--as <name or email>] [--out <dir>]
 *
 * Reads production — the database (through DATABASE_PUBLIC_URL), Odoo, the
 * fingerprint service and the dashboards — and writes nothing: every store
 * write is dropped and logged. Qodo's own routes the tools call into (HR,
 * KPI…) run in a small server on a loopback port for the length of the run.
 *
 * Pictures: GOTENBERG_URL when it is reachable from here (it usually is not —
 * it is private to Railway), else a borrowed playwright-core (PLAYWRIGHT_CORE,
 * default /Users/eyad/booking_system/node_modules/playwright-core).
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
  console.error('usage: try-fixed-report.mjs <template> [--day YYYY-MM-DD] [--as <name or email>] [--out <dir>]');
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
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 880, height: 600 }, deviceScaleFactor: 1 });
const render = async (html) => {
  await page.setContent(html, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  return page.screenshot({ fullPage: true, type: 'png' });
};

const { runFixedReport } = await import('../server/agent/fixedReports/index.js');
const started = Date.now();
const out = await runFixedReport(template, { user, day: flag('day'), deps: { render } });
const dir = flag('out') || fs.mkdtempSync(path.join(os.tmpdir(), `fixed-${template}-`));
fs.mkdirSync(dir, { recursive: true });
for (const file of out.files) fs.writeFileSync(path.join(dir, file.name), file.bytes);
fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify(out.pages, null, 1));
console.log(`\n${out.text}\n`);
console.log(`${out.files.length} picture(s) in ${dir} — ${((Date.now() - started) / 1000).toFixed(1)} s${out.renderError ? ` — render error: ${out.renderError}` : ''}`);
await browser.close();
server.close();
process.exit(0);
