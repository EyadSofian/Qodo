/**
 * Report videos: a set report (../fixedReports) as a short vertical video —
 * the owner's ask (2026-12-15): «the pictures are weak, send a video like
 * this one», for every report, «in different colours and shapes, not routine»,
 * and «every figure must be right».
 *
 * The video is drawn from the very pages the pictures are printed from, so a
 * figure in the video is the figure in the picture — nothing is computed or
 * worded twice, and no model is involved. Each block becomes a scene:
 *
 *   stats    counters (a hero number, a grid, or a stacked list)
 *   progress bars or rings that fill to each percent
 *   bars     horizontal or vertical bars that grow
 *   line     a line that draws itself
 *   table    rows that enter one by one (wide tables split in two)
 *   note     warnings as alert cards; «الأساس…» notes go to the closing scene
 *   summary  «قراءتي» lines as reading cards
 *
 * Variety: the theme (four brand palettes), the entrance motion and each
 * block's layout are picked from the report and the day, so tomorrow's video
 * does not look like today's, while a given report on a given day is always
 * the same video.
 *
 * `videoHtml(pages, options)` → a self-contained page with `window.render(t)`
 * and `window.TOTAL`; ./render.js turns it into an MP4.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME } from './runtime.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/* ── brand palettes (Engosoft: Brand Blue, Dark Blue, Orange as accent) ── */

export const THEMES = {
  midnight: { name: 'midnight', bg: '#050B33', bg2: '#0A1A6B', ink: '#FFFFFF', muted: '#A9B4E8', faint: '#6F7DC4', card: 'rgba(16,30,110,.55)', line: '#1E2D80', accent: '#3D7BFF', alt: '#FF6600', hot: '#FF6600', good: '#32B771', bad: '#E5484D', warn: '#FFC53D', track: '#16246B', dark: true },
  royal: { name: 'royal', bg: '#0035D6', bg2: '#001BB7', ink: '#FFFFFF', muted: '#D2DCFF', faint: '#9DB2FF', card: 'rgba(255,255,255,.12)', line: 'rgba(255,255,255,.22)', accent: '#FFFFFF', alt: '#FFB27A', hot: '#FF6600', good: '#5FE0A0', bad: '#FF8A8E', warn: '#FFD66B', track: 'rgba(255,255,255,.18)', dark: true },
  paper: { name: 'paper', bg: '#F2F5FA', bg2: '#DCE5F7', ink: '#0B1640', muted: '#4A5A86', faint: '#8A97BD', card: '#FFFFFF', line: '#D5DDEE', accent: '#0046FF', alt: '#E25A00', hot: '#E25A00', good: '#1F9A5B', bad: '#D63A40', warn: '#C78A00', track: '#E3E9F5', dark: false },
  ember: { name: 'ember', bg: '#121420', bg2: '#2A1606', ink: '#FFFFFF', muted: '#C9C3BC', faint: '#8C857E', card: 'rgba(255,255,255,.06)', line: 'rgba(255,255,255,.12)', accent: '#FF6600', alt: '#5B8CFF', hot: '#FF8A3D', good: '#32B771', bad: '#E5484D', warn: '#FFC53D', track: 'rgba(255,255,255,.10)', dark: true },
};
const THEME_ORDER = ['midnight', 'royal', 'paper', 'ember'];
const MOTIONS = ['up', 'side', 'zoom'];

/** A number 0…1 from a key, the same for the same key. */
function unit(key) {
  return crypto.createHash('sha256').update(String(key)).digest().readUInt32BE(0) / 2 ** 32;
}

/**
 * The look of one report on one day. The palette turns with the day, and
 * `slot` (the report's place in the day's set) moves each report to its own
 * palette, so the reports of one morning never share colours. `theme` may be forced.
 */
export function lookFor(seed, theme = null, { day = seed, slot = 0 } = {}) {
  const pick = (list, salt) => list[Math.floor(unit(`${seed}:${salt}`) * list.length)];
  const palette = THEME_ORDER[(Math.floor(unit(`${day}:theme`) * THEME_ORDER.length) + slot) % THEME_ORDER.length];
  return {
    theme: THEMES[theme] ?? THEMES[palette],
    motion: pick(MOTIONS, 'motion'),
    stats: pick(['hero', 'grid', 'stack'], 'stats'),
    progress: pick(['bars', 'rings'], 'progress'),
    bars: pick(['rows', 'columns'], 'bars'),
    seed,
  };
}

/* ── text ─────────────────────────────────────────────────────────── */

