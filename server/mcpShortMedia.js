/**
 * Short links for media URLs the workspace MCP hands to an agent.
 *
 * Signed CDN URLs (Meta, TikTok, YouTube previews) run to 300-600 characters. On 2026-11-30 the
 * Wakeel agent wrote several into one reply and each model step took 10-25 s instead of 2. The
 * media list now carries /api/m/<id> (about 60 characters), which redirects to the original. Only
 * URLs this server already returned are stored, keyed by a hash, so the public redirect cannot be
 * pointed anywhere else. Memory only; the signed URLs expire within days anyway.
 */
import { createHash } from 'node:crypto';

const MAX = 20_000;
const links = new Map();

export function shortMediaOrigin() {
  const domain = String(process.env.RAILWAY_PUBLIC_DOMAIN || '').trim();
  return domain ? `https://${domain}` : null;
}

/** Stores a long https URL and returns its short link; anything else comes back unchanged. */
export function shortMediaUrl(url, origin = shortMediaOrigin()) {
  if (!origin || typeof url !== 'string' || !/^https:\/\//i.test(url) || url.length < 120) return url;
  const id = createHash('sha256').update(url).digest('base64url').slice(0, 16);
  if (!links.has(id)) {
    links.set(id, url);
    while (links.size > MAX) links.delete(links.keys().next().value);
  }
  return `${origin}/api/m/${id}`;
}

export function resolveShortMedia(id) {
  return /^[A-Za-z0-9_-]{16}$/.test(String(id)) ? links.get(id) : undefined;
}

/** Express handler: 302 to the original, 404 for an id this server did not issue. */
export function shortMediaRedirect(req, res) {
  const url = resolveShortMedia(req.params.id);
  if (!url) return res.status(404).set('cache-control', 'no-store').send('Not found');
  res.set({ 'cache-control': 'private, max-age=3600', 'referrer-policy': 'no-referrer' });
  return res.redirect(302, url);
}
