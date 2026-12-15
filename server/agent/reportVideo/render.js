import http from 'node:http';
import https from 'node:https';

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

const RENDER_TIMEOUT_MS = 20 * 60_000;

/**
 * POST the page and wait for the MP4. Not `fetch`: Node's fetch gives up on a
 * response whose headers take more than five minutes, and the renderer only
 * answers once the whole video is drawn (production, 2026-12-15: a 106 s
 * video took 6¾ minutes and every report after it fell back to pictures).
 */
function post(url, body, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const client = target.protocol === 'https:' ? https : http;
    const request = client.request(target, { method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, bytes: Buffer.concat(chunks) }));
      response.on('error', reject);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`no answer from the video renderer in ${Math.round(timeoutMs / 60000)} minutes`)));
    request.on('error', reject);
    request.end(body);
  });
}

export async function renderVideo(html, { env = process.env, fetchImpl = null, fps = 24, scale = 1, crf = 23 } = {}) {
  const { url, token, enabled } = videoRendererConfig(env);
  if (!enabled) throw Object.assign(new Error('Report videos are not set up on this server (VIDEO_RENDERER_URL).'), { code: 'video_renderer_unavailable' });
  const body = JSON.stringify({ html, fps, scale, crf });
  const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  let status;
  let bytes;
  if (fetchImpl) {
    const response = await fetchImpl(`${url}/render`, { method: 'POST', headers, body });
    status = response.status;
    bytes = Buffer.from(await response.arrayBuffer());
  } else {
    ({ status, bytes } = await post(`${url}/render`, body, headers, RENDER_TIMEOUT_MS));
  }
  if (status < 200 || status >= 300) throw Object.assign(new Error(`The video renderer answered HTTP ${status}: ${bytes.toString('utf8').slice(0, 200)}`), { code: 'video_render_failed' });
  if (bytes.length < 1000 || bytes.subarray(4, 8).toString('latin1') !== 'ftyp') throw Object.assign(new Error('The video renderer sent something that is not an MP4.'), { code: 'video_render_failed' });
  return bytes;
}
