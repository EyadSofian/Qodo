/**
 * Report files (server/agent/reportFile.js): the model passes data, never
 * HTML; everything it passes is escaped and clipped; the page is printed by
 * Gotenberg as PNG or PDF, and the file joins the reply through ctx.outbox.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanReport, reportHtml, renderFile, reportFileTools, rendererConfig, tidyFigures } from './agent/reportFile.js';
import { filesFromWire, filesToWire } from './agent/chatAgent.js';

const sample = {
  title: 'تقرير المبيعات — ١٣ ديسمبر',
  subtitle: 'كل الوحدات',
  summary: ['التحصيل **$640** من أوردرين.', 'قراءتي: أقل كتير من التارجت.'],
  blocks: [
    { type: 'stats', items: [{ label: 'التحصيل', value: '$640.56', change: -37.4 }, { label: 'أوردرات', value: '2' }] },
    { type: 'progress', title: 'تحقيق التارجت', items: [{ label: 'وحدة بهاء', value: 13.3, caption: '$9,400 من $70,500' }] },
    { type: 'bars', title: 'حسب المصدر', items: [{ label: 'Facebook', value: 246 }, { label: 'LinkedIn', value: '77' }] },
    { type: 'line', title: 'آخر أسبوع', series: [{ name: 'التحصيل', points: [{ label: '12-07', value: 900 }, { label: '12-08', value: 1200 }, { label: '12-09', value: 640 }] }] },
    { type: 'table', title: 'أعلى المندوبين', columns: ['الاسم', 'التحصيل'], rows: [['Eslam', '$373.80'], ['Sherif', '$266.76']] },
    { type: 'note', tone: 'warning', text: 'التحصيل أقل من التارجت.' },
    { type: 'script', html: '<script>alert(1)</script>' },
  ],
};

test('only what the layout knows survives; a report needs a title and something in it', () => {
  const report = cleanReport(sample);
  assert.deepEqual(report.blocks.map((block) => block.type), ['stats', 'progress', 'bars', 'line', 'table', 'note']);
  assert.equal(report.blocks[2].items[1].value, 77, 'figures given as text are read as numbers');
  assert.throws(() => cleanReport({ blocks: sample.blocks }), /title/);
  assert.throws(() => cleanReport({ title: 'x', blocks: [{ type: 'line', points: [{ label: 'a', value: 1 }] }] }), /figures/, 'one point is not a line');
});

test('the page is RTL Arabic in the brand, and every string from the model is escaped', () => {
  const html = reportHtml(cleanReport({ ...sample, title: '<img src=x onerror=alert(1)>', summary: ['"><script>alert(2)</script>', "it's $640"] }), { author: 'Omar', generatedAt: new Date('2026-12-13T09:00:00Z') });
  assert.match(html, /<html lang="ar" dir="rtl">/);
  assert.match(html, /#0046FF/);
  assert.ok(!html.includes('<img src=x'), 'no tag from the model');
  assert.ok(!html.includes('<script>alert'), 'no script from the model');
  assert.match(html, /&lt;img src=x onerror=alert\(<bdi dir="ltr">1<\/bdi>\)&gt;/);
  assert.match(html, /<bdi dir="ltr">\$640<\/bdi>/, 'an amount reads left to right inside Arabic');
  assert.ok(!/&#<bdi/.test(html), 'entities are never split');
  assert.match(html, /<svg viewBox="0 0 760 260"/, 'the line is drawn');
  assert.match(html, /<th>الاسم<\/th>/);
  const scripts = html.match(/<script/g) ?? [];
  assert.equal(scripts.length, 0, 'the page runs no script at all');
});

test('printing goes to Gotenberg: the screenshot route for PNG, the HTML route for PDF', async () => {
  assert.equal(rendererConfig({}).enabled, false);
  await assert.rejects(renderFile('<p>x</p>', 'png', { env: {} }), /GOTENBERG_URL/);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, form: Object.fromEntries([...init.body.entries()].map(([key, value]) => [key, typeof value === 'string' ? value : value.name])) });
    return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200 });
  };
  const env = { GOTENBERG_URL: 'http://gotenberg.internal:3000/' };
  const png = await renderFile('<p>x</p>', 'png', { env, fetchImpl });
  assert.equal(png.length, 4);
  await renderFile('<p>x</p>', 'pdf', { env, fetchImpl });
  assert.equal(calls[0].url, 'http://gotenberg.internal:3000/forms/chromium/screenshot/html');
  assert.equal(calls[0].form.files, 'index.html');
  assert.equal(calls[0].form.format, 'png');
  assert.equal(calls[1].url, 'http://gotenberg.internal:3000/forms/chromium/convert/html');
  assert.equal(calls[1].form.printBackground, 'true');
  await assert.rejects(renderFile('<p>x</p>', 'pdf', { env, fetchImpl: async () => new Response('no', { status: 503 }) }), /HTTP 503/);
});

test('the tool puts the file in the outbox, and says so plainly when it cannot', async () => {
  const [tool] = reportFileTools();
  assert.equal(tool.name, 'make_report_file');
  assert.ok(!tool.write, 'making a file changes nothing — scheduled (read-only) runs may use it');
  const previous = process.env.GOTENBERG_URL;
  delete process.env.GOTENBERG_URL;
  const outbox = [];
  const refused = await tool.run(sample, { user: { name: 'Omar' }, outbox });
  assert.equal(refused.attached, false);
  assert.match(refused.next, /as text/);
  assert.equal(outbox.length, 0);
  const bad = await tool.run({ blocks: [] }, { user: {}, outbox });
  assert.equal(bad.attached, false);
  if (previous) process.env.GOTENBERG_URL = previous;
});

test('files cross to the «مساعد» app as base64, PNG and PDF only', () => {
  const wire = filesToWire([{ name: 'r.png', mime: 'image/png', bytes: Buffer.from([1, 2, 3]) }]);
  assert.deepEqual(wire, [{ name: 'r.png', mime: 'image/png', data: 'AQID' }]);
  const back = filesFromWire([...wire, { name: 'x.html', mime: 'text/html', data: 'PGI+' }, { name: 'e.pdf', mime: 'application/pdf', data: '' }]);
  assert.equal(back.length, 1);
  assert.deepEqual([...back[0].bytes], [1, 2, 3]);
});

test('figures read as people read them: cents, one decimal for %, thousands separated — years untouched', () => {
  assert.equal(tidyFigures('التحصيل $640.5574987317439 من 2 أوردر'), 'التحصيل $640.56 من 2 أوردر');
  assert.equal(tidyFigures('0.5043759832533417%'), '0.5%');
  assert.equal(tidyFigures('12.3456 %'), '12.3 %');
  assert.equal(tidyFigures('$127000 · 70500$'), '$127,000 · 70,500$');
  assert.equal(tidyFigures('$12,649 في 2026'), '$12,649 في 2026');
  assert.equal(cleanReport({ title: 'x', blocks: [{ type: 'stats', items: [{ label: 'a', value: '$640.5574987317439' }] }] }).blocks[0].items[0].value, '$640.56');
});