const esc = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Figures, times and Latin names sit left-to-right inside Arabic: «$3,188», «22.8%», «09:03», «PMP». */
const LTR = /(\d{1,2}:\d{2}|[$€£]?[+-]?\d[\d,]*(?:\.\d+)?(?:\s?[%×])?|[A-Za-z][A-Za-z0-9 .&'’-]*[A-Za-z0-9]|[A-Za-z])/;
const t = (value) =>
  String(value ?? '')
    .split(LTR)
    .map((part, index) => (index % 2 ? `<bdi dir="ltr">${esc(part)}</bdi>` : esc(part)))
    .join('');
const bold = (value) => t(value).replace(/\*\*([^*]+?)\*\*/g, '<b>$1</b>');

/**
 * «$3,188» → { pre: '$', num: 3188, dec: 0, suf: '' } so it can count up and
 * still read exactly as printed; null when the value is not one number.
 */
export function countable(value) {
  const match = /^([^\d+-]*?)([+-]?\d[\d,]*(?:\.(\d+))?)([^\d]*)$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const num = Number(match[2].replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  return { pre: match[1], num, dec: match[3] ? match[3].length : 0, suf: match[4], grouped: match[2].includes(',') || Math.abs(num) < 1000 };
}

/** A printed value that counts up, ending exactly as printed. */
function counter(value, at) {
  const parts = countable(value);
  if (!parts || !parts.grouped) return `<bdi dir="ltr">${esc(value)}</bdi>`;
  return `<bdi dir="ltr">${esc(parts.pre)}<span data-count="${parts.num}" data-dec="${parts.dec}" data-at="${at}"></span>${esc(parts.suf)}</bdi>`;
}

/* ── scenes ───────────────────────────────────────────────────────── */

const MAX_ROWS = 6;
const MAX_BARS = 8;

/** One scene: a header (kicker + title) and a body, `dur` seconds. */
const scene = (dur, kicker, title, body, extra = '') => ({ dur, html: `${kicker || title ? `<header>${kicker ? `<div class="kicker in" data-in="0">${t(kicker)}</div>` : ''}${title ? `<h2 class="in" data-in=".1">${t(title)}</h2>` : ''}</header>` : ''}<div class="body">${body}</div>${extra}` });

function statsScene(block, look, kicker) {
  const items = block.items.slice(0, 6);
  const fx = look.motion;
  if (look.stats === 'hero' && items.length >= 2) {
    const [first, ...rest] = items;
    return scene(Math.min(4.5 + rest.length * 0.7, 8), kicker, block.title || '', `
      <div class="hero in" data-in=".3" data-fx="zoom"><div class="hero-num">${counter(first.value, 0.4)}</div><div class="hero-label">${t(first.label)}</div>${first.change !== null && first.change !== undefined ? `<div class="chg ${first.change < 0 ? 'down' : 'up'}"><bdi dir="ltr">${first.change > 0 ? '▲' : '▼'} ${Math.abs(first.change)}%</bdi></div>` : ''}</div>
      <div class="grid2">${rest.map((item, i) => `<div class="card in" data-in="${1.6 + i * 0.35}" data-fx="${fx}"><div class="v">${counter(item.value, 1.7 + i * 0.35)}</div><div class="l">${t(item.label)}</div></div>`).join('')}</div>`);
  }
  if (look.stats === 'stack') {
    return scene(Math.min(4 + items.length * 0.6, 7.5), kicker, block.title || '', `
      <div class="stack">${items.map((item, i) => `<div class="card row-card in" data-in="${0.4 + i * 0.4}" data-fx="side"><div class="l">${t(item.label)}</div><div class="v">${counter(item.value, 0.5 + i * 0.4)}</div></div>`).join('')}</div>`);
  }
  return scene(Math.min(4 + items.length * 0.6, 7.5), kicker, block.title || '', `
    <div class="grid2">${items.map((item, i) => `<div class="card in" data-in="${0.4 + i * 0.3}" data-fx="${fx}"><div class="v big">${counter(item.value, 0.5 + i * 0.3)}</div><div class="l">${t(item.label)}</div></div>`).join('')}</div>`);
}

function progressScenes(block, look, kicker) {
  const out = [];
  for (let i = 0; i < block.items.length; i += 6) {
    const items = block.items.slice(i, i + 6);
    const tone = (value) => (value >= 80 ? 'good' : value >= 45 ? 'accent' : value >= 25 ? 'warn' : 'bad');
    if (look.progress === 'rings' && items.length <= 4) {
      out.push(scene(Math.min(4.5 + items.length * 0.7, 7.5), kicker, block.title || '', `
        <div class="rings">${items.map((item, j) => {
          const c = 2 * Math.PI * 70;
          return `<div class="ring in" data-in="${0.4 + j * 0.35}" data-fx="zoom">
            <svg viewBox="0 0 170 170"><circle cx="85" cy="85" r="70" class="ring-track"/><circle cx="85" cy="85" r="70" class="ring-fill ${tone(item.value)}" stroke-dasharray="${c}" stroke-dashoffset="${c}" data-ring="${Math.max(item.value, 0)}" data-c="${c}" data-at="${0.6 + j * 0.35}"/></svg>
            <div class="ring-num">${counter(`${item.value}%`, 0.6 + j * 0.35)}</div>
            <div class="l">${t(item.label)}</div>${item.caption ? `<div class="cap">${t(item.caption)}</div>` : ''}</div>`;
        }).join('')}</div>`));
      continue;
    }
    out.push(scene(Math.min(4 + items.length * 0.6, 7.5), kicker, block.title || '', `
      <div class="plist">${items.map((item, j) => `<div class="prow in" data-in="${0.35 + j * 0.3}" data-fx="${look.motion}">
        <div class="ptop"><span class="l">${t(item.label)}</span><span class="pv ${tone(item.value)}">${counter(`${item.value}%`, 0.5 + j * 0.3)}</span></div>
        <div class="track"><div class="fill ${tone(item.value)}" data-w="${Math.min(Math.max(item.value, 0), 100)}" data-at="${0.5 + j * 0.3}"></div></div>
        ${item.caption ? `<div class="cap">${t(item.caption)}</div>` : ''}</div>`).join('')}</div>`));
  }
  return out;
}

function barsScene(block, look, kicker) {
  const items = block.items.slice(0, MAX_BARS);
  const max = Math.max(...items.map((item) => Math.abs(item.value)), 1);
  const show = (value) => `${block.unit === '$' ? '$' : ''}${Number(value).toLocaleString('en-US', { maximumFractionDigits: 1 })}${block.unit && block.unit !== '$' ? ` ${block.unit}` : ''}`;
  if (look.bars === 'columns' && items.length <= 6) {
    return scene(Math.min(4.5 + items.length * 0.5, 7.5), kicker, block.title || '', `
      <div class="cols">${items.map((item, i) => `<div class="col in" data-in="${0.3 + i * 0.2}" data-fx="fade"><div class="col-v">${counter(show(item.value), 0.6 + i * 0.2)}</div><div class="col-track"><div class="col-fill ${i === 0 ? 'hot' : ''}" data-h="${(Math.abs(item.value) / max) * 100}" data-at="${0.5 + i * 0.2}"></div></div><div class="col-l">${t(item.label)}</div></div>`).join('')}</div>`);
  }
  return scene(Math.min(4 + items.length * 0.5, 7.5), kicker, block.title || '', `
    <div class="hbars">${items.map((item, i) => `<div class="hbar in" data-in="${0.3 + i * 0.22}" data-fx="side"><span class="hl">${t(item.label)}</span><div class="track"><div class="fill ${i === 0 ? 'hot' : 'accent'}" data-w="${(Math.abs(item.value) / max) * 100}" data-at="${0.5 + i * 0.22}"></div></div><span class="hv">${counter(show(item.value), 0.5 + i * 0.22)}</span></div>`).join('')}</div>`);
}

function lineScene(block, look, kicker) {
  const W = 620;
  const H = 520;
  const pad = { l: 70, r: 20, t: 30, b: 48 };
  const series = block.series.slice(0, 3);
  const all = series.flatMap((line) => line.points.map((point) => point.value));
  const max = Math.max(...all, 1) * 1.08;
  const min = Math.min(0, ...all);
  const length = Math.max(...series.map((line) => line.points.length));
  const x = (i) => pad.l + (i / Math.max(length - 1, 1)) * (W - pad.l - pad.r);
  const y = (v) => H - pad.b - ((v - min) / (max - min)) * (H - pad.t - pad.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + f * (max - min));
  const short = (v) => (Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : String(Math.round(v)));
  const tones = ['accent', 'alt', 'muted'];
  const labelsEvery = Math.ceil(length / 7);
  const svg = `<svg viewBox="0 0 ${W} ${H}" class="chart in" data-in=".3" data-fx="fade">
    ${ticks.map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${pad.l - 10}" y="${y(v) + 6}" class="axis" text-anchor="end">${esc(short(v))}</text>`).join('')}
    ${series[0].points.map((point, i) => ((i % labelsEvery === 0 && length - 1 - i >= labelsEvery) || i === length - 1 ? `<text x="${x(i)}" y="${H - 14}" class="axis" text-anchor="middle">${esc(point.label)}</text>` : '')).join('')}
    ${series.map((line, s) => `<polyline points="${line.points.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')}" class="curve ${tones[s]}" data-draw="1" data-at="${0.7 + s * 0.6}"/>`).join('')}
    ${series.map((line, s) => { const last = line.points.length - 1; return `<circle cx="${x(last)}" cy="${y(line.points[last].value)}" r="9" class="dot ${tones[s]}" data-show="${3.2 + s * 0.6}" style="opacity:0"/>`; }).join('')}
  </svg>`;
  const legend = series.length > 1 ? `<div class="legend in" data-in="1">${series.map((line, s) => `<span class="lg ${tones[s]}"><i></i>${t(line.name)}</span>`).join('')}</div>` : '';
  const last = series[0].points.at(-1);
  return scene(8, kicker, block.title || '', `${legend}${svg}<div class="line-end in" data-in="3.4">${t(series[0].name || '')} <b>${counter(Number(last.value).toLocaleString('en-US'), 3.4)}</b>${block.unit ? ` ${t(block.unit)}` : ''}</div>`);
}

function tableScenes(block, look, kicker) {
  const columns = block.columns;
  // «الأعلى | التحصيل | أوردرات | الأقل | التحصيل | أوردرات»: two tables side by side → two scenes.
  if (columns.length === 6 && columns[1] === columns[4] && columns[2] === columns[5]) {
    const left = { ...block, columns: columns.slice(0, 3), rows: block.rows.map((row) => row.slice(0, 3)).filter((row) => row[0]) };
    const right = { ...block, columns: columns.slice(3), rows: block.rows.map((row) => row.slice(3)).filter((row) => row[0]) };
    return [...tableScenes({ ...left, title: `${block.title}` }, look, columns[0]), ...tableScenes({ ...right, title: `${block.title}` }, look, columns[3])];
  }
  const out = [];
  // Long lists in even scenes of up to 7 rows, so no row (a totals row) is left alone.
  const per = block.rows.length <= MAX_ROWS ? MAX_ROWS : Math.ceil(block.rows.length / Math.ceil(block.rows.length / 7));
  const numbered = columns[0] === '#';
  const layout = numbered ? `.45fr 1.7fr 1.3fr repeat(${columns.length - 3},1fr)` : `1.9fr repeat(${columns.length - 1},1fr)`;
  for (let i = 0; i < block.rows.length; i += per) {
    const rows = block.rows.slice(i, i + per);
    const wide = columns.length > 4;
    out.push(scene(Math.min(3.8 + rows.length * 0.6, 8), kicker, block.title || '', `
      <div class="table ${wide ? 'wide' : ''}" style="--cols:${columns.length};--layout:${layout}">
        <div class="tr th in" data-in=".3">${columns.map((column) => `<div>${t(column)}</div>`).join('')}</div>
        ${rows.map((row, j) => `<div class="tr in" data-in="${0.6 + j * 0.35}" data-fx="${look.motion === 'zoom' ? 'side' : look.motion}">${row.map((cell, k) => `<div class="${k === 0 ? 'first' : ''} ${/^▲/.test(cell) ? 'up' : /^▼/.test(cell) ? 'down' : ''}">${t(cell)}</div>`).join('')}</div>`).join('')}
      </div>`));
  }
  return out;
}

const alertScene = (block, kicker) =>
  scene(4.8, kicker, '', `<div class="alert ${block.tone} in" data-in=".3" data-fx="zoom"><div class="alert-mark">${block.tone === 'bad' ? '!' : block.tone === 'good' ? '✓' : '•'}</div><div>${t(block.text)}</div></div>`);

/** The «قراءتي» lines, one scene each. */
function readingScenes(lines, look) {
  const out = [];
  // The other summary lines say in words what the scenes already show in figures; «قراءتي» is the reading.
  const reading = lines.filter((line) => /^قراءتي/.test(line));
  for (const line of reading) {
    const words = line.replace(/^قراءتي:\s*/, '');
    out.push(scene(Math.min(5.5 + words.length / 50, 9), 'قراءتي', 'نعمل إيه', `<div class="card say big-say in" data-in=".4" data-fx="zoom">${bold(words)}</div>`));
  }
  return out;
}

/** Everything one page says, as scenes, in reading order. */
function pageScenes(page, look, { index, total }) {
  const scenes = [];
  const kicker = total > 1 ? `${page.title}` : '';
  const basis = [];
  for (const block of page.blocks) {
    if (block.type === 'stats') scenes.push(statsScene(block, look, kicker));
    else if (block.type === 'progress') scenes.push(...progressScenes(block, look, kicker));
    else if (block.type === 'bars') scenes.push(barsScene(block, look, kicker));
    else if (block.type === 'line') scenes.push(lineScene(block, look, kicker));
    else if (block.type === 'table') scenes.push(...tableScenes(block, look, kicker));
    else if (block.type === 'note') {
      // How the figures are defined goes to the end; a warning is said where it stands.
      if (/^(الأساس|كل فترة|الهدف اليومي)/.test(block.text) || block.tone === 'info') basis.push(block.text);
      else scenes.push(alertScene(block, kicker));
    }
  }
  scenes.push(...readingScenes(page.summary ?? [], look));
  return { scenes, basis, index };
}

/* ── story scenes (a report that tells itself scene by scene) ─────── */

/**
 * A report may hand over a `story` instead of being read block by block — the
 * owner's marketing reference (2026-12-16): each scene says one thing in
 * words, shows this period's figure big and last period's under it, and ends
 * on a short reading; then the cases that need someone, what to do, and what
 * to keep in mind before comparing. The figures are the report's own, already
 * written; nothing is computed here.
 *
 *   compare  { kicker, title, tone, accent?, current: { value, label }, previous?: { value, label, tone? }, note: [{ text, tone?, strong? }] }
 *   courses  { kicker, title, average?, rows: [{ label, leads, rate, rest? }], note }
 *   tiles    { kicker, title, tiles: [{ value, label, tone }], note }
 *   shot     { kicker, title, tone, image (https), caption, chips: [text], lines: [text] }
 *   cards    { kicker, title?, stack?, cards: [{ title, tag?, lines, action?, tone, big?, plain? }] }   one scene per card (stack: all in one)
 */
const TONES = new Set(['good', 'bad', 'warn', 'info', 'muted']);
const tone = (value, fallback = 'info') => (TONES.has(value) ? value : fallback);

function noteHtml(lines, at, edge = 'info') {
  if (!lines?.length) return '';
  return `<div class="insight ${tone(edge)} in" data-in="${at}" data-fx="up">${lines
    .map((line, i) => `<div class="il ${line.strong ? 'strong' : tone(line.tone, 'plain')} in" data-in="${at + 0.25 + i * 0.35}" data-fx="fade">${t(line.text)}</div>`)
    .join('')}</div>`;
}

function compareScene(item) {
  const main = item.accent === 'money' ? 'money' : tone(item.tone, 'good');
  const edge = item.note?.find((line) => line.tone === 'warn' || line.tone === 'bad')?.tone ?? (main === 'bad' ? 'bad' : main === 'money' ? 'warn' : 'good');
  const body = `
    <div class="cmp">
      <div class="cmp-now in" data-in=".35" data-fx="zoom"><div class="cmp-v ${main}">${counter(item.current.value, 0.45)}</div><div class="cmp-l">${t(item.current.label)}</div></div>
      ${item.previous ? `<div class="cmp-prev in" data-in="1.3" data-fx="up"><div class="cmp-v2 ${tone(item.previous.tone, 'plain')}">${counter(item.previous.value, 1.35)}</div><div class="cmp-l">${t(item.previous.label)}</div></div>` : ''}
    </div>
    ${noteHtml(item.note, 2.6, edge)}`;
  const lines = item.note?.length ?? 0;
  return { dur: 5.6 + lines * 0.5, html: `<header class="top"><div class="kicker in" data-in="0">${t(item.kicker)}</div><h2 class="in" data-in=".1">${t(item.title)}</h2></header><div class="story">${body}</div>` };
}

function coursesScene(item) {
  const rows = item.rows.slice(0, 9);
  const max = Math.max(...rows.filter((row) => !row.rest).map((row) => row.leads), 1);
  const avg = Number(item.average) || null;
  const rateTone = (rate) => (rate === null || rate === undefined ? 'muted' : !avg ? 'plain' : rate >= avg * 1.2 ? 'good' : rate >= avg * 0.7 ? 'warn' : 'bad');
  const barTone = (i, row) => (row.rest ? 'muted' : i < 2 ? 'good' : i < rows.length - 3 ? 'info' : 'warn');
  const list = rows
    .map((row, i) => `<div class="crow ${row.rest ? 'rest' : ''} in" data-in="${0.4 + i * 0.22}" data-fx="side">
      <span class="cname">${t(row.label)}</span>
      <div class="ctrack"><div class="cfill ${barTone(i, row)}" data-w="${Math.min((row.leads / max) * 100, 100)}" data-at="${0.55 + i * 0.22}"></div></div>
      <span class="cleads">${counter(Number(row.leads).toLocaleString('en-US'), 0.55 + i * 0.22)}</span>
      <span class="crate ${rateTone(row.rate)}"><bdi dir="ltr">${row.rate === null || row.rate === undefined ? '—' : `${Number(row.rate.toFixed(1))}%`}</bdi></span>
    </div>`)
    .join('');
  const note = item.note?.length
    ? `<div class="cnote in" data-in="${0.8 + rows.length * 0.22}">${item.note.map((line, i) => `<div class="${line.strong ? 'strong' : 'plain'} in" data-in="${1 + rows.length * 0.22 + i * 0.3}" data-fx="fade">${t(line.text)}</div>`).join('')}</div>`
    : '';
  return { dur: Math.min(6 + rows.length * 0.45, 10), html: `<header class="top"><div class="kicker in" data-in="0">${t(item.kicker)}</div><h2 class="in" data-in=".1">${t(item.title)}</h2></header><div class="story courses"><div class="clist">${list}</div>${note}</div>` };
}

/** Several short cards in one scene, one under the other («قبل ما تقارن»). */
function stackScene(item) {
  const cards = item.cards.slice(0, 3);
  const html = cards
    .map((card, i) => `<div class="scard ${tone(card.tone)} plain small in" data-in="${0.4 + i * 1.1}" data-fx="up"><div class="sc-head">${t(card.title)}</div>${(card.lines ?? []).map((line, j) => `<div class="sc-line in" data-in="${0.7 + i * 1.1 + j * 0.25}" data-fx="fade">${t(line)}</div>`).join('')}</div>`)
    .join('');
  return { dur: 5 + cards.length * 1.6, html: `<header class="top"><div class="kicker in" data-in="0">${t(item.kicker)}</div>${item.title ? `<h2 class="in" data-in=".1">${t(item.title)}</h2>` : ''}</header><div class="story stack3">${html}</div>` };
}

function cardScenes(item) {
  if (item.stack) return [stackScene(item)];
  const cards = item.cards.slice(0, 3);
  return cards.map((card, i) => {
    const edge = tone(card.tone);
    const dots = cards.length > 1 ? `<div class="dots">${cards.map((_, j) => `<i class="${j === i ? `on ${edge}` : ''}"></i>`).join('')}</div>` : '';
    const kicker = `${item.kicker}${cards.length > 1 ? ` ${card.plain ? '· ' : ''}${i + 1} من ${cards.length}` : ''}`;
    const title = card.big || !item.title ? (card.plain || !card.big ? card.title : item.title) : item.title;
    const head = card.big ? `<div class="sc-big">${t(card.title)}</div>` : '';
    const tag = card.tag && !card.big ? `<div class="chip ${edge}">${t(card.tag)}</div>` : '';
    const lines = (card.lines ?? []).map((line, j) => `<div class="sc-line ${j === 0 && card.big ? 'lead' : ''} in" data-in="${0.9 + j * 0.35}" data-fx="fade">${t(line)}</div>`).join('');
    const foot = card.action ? `<div class="chip soft ${edge} in" data-in="${1.2 + (card.lines?.length ?? 0) * 0.35}" data-fx="zoom">${t(card.action)}</div>` : card.big && card.tag ? `<div class="chip soft ${edge} in" data-in="${1.2 + (card.lines?.length ?? 0) * 0.35}" data-fx="zoom">${t(card.tag)}</div>` : '';
    const words = [card.title, ...(card.lines ?? [])].join(' ').length;
    return {
      dur: Math.min(4.2 + words / 55, 6),
      html: `<header class="top"><div class="kicker in" data-in="0">${t(kicker)}</div><h2 class="in" data-in=".1">${t(title)}</h2></header>
        <div class="story cards"><div class="scard ${edge} ${card.plain ? 'plain' : ''} in" data-in=".45" data-fx="zoom">${tag}${head}${lines}${foot}</div></div>${dots}`,
    };
  });
}

/** A 2×2 grid of figures, and a short reading under it. */
function tilesScene(item) {
  const tiles = item.tiles.slice(0, 4);
  const grid = tiles.map((tile, i) => `<div class="tile in" data-in="${0.4 + i * 0.3}" data-fx="zoom"><div class="tile-v ${tone(tile.tone, 'plain')}">${counter(tile.value, 0.5 + i * 0.3)}</div><div class="cmp-l">${t(tile.label)}</div></div>`).join('');
  return { dur: 6 + (item.note?.length ?? 0) * 0.6, html: `<header class="top"><div class="kicker in" data-in="0">${t(item.kicker)}</div><h2 class="in" data-in=".1">${t(item.title)}</h2></header><div class="story"><div class="tiles">${grid}</div>${noteHtml(item.note, 2, item.note?.some((line) => line.tone === 'bad') ? 'bad' : 'info')}</div>` };
}

/** A screen (a BiBo screenshot) with what it shows: title, figures as chips, a line or two. */
function shotScene(item) {
  const edge = tone(item.tone);
  const image = item.image && /^https:\/\//.test(item.image)
    ? `<figure class="shot ${edge} in" data-in=".35" data-fx="zoom"><img src="${esc(item.image)}" alt="">${item.caption ? `<figcaption>${t(item.caption)}</figcaption>` : ''}</figure>`
    : `<div class="noshot in" data-in=".35" data-fx="fade">مفيش صورة شاشة للجزء ده</div>`;
  const chips = (item.chips ?? []).map((chip, i) => `<span class="chip ${i === 0 ? edge : ''} in" data-in="${1.1 + i * 0.2}" data-fx="zoom">${t(chip)}</span>`).join('');
  const lines = (item.lines ?? []).map((line, i) => `<div class="sc-line in" data-in="${1.6 + i * 0.35}" data-fx="fade">${t(line)}</div>`).join('');
  return { dur: 6.5, html: `<header class="top"><div class="kicker in" data-in="0">${t(item.kicker)}</div><h2 class="in" data-in=".1">${t(item.title)}</h2></header><div class="story shots">${image}<div class="chips">${chips}</div>${lines ? `<div class="scard ${edge} plain">${lines}</div>` : ''}</div>` };
}

export function storyScenes(story) {
  const out = [];
  for (const item of story?.scenes ?? []) {
    if (item.type === 'tiles') out.push(tilesScene(item));
    else if (item.type === 'shot') out.push(shotScene(item));
    else if (item.type === 'compare') out.push(compareScene(item));
    else if (item.type === 'courses') out.push(coursesScene(item));
    else if (item.type === 'cards') out.push(...cardScenes(item));
  }
  return out;
}

/* ── the page ─────────────────────────────────────────────────────── */

let logoCache = null;
function logo(theme) {
  logoCache ??= {
    white: fs.readFileSync(path.join(here, '../../../public/logo-white.svg')).toString('base64'),
    blue: fs.readFileSync(path.join(here, '../../../public/logo.svg')).toString('base64'),
  };
  return `data:image/svg+xml;base64,${theme.dark ? logoCache.white : logoCache.blue}`;
}

function styles(theme) {
  return `
:root{--bg:${theme.bg};--bg2:${theme.bg2};--ink:${theme.ink};--muted:${theme.muted};--faint:${theme.faint};--card:${theme.card};--line:${theme.line};--accent:${theme.accent};--alt:${theme.alt};--hot:${theme.hot};--good:${theme.good};--bad:${theme.bad};--warn:${theme.warn};--track:${theme.track}}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:720px;height:1280px;overflow:hidden;background:var(--bg)}
body{font-family:'Almarai','Plus Jakarta Sans','Noto Sans Arabic',sans-serif;color:var(--ink);-webkit-font-smoothing:antialiased}
bdi,.v,.hero-num,.pv,.hv,.col-v,.ring-num{font-family:'Plus Jakarta Sans','Almarai',sans-serif;font-feature-settings:'tnum'}
#stage{position:relative;width:720px;height:1280px;overflow:hidden;background:radial-gradient(900px 700px at 90% -10%,var(--bg2),transparent 65%),var(--bg)}
#deco{position:absolute;inset:0;opacity:${theme.dark ? '.10' : '.55'};background-image:${theme.name === 'paper' ? 'radial-gradient(var(--line) 1.5px,transparent 1.5px)' : 'linear-gradient(var(--line) 1px,transparent 1px),linear-gradient(90deg,var(--line) 1px,transparent 1px)'};background-size:${theme.name === 'paper' ? '26px 26px' : '48px 48px'}}
#progress{position:absolute;top:0;right:0;left:0;height:7px;background:var(--hot);transform-origin:right;transform:scaleX(0)}
#foot{position:absolute;bottom:30px;left:48px;right:48px;display:flex;justify-content:space-between;align-items:center;color:var(--faint);font-size:17px}
#foot img{height:28px}
section{position:absolute;inset:0;padding:96px 50px 116px;display:flex;flex-direction:column;opacity:0}
header .kicker{color:var(--muted);font-size:21px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
header h2{font-size:38px;font-weight:800;line-height:1.35;margin-top:8px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.body{flex:1;display:flex;flex-direction:column;justify-content:center;gap:20px}
.in{opacity:0}
.card{background:var(--card);border:1px solid var(--line);border-radius:26px;padding:26px 28px;${theme.dark ? '' : 'box-shadow:0 10px 30px rgba(11,22,64,.08);'}}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:18px}
.card .v{font-size:44px;font-weight:800;line-height:1.1}.card .v.big{font-size:50px}
.card .l{color:var(--muted);font-size:22px;margin-top:10px;line-height:1.4}
.hero{text-align:center;margin-bottom:26px}
.hero-num{font-size:110px;font-weight:800;line-height:1;color:var(--ink)}
.hero-label{color:var(--muted);font-size:28px;margin-top:16px}
.chg{display:inline-block;margin-top:16px;padding:8px 18px;border-radius:999px;font-weight:800;font-size:24px}
.chg.up{background:color-mix(in srgb,var(--good) 18%,transparent);color:var(--good)}.chg.down{background:color-mix(in srgb,var(--bad) 18%,transparent);color:var(--bad)}
.stack{display:flex;flex-direction:column;gap:18px}
.row-card{display:flex;justify-content:space-between;align-items:center;gap:20px;border-right:7px solid var(--accent)}
.row-card .l{margin:0;font-size:25px;color:var(--ink);font-weight:700}.row-card .v{font-size:42px;color:var(--accent)}
.track{height:24px;border-radius:999px;background:var(--track);overflow:hidden}
.fill{height:100%;width:0;border-radius:999px;background:var(--accent)}
.fill.good{background:var(--good)}.fill.bad{background:var(--bad)}.fill.warn{background:var(--warn)}.fill.hot{background:var(--hot)}.fill.accent{background:var(--accent)}
.plist{display:flex;flex-direction:column;gap:26px}
.ptop{display:flex;justify-content:space-between;align-items:baseline;font-size:26px;font-weight:700;margin-bottom:10px}
.pv{font-size:34px;font-weight:800}.pv.good{color:var(--good)}.pv.bad{color:var(--bad)}.pv.warn{color:var(--warn)}.pv.accent{color:var(--accent)}
.cap{color:var(--muted);font-size:20px;margin-top:8px}
.rings{display:grid;grid-template-columns:1fr 1fr;gap:26px 18px}
.ring{position:relative;text-align:center}.ring svg{width:230px;height:230px;transform:rotate(-90deg)}
.ring-track{fill:none;stroke:var(--track);stroke-width:16}.ring-fill{fill:none;stroke:var(--accent);stroke-width:16;stroke-linecap:round}
.ring-fill.good{stroke:var(--good)}.ring-fill.bad{stroke:var(--bad)}.ring-fill.warn{stroke:var(--warn)}
.ring-num{position:absolute;top:82px;left:0;right:0;font-size:40px;font-weight:800}
.ring .l{font-size:23px;font-weight:700;margin-top:6px}.ring .cap{font-size:18px}
.hbars{display:flex;flex-direction:column;gap:26px}
.hbar{display:grid;grid-template-columns:170px 1fr 150px;align-items:center;gap:16px;font-size:25px;font-weight:700}
.hbar .track{height:30px}.hv{text-align:left;font-weight:800}
.cols{display:flex;gap:16px;align-items:flex-end;height:620px}
.col{flex:1;display:flex;flex-direction:column;align-items:center;gap:12px;height:100%}
.col-track{flex:1;width:100%;display:flex;align-items:flex-end;background:var(--track);border-radius:18px;overflow:hidden}
.col-fill{width:100%;height:0;background:var(--accent);border-radius:18px}.col-fill.hot{background:var(--hot)}
.col-v{font-size:22px;font-weight:800}.col-l{font-size:21px;font-weight:700;text-align:center;line-height:1.3;min-height:56px}
.chart{width:620px;height:520px;direction:ltr}
.chart .grid{stroke:var(--line);stroke-width:1}.chart .axis{fill:var(--faint);font-size:17px;font-family:'Plus Jakarta Sans',sans-serif}
.curve{fill:none;stroke-width:6;stroke-linejoin:round;stroke-linecap:round;stroke:var(--accent)}.curve.alt{stroke:var(--alt)}.curve.muted{stroke:var(--faint);stroke-dasharray:4 0}
.dot{fill:var(--accent)}.dot.alt{fill:var(--alt)}.dot.muted{fill:var(--faint)}
.legend{display:flex;gap:26px;flex-wrap:wrap;font-size:22px;font-weight:700}.lg i{display:inline-block;width:26px;height:8px;border-radius:4px;margin-left:10px;background:var(--accent);vertical-align:middle}.lg.alt i{background:var(--alt)}.lg.muted i{background:var(--faint)}
.line-end{font-size:30px;font-weight:700;color:var(--muted)}.line-end b{color:var(--ink);font-size:40px}
.table{display:flex;flex-direction:column;gap:12px}
.tr{display:grid;grid-template-columns:var(--layout);gap:12px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px 20px;font-size:23px;font-weight:700}
.table.wide .tr{font-size:19px;padding:14px 12px;gap:8px}
.tr.th{background:transparent;border:0;color:var(--muted);font-size:19px;padding:0 20px}
.tr .first{font-weight:800}.tr .up{color:var(--good)}.tr .down{color:var(--bad)}
.alert{display:flex;gap:22px;align-items:flex-start;font-size:30px;font-weight:700;line-height:1.55;padding:34px;border-radius:28px;background:var(--card);border:2px solid var(--warn)}
.alert.bad{border-color:var(--bad)}.alert.good{border-color:var(--good)}
.alert-mark{flex:none;width:58px;height:58px;border-radius:50%;display:grid;place-items:center;font-size:34px;font-weight:800;background:var(--warn);color:#0B1640}
.alert.bad .alert-mark{background:var(--bad);color:#fff}.alert.good .alert-mark{background:var(--good);color:#fff}
.say{font-size:27px;line-height:1.65;font-weight:700;border-right:7px solid var(--accent)}
.say b{color:var(--hot)}
.big-say{font-size:34px;line-height:1.6;border-right-color:var(--hot)}
.intro{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center}
.intro img{height:78px;margin-bottom:40px}
.intro .k{color:var(--muted);font-size:24px;font-weight:700}
.intro h1{font-size:68px;font-weight:800;line-height:1.25;margin-top:14px}
.intro .s{color:var(--muted);font-size:25px;margin-top:16px;line-height:1.6;max-width:600px}
.intro .chip{margin-top:38px;padding:14px 30px;border-radius:999px;font-size:28px;font-weight:800;background:color-mix(in srgb,var(--hot) 20%,transparent);color:var(--hot)}
.outro{flex:1;display:flex;flex-direction:column;justify-content:center;text-align:center;gap:18px}
.outro h3{font-size:42px;font-weight:800}.outro p{color:var(--muted);font-size:22px;line-height:1.7}
header.top .kicker{font-size:22px}header.top h2{font-size:44px}
.story{flex:1;display:flex;flex-direction:column;gap:34px;padding-top:34px}
.cmp{display:flex;flex-direction:column;align-items:center;gap:30px;text-align:center;padding-top:20px}
.cmp-v{font-size:132px;font-weight:800;line-height:1;font-family:'Plus Jakarta Sans','Almarai',sans-serif}
.cmp-v2{font-size:92px;font-weight:800;line-height:1;font-family:'Plus Jakarta Sans','Almarai',sans-serif;color:var(--ink)}
.cmp-l{color:var(--muted);font-size:25px;margin-top:12px}
.good{color:var(--good)}.bad{color:var(--bad)}.warn{color:var(--warn)}.info{color:var(--accent)}.money{color:var(--hot)}.muted{color:var(--faint)}.plain{color:var(--ink)}
.cmp-v2.plain{color:var(--ink)}
.scard.good,.scard.bad,.scard.warn,.scard.info,.insight.good,.insight.bad,.insight.warn,.insight.info{color:var(--ink)}
.insight{margin-top:auto;margin-bottom:40px;background:var(--card);border:1px solid var(--line);border-right:6px solid var(--good);border-radius:22px;padding:26px 30px;display:flex;flex-direction:column;gap:12px;font-size:25px;line-height:1.5}
.insight.bad{border-right-color:var(--bad)}.insight.warn{border-right-color:var(--warn)}.insight.info{border-right-color:var(--accent)}
.insight .strong{font-weight:800;font-size:28px;color:var(--ink)}
.insight .il.muted{color:var(--muted);font-size:23px}
.courses{gap:26px}
.clist{display:flex;flex-direction:column;gap:22px}
.crow.rest{font-size:22px;color:var(--muted)}
.crow{display:grid;grid-template-columns:190px 1fr 82px 92px;align-items:center;gap:16px;font-size:26px;font-weight:800}
.cname{font-family:'Plus Jakarta Sans','Almarai',sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ctrack{height:30px;border-radius:999px;background:var(--track);overflow:hidden;display:flex;justify-content:flex-start}
.cfill{height:100%;width:0;border-radius:999px;background:var(--accent)}
.cfill.good{background:var(--good)}.cfill.warn{background:var(--warn)}.cfill.bad{background:var(--bad)}.cfill.info{background:var(--accent)}.cfill.muted{background:var(--faint)}
.cleads{text-align:left;font-family:'Plus Jakarta Sans',sans-serif}
.crate{text-align:left;font-size:23px;font-family:'Plus Jakarta Sans',sans-serif}
.cnote{margin-top:18px;display:flex;flex-direction:column;gap:10px;font-size:24px;line-height:1.5}.cnote .strong{font-weight:800;font-size:27px}.cnote .plain{color:var(--muted)}
.cards{justify-content:center;padding-bottom:120px}
.scard{background:var(--card);border:1px solid var(--line);border-right:7px solid var(--accent);border-radius:26px;padding:34px 34px;display:flex;flex-direction:column;align-items:flex-start;gap:16px}
.scard.good{border-right-color:var(--good)}.scard.bad{border-right-color:var(--bad)}.scard.warn{border-right-color:var(--warn)}
.scard.plain{border-right-width:6px}
.sc-big{font-size:42px;font-weight:800;line-height:1.35}
.sc-line{font-size:29px;line-height:1.55;font-weight:700}.sc-line.lead{color:var(--muted);font-size:31px}
.scard.plain .sc-line{font-size:27px;font-weight:700}.scard.plain .sc-line+.sc-line{color:var(--muted);font-weight:400}
.chip{display:inline-block;padding:10px 26px;border-radius:999px;font-size:26px;font-weight:800;background:color-mix(in srgb,var(--accent) 20%,transparent);color:var(--accent)}
.chip.good{background:color-mix(in srgb,var(--good) 20%,transparent);color:var(--good)}.chip.bad{background:color-mix(in srgb,var(--bad) 20%,transparent);color:var(--bad)}.chip.warn{background:color-mix(in srgb,var(--warn) 20%,transparent);color:var(--warn)}
.chip.soft{font-size:23px;padding:8px 22px;margin-top:6px}
.dots{position:absolute;bottom:92px;left:0;right:0;display:flex;justify-content:center;gap:12px}
.dots i{width:12px;height:12px;border-radius:50%;background:var(--track)}.dots i.on{background:var(--accent)}.dots i.on.bad{background:var(--bad)}.dots i.on.warn{background:var(--warn)}.dots i.on.good{background:var(--good)}
.stack3{justify-content:center;gap:22px;padding-bottom:110px}
.scard.small{padding:24px 28px;gap:8px}.scard.small .sc-head{font-size:28px;font-weight:800;margin-bottom:4px}.scard.small .sc-line{font-size:22px;font-weight:400;color:var(--muted)}
.tiles{display:grid;grid-template-columns:1fr 1fr;gap:20px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:24px;padding:28px 22px;text-align:center}
.tile-v{font-size:68px;font-weight:800;line-height:1.05;font-family:'Plus Jakarta Sans','Almarai',sans-serif}
.shots{gap:22px;padding-top:26px}
.shot{position:relative;margin:0;border-radius:22px;overflow:hidden;border:3px solid var(--good);background:#000;box-shadow:0 18px 50px rgba(0,0,0,.35)}
.shot.bad{border-color:var(--bad)}.shot.warn{border-color:var(--warn)}.shot.info{border-color:var(--accent)}
.shot img{display:block;width:100%;height:352px;object-fit:cover;object-position:top}
.shot figcaption{position:absolute;bottom:0;left:0;right:0;padding:10px 16px;font-size:19px;color:#fff;background:linear-gradient(transparent,rgba(0,0,0,.75));direction:rtl}
.noshot{height:140px;border-radius:22px;border:2px dashed var(--line);display:grid;place-items:center;color:var(--faint);font-size:22px}
.chips{display:flex;flex-wrap:wrap;gap:10px}.chips .chip{font-size:22px;padding:8px 20px}
.intro .line{margin-top:30px;color:var(--ink);font-size:25px;font-weight:700}`;
}

/**
 * The whole video page for a report's pages.
 * options: { name, subtitle, headline, seed, theme, generatedAt }
 * → { html, total, look, sceneCount }
 */
export function videoHtml(pages, { name = '', subtitle = '', headline = '', seed = 'report', day = null, slot = 0, theme = null, footer = '', story = null } = {}) {
  const look = lookFor(seed, theme, { day: day ?? seed, slot });
  const list = [];
  if (story?.scenes?.length) {
    const intro = story.intro ?? {};
    list.push({
      dur: 5,
      html: `<div class="intro"><img class="in" data-in="0" data-fx="zoom" src="${logo(look.theme)}" alt=""><h1 class="in" data-in=".4">${t(intro.title || name)}</h1>${intro.subtitle ? `<div class="s in" data-in=".7">${t(intro.subtitle)}</div>` : ''}${intro.chip ? `<div class="chip warn in" data-in="1.1" data-fx="zoom" style="margin-top:34px">${t(intro.chip)}</div>` : ''}${intro.line ? `<div class="line in" data-in="1.6">${t(intro.line)}</div>` : ''}</div>`,
    });
    list.push(...storyScenes(story));
    return assemble(list, look, story.footer || footer || name);
  }
  list.push({
    dur: 4.5,
    html: `<div class="intro"><img class="in" data-in="0" data-fx="zoom" src="${logo(look.theme)}" alt=""><div class="k in" data-in=".3">مساعد · Engosoft</div><h1 class="in" data-in=".5">${t(name || pages[0]?.title || 'تقرير')}</h1>${subtitle ? `<div class="s in" data-in=".75">${t(subtitle)}</div>` : ''}${headline ? `<div class="chip in" data-in="1.2" data-fx="zoom">${t(headline)}</div>` : ''}</div>`,
  });
  const basis = [];
  pages.forEach((page, index) => {
    const built = pageScenes(page, look, { index, total: pages.length });
    list.push(...built.scenes);
    basis.push(...built.basis);
  });
  list.push({
    dur: Math.min(5 + basis.length * 1.5, 10),
    html: `<div class="outro"><h3 class="in" data-in="0">قبل ما تقرا الأرقام</h3>${basis.slice(0, 4).map((line, i) => `<p class="in" data-in="${0.4 + i * 0.4}">${t(line)}</p>`).join('')}</div>`,
  });
  return assemble(list, look, footer || name);
}

/** Scenes → the page, with its clock. */
function assemble(list, look, footer) {
  let start = 0;
  const sections = list.map((item) => {
    const html = `<section data-start="${start}" data-dur="${item.dur}">${item.html}</section>`;
    start += item.dur;
    return html;
  });
  const total = Math.round(start * 100) / 100;
  const html = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Almarai:wght@400;700;800&family=Plus+Jakarta+Sans:wght@500;700;800&display=block" rel="stylesheet">
<style>${styles(look.theme)}</style></head>
<body data-total="${total}"><div id="stage"><div id="deco"></div><div id="progress"></div>${sections.join('')}
<div id="foot"><span>${t(footer)}</span><img src="${logo(look.theme)}" alt=""></div></div>
<script>${RUNTIME}</script></body></html>`;
  return { html, total, look: { theme: look.theme.name, motion: look.motion, stats: look.stats, progress: look.progress, bars: look.bars }, sceneCount: list.length };
}
