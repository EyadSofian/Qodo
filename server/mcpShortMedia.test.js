import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveShortMedia, shortMediaRedirect, shortMediaUrl } from './mcpShortMedia.js';

const longUrl = `https://scontent-sjc6-1.xx.fbcdn.net/v/t15.5256-10/887_n.jpg?${'oe=6B0D6799&oh=00_AQQe1LSo'.repeat(20)}`;
const origin = 'https://qodo.example.test';

test('a long media URL becomes a short link that resolves back to it', () => {
  const short = shortMediaUrl(longUrl, origin);
  assert.match(short, /^https:\/\/qodo\.example\.test\/api\/m\/[A-Za-z0-9_-]{16}$/);
  assert.equal(resolveShortMedia(short.split('/').at(-1)), longUrl);
});

test('short, non-https and missing-origin values are left alone', () => {
  assert.equal(shortMediaUrl('https://i.ytimg.com/vi/x/mqdefault.jpg', origin), 'https://i.ytimg.com/vi/x/mqdefault.jpg');
  assert.equal(shortMediaUrl(`http://${'a'.repeat(200)}`, origin), `http://${'a'.repeat(200)}`);
  assert.equal(shortMediaUrl(longUrl, null), longUrl);
});

test('the redirect sends issued ids to the original and anything else to 404', () => {
  const id = shortMediaUrl(longUrl, origin).split('/').at(-1);
  const res = { headers: {}, set(h, v) { if (typeof h === 'object') Object.assign(this.headers, h); else this.headers[h] = v; return this; }, status(c) { this.code = c; return this; }, send() { return this; }, redirect(c, u) { this.code = c; this.location = u; return this; } };
  shortMediaRedirect({ params: { id } }, res);
  assert.equal(res.code, 302);
  assert.equal(res.location, longUrl);
  const miss = { ...res, code: 0, location: undefined };
  shortMediaRedirect({ params: { id: '../../etc/passwd' } }, miss);
  assert.equal(miss.code, 404);
});
