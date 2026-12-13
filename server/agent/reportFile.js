/**
 * Report files: Mosaed hands over a report as a picture (PNG, to read on the
 * phone) or a PDF (to forward or print), in the Engosoft identity.
 *
 * The model never writes HTML. It passes the report as data — a title, a few
 * lines of reading, and blocks (stat cards, progress, bars, a line over time, a
 * table, notes) — and this file lays it out: RTL Arabic, Brand Blue, Almarai /
 * Plus Jakarta Sans, charts drawn as inline SVG. Every string is escaped, and
 * the page loads nothing but the two fonts.
 *
 * Arabic needs a real browser to come out right (letters joined, right to
 * left), so the page is printed by Gotenberg — a Chromium-in-a-box service
 * (GOTENBERG_URL, its own Railway service; the image is gotenberg/gotenberg:8).
 * Without it the tool says so and the answer stays in the chat as text.
 *
 * The file travels with the reply (ctx.outbox → the chat message's files),
 * here and in the «مساعد» app.
 */

const BRAND = '#0046FF';
const BRAND_DARK = '#001BB7';
const ORANGE = '#FF6600';
const INK = '#1A1A1A';
const MUTED = '#5C6370';
const LINE = '#E3E8F0';
const PAGE = '#F2F5FA';
const TONE = { info: '#0090FF', good: '#32B771', warning: '#FFC53D', bad: '#E5484D' };
const SERIES = [BRAND, ORANGE, '#32B771', '#0090FF', BRAND_DARK, '#E5484D'];

const MAX_BLOCKS = 12;
const MAX_ROWS = 40;
const RENDER_TIMEOUT_MS = 45_000;

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Escaped text with each figure («$9,400», «13.3%», «12-07») isolated left to
 * right, so an amount inside an Arabic sentence never reads «9,400$».
 */
const NUMBERS = /([$€£]?[+-]?\d[\d,.:/-]*(?:%|\$|K\b|M\b)?)/g;
const txt = (value) =>
  String(value ?? '')
    .split(NUMBERS)
    .map((part, index) => (index % 2 ? `<bdi dir="ltr">${esc(part)}</bdi>` : esc(part)))
    .join('');

/**
 * Figures as people read them: «$640.5574987317439» → «$640.56», «0.50437%» →
 * «0.5%», «$127000» → «$127,000». Display rounding only — the figure itself is
 * the tool's, unchanged.
 */
export function tidyFigures(text) {
  return String(text)
    .replace(/(\d+\.\d{3,})(\s?%)/g, (_, n, pct) => `${Number(n).toFixed(1).replace(/\.0$/, '')}${pct}`)
    .replace(/(\d+\.\d{3,})/g, (n) => Number(n).toFixed(2))
    .replace(/([$€£]\s?)(\d{4,})(?![\d,])/g, (_, cur, n) => `${cur}${Number(n).toLocaleString('en-US')}`)
    .replace(/(?<![\d,.])(\d{4,})(\s?[$€£])/g, (_, n, cur) => `${Number(n).toLocaleString('en-US')}${cur}`);
}

