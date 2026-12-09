/**
 * Rich blocks in Qodo Assistant replies: stat cards, progress bars, a simple
 * bar chart and a coloured note.
 *
 * The agent writes them as a fenced block in its answer:
 *
 *   ```qodo
 *   [{ "type": "stats", "items": [{ "label": "التحصيل", "value": "$12,649", "change": -37.4 }] }]
 *   ```
 *
 * `extractBlocks` takes the fences out of the text and returns only what is
 * valid, clipped to sensible sizes; anything malformed is dropped, so a bad
 * block never breaks a message — the words still arrive. The chat renders the
 * blocks under the first paragraph (the answer), and copies them as text.
 * The figures are the agent's to state; the same rule as for words applies:
 * only numbers its tools returned.
 */

const TONES = ['info', 'good', 'warning', 'bad'];
const FENCE = /```[ \t]*(?:qodo|qodo-blocks|blocks)[ \t]*\n([\s\S]*?)```/gi;

const text = (value, max) => {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
};
const number = (value) => {
  const n = typeof value === 'string' ? Number(value.replace(/[,٬%]/g, '')) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** A bar's "more": a line or two, a meta line, up to five links and four screenshots (https only). Tapping the bar opens it. */
function cleanDetails(details) {
  if (!details || typeof details !== 'object') return null;
  const body = text(details.text, 320);
  const meta = text(details.meta, 90);
  const links = (Array.isArray(details.links) ? details.links : [])
    .slice(0, 5)
    .map((link) => {
      const url = typeof link?.url === 'string' ? link.url.trim().slice(0, 500) : '';
      try {
        if (!url || new URL(url).protocol !== 'https:') return null;
      } catch {
        return null;
      }
      const title = text(link?.title, 80) || new URL(url).hostname;
      return { title, url, ...(text(link?.caption, 40) ? { caption: text(link.caption, 40) } : {}) };
    })
    .filter(Boolean);
  const images = (Array.isArray(details.images) ? details.images : [])
    .slice(0, 4)
    .map((image) => {
      const url = typeof image?.url === 'string' ? image.url.trim().slice(0, 700) : '';
      try {
        if (!url || new URL(url).protocol !== 'https:') return null;
      } catch {
        return null;
      }
      return { url, ...(text(image?.caption, 60) ? { caption: text(image.caption, 60) } : {}) };
    })
    .filter(Boolean);
  return body || meta || links.length || images.length
    ? { ...(body ? { text: body } : {}), ...(meta ? { meta } : {}), ...(links.length ? { links } : {}), ...(images.length ? { images } : {}) }
    : null;
}

function cleanBlock(block) {
  if (!block || typeof block !== 'object') return null;
  const title = text(block.title, 80) || undefined;
  if (block.type === 'stats') {
    const items = (Array.isArray(block.items) ? block.items : [])
      .slice(0, 6)
      .map((item) => {
        const label = text(item?.label, 40);
        const value = text(item?.value, 24);
        if (!label || !value) return null;
        const change = number(item?.change);
        return { label, value, ...(change !== null ? { change: Math.round(change * 10) / 10 } : {}), ...(text(item?.hint, 60) ? { hint: text(item.hint, 60) } : {}) };
      })
      .filter(Boolean);
    return items.length ? { type: 'stats', ...(title ? { title } : {}), items } : null;
  }
  if (block.type === 'progress') {
    const items = (Array.isArray(block.items) ? block.items : [])
      .slice(0, 10)
      .map((item) => {
        const label = text(item?.label, 48);
        const value = number(item?.value);
        if (!label || value === null) return null;
        return { label, value: Math.round(Math.max(0, Math.min(value, 999)) * 10) / 10, ...(text(item?.caption, 48) ? { caption: text(item.caption, 48) } : {}) };
      })
      .filter(Boolean);
    return items.length ? { type: 'progress', ...(title ? { title } : {}), items } : null;
  }
  if (block.type === 'bars') {
    const items = (Array.isArray(block.items) ? block.items : [])
      .slice(0, 12)
      .map((item) => {
        const label = text(item?.label, 40);
        const value = number(item?.value);
        if (!label || value === null || value < 0) return null;
        const details = cleanDetails(item?.details);
        return { label, value, ...(text(item?.display, 24) ? { display: text(item.display, 24) } : {}), ...(details ? { details } : {}) };
      })
      .filter(Boolean);
    const unit = text(block.unit, 12) || undefined;
    return items.length >= 2 ? { type: 'bars', ...(title ? { title } : {}), ...(unit ? { unit } : {}), items } : null;
  }
  if (block.type === 'note') {
    const body = text(block.text, 400);
    if (!body) return null;
    return { type: 'note', tone: TONES.includes(block.tone) ? block.tone : 'info', ...(title ? { title } : {}), text: body };
  }
  return null;
}

/** Takes the ```qodo fences out of an answer: `{ text, blocks }`, at most 6 valid blocks. */
export function extractBlocks(answer) {
  const blocks = [];
  const rest = String(answer ?? '').replace(FENCE, (_match, json) => {
    try {
      const parsed = JSON.parse(json);
      for (const block of Array.isArray(parsed) ? parsed : [parsed]) {
        const clean = cleanBlock(block);
        if (clean && blocks.length < 6) blocks.push(clean);
      }
    } catch {
      // A block that is not JSON is dropped; the words around it stay.
    }
    return '\n';
  });
  return { text: rest.replace(/\n{3,}/g, '\n\n').trim(), blocks };
}

/** Re-checks blocks that arrive from elsewhere (the standalone bridge, stored meta). */
export function cleanBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : []).map(cleanBlock).filter(Boolean).slice(0, 6);
}

/** The blocks as plain lines, for copying a reply and for clients that cannot draw them. */
export function blocksAsText(blocks) {
  const lines = [];
  for (const block of cleanBlocks(blocks)) {
    if (block.title) lines.push(block.title);
    if (block.type === 'stats') for (const item of block.items) lines.push(`• ${item.label}: ${item.value}${item.change !== undefined ? ` (${item.change > 0 ? '+' : ''}${item.change}%)` : ''}`);
    if (block.type === 'progress') for (const item of block.items) lines.push(`• ${item.label}: ${item.value}%${item.caption ? ` — ${item.caption}` : ''}`);
    if (block.type === 'bars') for (const item of block.items) lines.push(`• ${item.label}: ${item.display ?? item.value}${block.unit && !item.display ? ` ${block.unit}` : ''}`);
    if (block.type === 'note') lines.push(block.text);
    lines.push('');
  }
  return lines.join('\n').trim();
}
