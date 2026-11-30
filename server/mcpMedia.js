import { shortMediaUrl } from './mcpShortMedia.js';
/**
 * Present media from data the tool has already authorized. A link can be
 * returned to the client, but only trusted media origins are fetched here.
 */
const MAX_LINKS = 24;
const MAX_INLINE_IMAGES = 3;
const MAX_IMAGE_BYTES = 512 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const IMAGE_CDNS = ['fbcdn.net', 'cdninstagram.com', 'ytimg.com', 'tiktokcdn.com'];
const IMAGE_FIELDS = new Set(['image', 'imageurl', 'thumbnail', 'thumbnailurl', 'picture', 'pictureurl', 'poster', 'posterurl', 'coverimageurl']);
const VIDEO_FIELDS = new Set(['videourl', 'video', 'playbackurl', 'mp4url']);
const POST_FIELDS = new Set(['permalink', 'permalinkurl', 'posturl', 'creativeurl', 'previewurl', 'adpreviewurl', 'watchurl']);
const PULSE_ASSET = /^\/api\/social\/(?:assets|media)\/[\da-f-]{36}$/i;
const PULSE_PREVIEW = /^\/api\/(?:analytics\/thumbnail|radar\/picture|creatives|studio|uploads)\//;
const SECRET_PARAM = /^(?:access[_-]?token|id[_-]?token|refresh[_-]?token|api[_-]?key|authorization|bearer|client[_-]?secret)$/i;

function mediaUrl(value, origin) {
  if (typeof value !== 'string' || value.length > 4000) return null;
  try {
    const absolute = /^https:\/\//i.test(value);
    if (!absolute && !(origin && /^\/(?!\/)/.test(value))) return null;
    const url = new URL(value, origin);
    if (url.protocol !== 'https:' || url.username || url.password || [...url.searchParams.keys()].some((key) => SECRET_PARAM.test(key))) return null;
    if (!absolute && (url.origin !== origin || !(PULSE_ASSET.test(url.pathname) || PULSE_PREVIEW.test(url.pathname)))) return null;
    return url;
  } catch {
    return null;
  }
}

function mediaKind(field, url, item) {
  if (IMAGE_FIELDS.has(field)) return 'image';
  if (VIDEO_FIELDS.has(field)) {
    return /^(?:www\.)?(?:youtube\.com|youtu\.be|instagram\.com|facebook\.com|tiktok\.com)$/.test(url.hostname)
      ? 'post' : 'video';
  }
  if (POST_FIELDS.has(field)) return 'post';
  if (field !== 'url' && field !== 'mediaurl' && field !== 'src') return null;
  const mime = String(item.mimeType ?? item.mime_type ?? '').toLowerCase();
  if (item.type === 'image' || mime.startsWith('image/') || /\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname)) return 'image';
  if (item.type === 'video' || mime.startsWith('video/') || /\.(?:mp4|webm|mov|m3u8)$/i.test(url.pathname)) return 'video';
  return null;
}

function collectMedia(data, pulseOrigin) {
  const links = new Map();
  let truncated = false;
  function walk(value, path, parentName, depth) {
    if (!value || typeof value !== 'object' || depth > 16 || truncated) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, [...path, index], parentName, depth + 1));
      return;
    }
    const title = [value.creativeName, value.adName, value.title, value.name, parentName]
      .find((name) => typeof name === 'string' && name.trim())?.trim().slice(0, 120);
    for (const [key, child] of Object.entries(value)) {
      const childPath = [...path, key];
      if (child && typeof child === 'object') {
        walk(child, childPath, title, depth + 1);
      } else if (typeof child === 'string' && !truncated) {
        const url = mediaUrl(child, pulseOrigin);
        if (!url) continue;
        const kind = mediaKind(key.toLowerCase().replace(/[_-]/g, ''), url, value);
        if (!kind || links.has(url.href)) continue;
        if (links.size === MAX_LINKS) {
          truncated = true;
          break;
        }
        const signed = url.origin === pulseOrigin && url.pathname.startsWith('/api/social/media/') && PULSE_ASSET.test(url.pathname) && url.searchParams.has('signature') && url.searchParams.has('expires');
        links.set(url.href, {
          kind,
          url: url.href,
          name: title || key,
          field: childPath.join('.'),
          ...(signed ? { temporary: true } : {}),
          ...(url.origin === pulseOrigin && !signed && (PULSE_ASSET.test(url.pathname) || PULSE_PREVIEW.test(url.pathname)) ? { requiresSignIn: true } : {}),
        });
      }
      if (truncated) break;
    }
  }
  walk(data, [], null, 0);
  return { links: [...links.values()], truncated };
}

function inlineAllowed(link, pulseOrigin) {
  if (link.kind !== 'image') return false;
  const url = new URL(link.url);
  if (url.port) return false;
  return (link.temporary && url.origin === pulseOrigin)
    || IMAGE_CDNS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
}

async function inlineImage(link) {
  try {
    const response = await fetch(link.url, {
      redirect: 'error',
      headers: { accept: 'image/jpeg,image/png,image/webp,image/gif' },
      signal: AbortSignal.timeout(3500),
    });
    const mimeType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!response.ok || !IMAGE_TYPES.has(mimeType) || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
      await response.body?.cancel();
      return null;
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body ?? []) {
      bytes += chunk.length;
      if (bytes > MAX_IMAGE_BYTES) return null;
      chunks.push(chunk);
    }
    if (!bytes) return null;
    return { type: 'image', mimeType, data: Buffer.concat(chunks, bytes).toString('base64') };
  } catch {
    // Expired, oversized and unavailable images still have their source link.
    return null;
  }
}

export async function withMcpMedia(result, { pulseOrigin, allowResourceLinks = true } = {}) {
  if (!result || result.isError || !Array.isArray(result.content)) return result;
  let data = result.structuredContent;
  if (!data) {
    try { data = JSON.parse(result.content.find((item) => item.type === 'text')?.text || 'null'); } catch { return result; }
  }
  if (!data || data.outlineOnly || (Number.isInteger(data.httpStatus) && data.httpStatus >= 300)) return result;
  const { links, truncated } = collectMedia(data, pulseOrigin);
  if (!links.length) return result;

  const images = links.filter((link) => inlineAllowed(link, pulseOrigin)).slice(0, MAX_INLINE_IMAGES);
  const blocks = await Promise.all(images.map(inlineImage));
  // The agent quotes these URLs: long signed CDN links become short redirects (mcpShortMedia.js).
  const shown = links.map((link) => ({ ...link, url: shortMediaUrl(link.url) }));
  const linksBlock = { type: 'text', text: JSON.stringify({ media: shown, ...(truncated ? { moreMedia: 'Read a smaller page or a more specific path for more media.' } : {}) }) };
  const resourceLinks = allowResourceLinks ? shown.filter((link) => !link.requiresSignIn).map((link) => ({
    type: 'resource_link',
    uri: link.url,
    name: link.name,
    description: `${link.kind}: ${link.field}`,
  })) : [];
  return { ...result, content: [...result.content, linksBlock, ...blocks.filter(Boolean), ...resourceLinks] };
}
