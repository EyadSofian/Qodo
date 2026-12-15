/**
 * A report video page (./index.js) → MP4 bytes, through the private renderer
 * service (services/video-renderer on Railway):
 *
 *   VIDEO_RENDERER_URL    http://video-renderer.railway.internal:8080
 *   VIDEO_RENDERER_TOKEN  the same value as RENDER_TOKEN on the renderer
 */

export function videoRendererConfig(env = process.env) {
  const url = String(env.VIDEO_RENDERER_URL || '').trim().replace(/\/+$/, '');
  return { url, token: String(env.VIDEO_RENDERER_TOKEN || ''), enabled: Boolean(url) };
}

/** The report videos switched on, by template id: REPORT_VIDEOS=sales,leads (or "all"). */
export function videoTemplates(env = process.env) {
  const raw = String(env.REPORT_VIDEOS || '').trim();
  if (!raw) return new Set();
  return new Set(raw.split(/[\s,]+/).filter(Boolean));
}

export function wantsVideo(template, env = process.env) {
  const on = videoTemplates(env);
  return videoRendererConfig(env).enabled && (on.has('all') || on.has(template));
}

const RENDER_TIMEOUT_MS = 12 * 60_000;

export async function renderVideo(html, { env = process.env, fetchImpl = globalThis.fetch, fps = 30, scale = 1.5, crf = 25 } = {}) {
  const { url, token, enabled } = videoRendererConfig(env);
  if (!enabled) throw Object.assign(new Error('Report videos are not set up on this server (VIDEO_RENDERER_URL).'), { code: 'video_renderer_unavailable' });
  const response = await fetchImpl(`${url}/render`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ html, fps, scale, crf }),
    signal: AbortSignal.timeout(RENDER_TIMEOUT_MS),
  });
  if (!response.ok) throw Object.assign(new Error(`The video renderer answered HTTP ${response.status}: ${(await response.text().catch(() => '')).slice(0, 200)}`), { code: 'video_render_failed' });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 1000 || bytes.subarray(4, 8).toString('latin1') !== 'ftyp') throw Object.assign(new Error('The video renderer sent something that is not an MP4.'), { code: 'video_render_failed' });
  return bytes;
}