const str = (value, max) => (typeof value === 'string' || typeof value === 'number' ? tidyFigures(String(value).replace(/\s+/g, ' ').trim()).slice(0, max) : '');
const num = (value) => {
  const n = typeof value === 'string' ? Number(value.replace(/[,٬%$]/g, '')) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const fmt = (n) => (Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : String(Math.round(n * 10) / 10));

/** Keeps only what the layout understands, clipped to sensible sizes. */
export function cleanReport(raw = {}) {
  const title = str(raw.title, 120);
  if (!title) throw Object.assign(new Error('A report needs a title.'), { code: 'report_title_required' });
  const blocks = [];
  for (const block of (Array.isArray(raw.blocks) ? raw.blocks : []).slice(0, MAX_BLOCKS)) {
    const type = block?.type;
    const heading = str(block?.title, 90);
    if (type === 'stats') {
      const items = (block.items ?? []).slice(0, 8).map((item) => ({ label: str(item?.label, 40), value: str(item?.value, 24), change: num(item?.change) })).filter((item) => item.label && item.value);
      if (items.length) blocks.push({ type, title: heading, items });
    } else if (type === 'progress') {
      const items = (block.items ?? []).slice(0, 12).map((item) => ({ label: str(item?.label, 50), value: num(item?.value), caption: str(item?.caption, 60) })).filter((item) => item.label && item.value !== null);
      if (items.length) blocks.push({ type, title: heading, items });
    } else if (type === 'bars') {
      const items = (block.items ?? []).slice(0, 15).map((item) => ({ label: str(item?.label, 40), value: num(item?.value) })).filter((item) => item.label && item.value !== null);
      if (items.length) blocks.push({ type, title: heading, unit: str(block.unit, 10), items });
    } else if (type === 'line') {
      const series = (Array.isArray(block.series) ? block.series : [{ name: heading, points: block.points }]).slice(0, 4).map((line) => ({
        name: str(line?.name, 30),
        points: (line?.points ?? []).slice(0, 60).map((point) => ({ label: str(point?.label, 16), value: num(point?.value) })).filter((point) => point.label && point.value !== null),
      })).filter((line) => line.points.length >= 2);
      if (series.length) blocks.push({ type, title: heading, unit: str(block.unit, 10), series });
    } else if (type === 'table') {
      const columns = (block.columns ?? []).slice(0, 7).map((column) => str(column, 30));
      const rows = (block.rows ?? []).slice(0, MAX_ROWS).map((row) => (Array.isArray(row) ? row : []).slice(0, columns.length).map((cell) => str(cell, 60)));
      if (columns.length && rows.length) blocks.push({ type, title: heading, columns, rows });
    } else if (type === 'note') {
      const words = str(block.text, 300);
      if (words) blocks.push({ type, tone: TONE[block.tone] ? block.tone : 'info', text: words });
    }
  }
  const summary = (Array.isArray(raw.summary) ? raw.summary : String(raw.summary ?? '').split(/\n+/)).map((line) => str(line, 400).replace(/\*\*/g, '')).filter(Boolean).slice(0, 8);
  if (!blocks.length && !summary.length) throw Object.assign(new Error('A report needs figures (blocks) or a summary.'), { code: 'report_empty' });
  return { title, subtitle: str(raw.subtitle, 160), summary, blocks };
}

/* ── the pieces ─────────────────────────────────────────────────── */

function stats(block) {
  const cards = block.items
    .map((item) => {
      const change = item.change === null ? '' : `<div class="chg ${item.change >= 0 ? 'up' : 'down'}">${item.change >= 0 ? '▲' : '▼'} ${esc(fmt(Math.abs(item.change)))}%</div>`;
      const size = item.value.length > 12 ? ' xl' : item.value.length > 9 ? ' l' : '';
      return `<div class="stat"><div class="lbl">${esc(item.label)}</div><div class="val${size}" dir="ltr">${esc(item.value)}</div>${change}</div>`;
    })
    .join('');
  return `<div class="stats n${Math.min(block.items.length, 4)}">${cards}</div>`;
}

function progress(block) {
  return block.items
    .map((item) => {
      const pct = Math.max(0, item.value);
      const tone = pct >= 100 ? TONE.good : pct >= 60 ? BRAND : pct >= 30 ? TONE.warning : TONE.bad;
      return `<div class="prog"><div class="row"><span>${txt(item.label)}</span><b dir="ltr">${esc(fmt(pct))}%</b></div>
        <div class="track"><div class="fill" style="width:${Math.min(pct, 100)}%;background:${tone}"></div></div>
        ${item.caption ? `<div class="cap">${txt(item.caption)}</div>` : ''}</div>`;
    })
    .join('');
}

function bars(block) {
  const max = Math.max(...block.items.map((item) => item.value), 0) || 1;
  return `<div class="bars">${block.items
    .map((item, index) => `<div class="bar"><span class="bl">${esc(item.label)}</span>
      <div class="bt"><div class="bf" style="width:${Math.max(2, (Math.max(0, item.value) / max) * 100)}%;background:${index === 0 ? BRAND : '#6F95FF'}"></div></div>
      <b dir="ltr">${esc(fmt(item.value))}${esc(block.unit)}</b></div>`)
    .join('')}</div>`;
}

/** A line chart drawn as SVG, left to right in time (dates read LTR even in Arabic). */
function line(block) {
  const W = 760;
  const H = 260;
  const pad = { l: 56, r: 16, t: 16, b: 34 };
  const all = block.series.flatMap((s) => s.points.map((p) => p.value));
  let lo = Math.min(...all, 0);
  let hi = Math.max(...all);
  if (hi === lo) hi = lo + 1;
  const labels = block.series[0].points.map((p) => p.label);
  const x = (i, count) => pad.l + (count === 1 ? 0 : (i / (count - 1)) * (W - pad.l - pad.r));
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const v = lo + f * (hi - lo);
      return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="${LINE}"/><text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end" class="ax">${esc(fmt(v))}</text>`;
    })
    .join('');
  const step = Math.ceil(labels.length / 8);
  const ticks = labels
    .map((label, i) => (i % step === 0 || i === labels.length - 1 ? `<text x="${x(i, labels.length)}" y="${H - 10}" text-anchor="middle" class="ax">${esc(label)}</text>` : ''))
    .join('');
  const paths = block.series
    .map((s, si) => {
      const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${x(i, s.points.length).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
      const color = SERIES[si % SERIES.length];
      const area = si === 0 && block.series.length === 1 ? `<path d="${d} L${x(s.points.length - 1, s.points.length)},${y(lo)} L${x(0, s.points.length)},${y(lo)} Z" fill="${color}" opacity="0.08"/>` : '';
      const last = s.points.at(-1);
      return `${area}<path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>
        <circle cx="${x(s.points.length - 1, s.points.length)}" cy="${y(last.value)}" r="5" fill="${color}"/>`;
    })
    .join('');
  const legend = block.series.length > 1 ? `<div class="legend">${block.series.map((s, si) => `<span><i style="background:${SERIES[si % SERIES.length]}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" dir="ltr" role="img">${grid}${ticks}${paths}</svg>${legend}`;
}

function table(block) {
  const head = block.columns.map((c) => `<th>${esc(c)}</th>`).join('');
  const rows = block.rows.map((row) => `<tr>${block.columns.map((_, i) => `<td>${txt(row[i] ?? '')}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

function note(block) {
  return `<div class="note" style="border-inline-start-color:${TONE[block.tone]};background:${TONE[block.tone]}14">${txt(block.text)}</div>`;
}

const DRAW = { stats, progress, bars, line, table, note };

/** The page. `format`: 'png' lays out for a phone screen, 'pdf' for A4. */
export function reportHtml(report, { format = 'png', author = '', generatedAt = new Date(), timeZone = 'Africa/Cairo' } = {}) {
  const when = new Intl.DateTimeFormat('ar-EG', { timeZone, dateStyle: 'long', timeStyle: 'short' }).format(generatedAt);
  const sections = report.blocks
    .map((block) => {
      const inner = DRAW[block.type](block);
      if (block.type === 'note') return inner;
      return `<section>${block.title ? `<h2>${esc(block.title)}</h2>` : ''}${inner}</section>`;
    })
    .join('');
  const width = format === 'pdf' ? '100%' : '880px';
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Almarai:wght@400;700;800&family=Plus+Jakarta+Sans:wght@500;700;800&display=block" rel="stylesheet">
<style>
@page { size: A4; margin: 14mm 12mm; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: ${format === 'pdf' ? '#fff' : PAGE}; }
body { font-family: 'Almarai', 'Plus Jakarta Sans', 'Noto Sans Arabic', sans-serif; color: ${INK}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { width: ${width}; margin: 0 auto; padding: ${format === 'pdf' ? '0' : '28px'}; }
header { background: ${BRAND}; color: #fff; border-radius: 18px; padding: 26px 28px 22px; position: relative; overflow: hidden; }
header .brand { font: 800 15px 'Plus Jakarta Sans', sans-serif; letter-spacing: .2px; opacity: .9; display: flex; align-items: center; gap: 8px; }
header .brand i { width: 10px; height: 10px; border-radius: 3px; background: ${ORANGE}; display: inline-block; }
header h1 { font-size: 28px; font-weight: 800; margin-top: 12px; line-height: 1.35; }
header .sub { font-size: 15px; opacity: .88; margin-top: 6px; }
header .meta { font-size: 12.5px; opacity: .75; margin-top: 14px; }
.summary { background: #fff; border: 1px solid ${LINE}; border-radius: 16px; padding: 18px 22px; margin-top: 16px; }
.summary p { font-size: 15.5px; line-height: 1.9; }
.summary p + p { margin-top: 4px; }
section { background: #fff; border: 1px solid ${LINE}; border-radius: 16px; padding: 18px 20px; margin-top: 14px; break-inside: avoid; }
h2 { font-size: 16px; font-weight: 800; color: ${BRAND_DARK}; margin-bottom: 14px; }
.stats { display: grid; gap: 10px; grid-template-columns: repeat(2, 1fr); }
.stats.n3 { grid-template-columns: repeat(3, 1fr); } .stats.n4 { grid-template-columns: repeat(4, 1fr); }
.stat { background: ${PAGE}; border-radius: 12px; padding: 14px 14px 12px; }
.stat .lbl { font-size: 13px; color: ${MUTED}; }
.stat { min-width: 0; }
.stat .val { font: 800 24px 'Plus Jakarta Sans', 'Almarai', sans-serif; margin-top: 6px; text-align: right; color: ${INK}; overflow-wrap: anywhere; }
.stat .val.l { font-size: 20px; } .stat .val.xl { font-size: 16px; }
.stat .chg { font-size: 12.5px; font-weight: 700; margin-top: 4px; }
.chg.up { color: #1E8F55; } .chg.down { color: #C93A3F; }
.prog + .prog { margin-top: 14px; }
.prog .row { display: flex; justify-content: space-between; font-size: 14.5px; }
.prog .row b { font-family: 'Plus Jakarta Sans', sans-serif; }
.track { height: 10px; background: ${PAGE}; border-radius: 99px; margin-top: 7px; overflow: hidden; }
.fill { height: 100%; border-radius: 99px; }
.cap { font-size: 12.5px; color: ${MUTED}; margin-top: 5px; }
.bars .bar { display: grid; grid-template-columns: 150px 1fr 90px; align-items: center; gap: 12px; font-size: 14px; }
.bars .bar + .bar { margin-top: 10px; }
.bl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bt { height: 14px; background: ${PAGE}; border-radius: 99px; overflow: hidden; }
.bf { height: 100%; border-radius: 99px; }
.bars b { font-family: 'Plus Jakarta Sans', sans-serif; text-align: left; }
.chart { width: 100%; height: auto; display: block; }
.ax { font: 500 11px 'Plus Jakarta Sans', 'Almarai', sans-serif; fill: ${MUTED}; }
.legend { display: flex; gap: 16px; flex-wrap: wrap; font-size: 13px; margin-top: 8px; }
.legend i { width: 12px; height: 12px; border-radius: 3px; display: inline-block; margin-inline-end: 6px; vertical-align: -1px; }
table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
th { text-align: right; background: ${PAGE}; color: ${BRAND_DARK}; font-weight: 800; padding: 10px; }
td { padding: 9px 10px; border-bottom: 1px solid ${LINE}; }
tr { break-inside: avoid; }
.note { border-inline-start: 5px solid; border-radius: 12px; padding: 13px 16px; margin-top: 14px; font-size: 14.5px; line-height: 1.8; break-inside: avoid; }
footer { display: flex; justify-content: space-between; font-size: 12px; color: ${MUTED}; margin-top: 18px; padding: 0 4px; }
footer b { color: ${BRAND}; font-family: 'Plus Jakarta Sans', sans-serif; }
</style></head>
<body><div class="page">
<header><div class="brand"><i></i>Engosoft · مساعد</div><h1>${txt(report.title)}</h1>${report.subtitle ? `<div class="sub">${txt(report.subtitle)}</div>` : ''}<div class="meta">${esc(when)}${author ? ` · لـ ${esc(author)}` : ''}</div></header>
${report.summary.length ? `<div class="summary">${report.summary.map((p) => `<p>${txt(p)}</p>`).join('')}</div>` : ''}
${sections}
<footer><span>الأرقام من أنظمة الشركة وقت التجهيز</span><b>Qodo</b></footer>
</div></body></html>`;
}

/* ── printing ───────────────────────────────────────────────────── */

export function rendererConfig(env = process.env) {
  const url = String(env.GOTENBERG_URL || '').trim().replace(/\/+$/, '');
  return { url, enabled: Boolean(url) };
}

/** HTML → PNG or PDF bytes, through Gotenberg. */
export async function renderFile(html, format, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const { url, enabled } = rendererConfig(env);
  if (!enabled) throw Object.assign(new Error('Report files are not set up on this server (GOTENBERG_URL).'), { code: 'renderer_unavailable' });
  const form = new FormData();
  form.append('files', new Blob([html], { type: 'text/html' }), 'index.html');
  // Wait for the Arabic font before printing, or letters come out in a fallback face.
  form.append('waitForExpression', "document.fonts.status === 'loaded'");
  let route;
  if (format === 'pdf') {
    route = '/forms/chromium/convert/html';
    form.append('preferCssPageSize', 'true');
    form.append('printBackground', 'true');
  } else {
    route = '/forms/chromium/screenshot/html';
    form.append('width', '880');
    form.append('height', '600');
    form.append('format', 'png');
  }
  const headers = env.GOTENBERG_USERNAME ? { authorization: `Basic ${Buffer.from(`${env.GOTENBERG_USERNAME}:${env.GOTENBERG_PASSWORD ?? ''}`).toString('base64')}` } : {};
  const response = await fetchImpl(`${url}${route}`, { method: 'POST', body: form, headers, signal: AbortSignal.timeout(RENDER_TIMEOUT_MS) });
  if (!response.ok) throw Object.assign(new Error(`The report printer answered HTTP ${response.status}.`), { code: 'renderer_failed' });
  return Buffer.from(await response.arrayBuffer());
}

const fileName = (title, format) => `${title.replace(/[\\/:*?"<>|\n]+/g, ' ').trim().slice(0, 60) || 'report'}.${format}`;

/** The agent's tool. The file joins the reply through ctx.outbox. */
export function reportFileTools() {
  return [
    {
      name: 'make_report_file',
      title: 'Report as an image or PDF',
      description:
        'Turns a report into a file sent with your reply: a picture (png — default, easy to read on the phone and to share) or a PDF (pdf — to print, forward or keep). ' +
        'Use it when they ask for «صورة», «PNG», «PDF», «ملف», «تقرير أبعته/أطبعه», or a scheduled report asked for as a file. First get the figures with your other tools; pass only figures they returned, exactly. ' +
        'Values as people read them: money to 2 decimals with thousands separators («$12,649.50»), percentages to 1 decimal. After it returns attached: true, answer in one or two lines (the headline and «قراءتي») — the file carries the rest; no visual block in the text then.',
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: ['png', 'pdf'] },
          title: { type: 'string', description: 'e.g. «تقرير المبيعات — ١٣ ديسمبر»' },
          subtitle: { type: 'string', description: 'The period and scope, e.g. «من ١ إلى ١٣ ديسمبر · كل الوحدات»' },
          summary: { type: 'array', items: { type: 'string' }, description: '1–4 short lines: the answer first, then «قراءتي».' },
          blocks: {
            type: 'array',
            description:
              'In order. stats {items:[{label,value (text with currency or %),change? (% vs previous)}]}; progress {title,items:[{label,value (0–100+),caption?}]}; ' +
              'bars {title,unit?,items:[{label,value}]} largest first; line {title,unit?,series:[{name,points:[{label (date),value}]}]} oldest first; ' +
              'table {title,columns:[…],rows:[[…]]}; note {tone: good|warning|bad|info, text}.',
            items: { type: 'object' },
          },
        },
        required: ['title'],
      },
      async run(args, ctx) {
        let report;
        try {
          report = cleanReport(args);
        } catch (error) {
          return { attached: false, error: error.message };
        }
        const format = args.format === 'pdf' ? 'pdf' : 'png';
        try {
          const bytes = await renderFile(reportHtml(report, { format, author: ctx.user?.name ?? '' }), format);
          const file = { name: fileName(report.title, format), mime: format === 'pdf' ? 'application/pdf' : 'image/png', bytes };
          if (Array.isArray(ctx.outbox)) ctx.outbox.push(file);
          return { attached: Array.isArray(ctx.outbox), name: file.name, sizeKb: Math.round(bytes.length / 1024) };
        } catch (error) {
          return { attached: false, error: error.message, next: 'Give the report in the chat as text with a visual block instead, and say the file could not be made this time.' };
        }
      },
    },
  ];
}
