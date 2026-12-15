/**
 * ADR-109 pins: what a Wakeelk MCP tool stores about each allowed server tool
 * (name, description, input schema in Wakeelk's JSON Schema subset, and the
 * SHA-256 of the server's own listing). A port of `pinTool` from Wakeelk's
 * packages/agents/src/mcp.ts, so Mosaed's specs can be built here, from the
 * same tool definitions the endpoint lists, without a live credential.
 * `scripts/wakeelk-mosaed.mjs validate` checks the result with Wakeelk's own schema.
 */

import crypto from 'node:crypto';

const TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];
const FORMATS = ['date-time', 'date', 'time', 'email', 'uri'];
const MAX_DEPTH = 8;
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function normalizeNode(raw, depth) {
  if (!isObject(raw)) return {};
  let node = raw;
  if (node.type === undefined) {
    for (const key of ['anyOf', 'oneOf', 'allOf']) {
      const branches = node[key];
      if (Array.isArray(branches)) {
        const branch = branches.find((b) => isObject(b) && b.type !== 'null');
        if (isObject(branch)) node = { ...branch, ...(node.description ? { description: node.description } : {}) };
        break;
      }
    }
  }
  const out = {};
  let types;
  if (typeof node.type === 'string' && TYPES.includes(node.type)) types = [node.type];
  else if (Array.isArray(node.type)) {
    const list = [...new Set(node.type.filter((t) => typeof t === 'string' && TYPES.includes(t)))];
    if (list.length > 0) types = list;
  }
  if (types) out.type = types.length === 1 ? types[0] : types;
  const has = (t) => types?.includes(t) ?? false;
  const description = typeof node.description === 'string' ? node.description : node.title;
  if (typeof description === 'string' && description.trim()) out.description = description.slice(0, 1000);
  if (Array.isArray(node.enum) && node.enum.length > 0) {
    const seen = new Set();
    out.enum = node.enum.filter((v) => {
      const k = JSON.stringify(v);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  const deeper = depth < MAX_DEPTH;
  if (has('object') && isObject(node.properties) && deeper) {
    const properties = {};
    for (const [k, v] of Object.entries(node.properties)) properties[k] = normalizeNode(v, depth + 1);
    out.properties = properties;
    if (Array.isArray(node.required)) {
      const required = [...new Set(node.required.filter((r) => typeof r === 'string' && r in properties))];
      if (required.length > 0) out.required = required;
    }
  }
  if (has('array') && deeper) {
    const items = Array.isArray(node.items) ? node.items[0] : node.items;
    if (isObject(items)) out.items = normalizeNode(items, depth + 1);
  }
  const range = (min, max, ok) => {
    const lo = node[min];
    const hi = node[max];
    const loOk = ok(lo);
    const hiOk = ok(hi);
    if (loOk && hiOk && lo > hi) return;
    if (loOk) out[min] = lo;
    if (hiOk) out[max] = hi;
  };
  if (has('number') || has('integer')) range('minimum', 'maximum', (v) => typeof v === 'number' && Number.isFinite(v));
  if (has('string')) {
    range('minLength', 'maxLength', (v) => Number.isInteger(v) && v >= 0);
    if (typeof node.format === 'string' && FORMATS.includes(node.format)) out.format = node.format;
  }
  return out;
}

export function normalizeInputSchema(raw) {
  const root = isObject(raw) && raw.type === undefined && isObject(raw.properties) ? { ...raw, type: 'object' } : raw;
  if (!isObject(root) || root.type !== 'object') return { type: 'object', properties: {} };
  const schema = normalizeNode(root, 0);
  if (!isObject(schema.properties)) schema.properties = {};
  return schema;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}

/** SHA-256 (hex) of the server's own `{ name, description, inputSchema }`. */
export function toolHash(tool) {
  return crypto.createHash('sha256').update(canonical({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema ?? null })).digest('hex');
}

/** A listed tool as the spec pins it; `describe` rewrites the description the model reads (tool names). */
export function pinTool(tool, describe = (text) => text) {
  return {
    name: tool.name,
    ...(typeof tool.title === 'string' && tool.title.trim() ? { title: tool.title.slice(0, 200) } : {}),
    description: describe(tool.description ?? '').slice(0, 2000),
    inputSchema: normalizeInputSchema(tool.inputSchema),
    hash: toolHash(tool),
  };
}
