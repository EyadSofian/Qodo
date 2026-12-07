/**
 * Guards the Engosoft design system (docs/DESIGN_SYSTEM.md).
 *
 * The workspace's colours all come from "Brand Guidelines for UI-UX", and
 * tailwind.config.js replaces Tailwind's palette with that set. A raw hue
 * class (`bg-violet-500`) would therefore render nothing, and a bespoke hex
 * would bring back a colour the brand doesn't have. These checks fail the
 * test run when either appears in src/, so a regression is caught before it
 * ships rather than spotted on a screen.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../tailwind.config.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(ROOT, 'src');

/** Artwork that keeps its own colours by rule: third-party logos. */
const EXEMPT = new Set(['src/components/GoogleIdentityButton.tsx']);

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(tsx?|css|html)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = sourceFiles(SRC)
  .map((file) => ({ rel: path.relative(ROOT, file).split(path.sep).join('/'), text: fs.readFileSync(file, 'utf8') }))
  .filter((file) => !EXEMPT.has(file.rel));

/** Every literal colour the brand palette defines, as upper-case RRGGBB. */
function paletteHexes() {
  const out = new Set();
  const walk = (value) => {
    if (typeof value === 'string') {
      const match = /^#([0-9a-f]{6})$/i.exec(value);
      if (match) out.add(match[1].toUpperCase());
    } else if (value && typeof value === 'object') {
      Object.values(value).forEach(walk);
    }
  };
  walk(config.theme.colors);
  return out;
}

const PALETTE = paletteHexes();

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

test('the palette is the brand palette', () => {
  const colors = config.theme.colors;
  assert.equal(colors.brand[500], '#0046FF', 'Primary — Brand Blue');
  assert.equal(colors.secondary[700], '#001BB7', 'Secondary — Brand Dark Blue');
  assert.equal(colors.accent[500], '#FF6600', 'Accent — Brand Orange');
  assert.equal(colors.surface.bg, '#F2F5FA', 'Secondary — Soft Blue Gray');
  assert.equal(colors.ink.DEFAULT, '#1A1A1A', 'Neutral — Dark');
  assert.equal(colors.success[500], '#32B771');
  assert.equal(colors.danger[500], '#E5484D');
  assert.equal(colors.warning[500], '#FFC53D');
  assert.equal(colors.info[500], '#0090FF');
  for (const hue of ['slate', 'gray', 'violet', 'teal', 'emerald', 'rose', 'indigo', 'sky', 'amber']) {
    assert.equal(colors[hue], undefined, `Tailwind's ${hue} must not be in the palette`);
  }
});

test('no raw Tailwind hue classes', () => {
  const hue = /(?<![\w-])(?:[a-z0-9-]+:)*(?:bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|from|to|via|fill|stroke|outline|shadow|divide|decoration|placeholder|caret|accent)-(?:slate|gray|zinc|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|navy)(?:-\d{2,3})?(?![\w-])/g;
  const hits = [];
  for (const { rel, text } of files) {
    for (const match of text.matchAll(hue)) hits.push(`${rel}:${lineOf(text, match.index)} ${match[0]}`);
  }
  assert.deepEqual(hits, [], `use design-system tokens (brand, secondary, accent, neutral, success, danger, warning, info):\n${hits.join('\n')}`);
});

test('every literal colour is a brand colour', () => {
  const hits = [];
  const check = (rel, text, index, rgb, raw) => {
    const hex = rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
    if (!PALETTE.has(hex)) hits.push(`${rel}:${lineOf(text, index)} ${raw}`);
  };
  for (const { rel, text } of files) {
    for (const match of text.matchAll(/#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?(?![0-9a-zA-Z_-])/g)) {
      const value = match[1];
      check(rel, text, match.index, [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16)), match[0]);
    }
    for (const match of text.matchAll(/rgba?\(\s*(\d{1,3})\s*[,_ ]\s*(\d{1,3})\s*[,_ ]\s*(\d{1,3})\b/g)) {
      check(rel, text, match.index, [match[1], match[2], match[3]].map(Number), match[0]);
    }
  }
  assert.deepEqual(hits, [], `colours must come from tailwind.config.js (docs/DESIGN_SYSTEM.md):\n${hits.join('\n')}`);
});

test('the type is Plus Jakarta Sans with Almarai', () => {
  assert.equal(config.theme.extend.fontFamily.sans[0], '"Plus Jakarta Sans"');
  assert.equal(config.theme.extend.fontFamily.sans[1], 'Almarai');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /family=Almarai/);
  assert.match(html, /family=Plus\+Jakarta\+Sans/);
});
