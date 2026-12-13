/**
 * «مساعد» on phones (server/chat/download.js): the download page, the APK
 * link, and the assetlinks.json Android checks before opening full screen.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetLinks, downloadConfig, downloadPage, mountDownloads } from './chat/download.js';

const FP = 'AB:'.repeat(31) + 'CD';

test('assetlinks names the app and its signing key — and is empty until a key is set', () => {
  assert.deepEqual(assetLinks(downloadConfig({})), []);
  const config = downloadConfig({ MOSAED_ANDROID_SHA256: ` ${FP.toLowerCase()} , not-a-fingerprint` });
  assert.deepEqual(assetLinks(config), [
    { relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'com.engosoft.mosaed', sha256_cert_fingerprints: [FP] } },
  ]);
});

test('the APK link is the release by default; only an https override is taken', () => {
  assert.match(downloadConfig({}).apk, /^https:\/\/github\.com\/EyadSofian\/Qodo\/releases\/download\/mosaed-android\/mosaed\.apk$/);
  assert.equal(downloadConfig({ MOSAED_APK_URL: 'https://files.example/m.apk' }).apk, 'https://files.example/m.apk');
  assert.match(downloadConfig({ MOSAED_APK_URL: 'http://files.example/m.apk' }).apk, /github\.com/);
  assert.match(downloadConfig({ MOSAED_APK_URL: 'javascript:alert(1)' }).apk, /github\.com/);
});

test('the routes: page, redirect, assetlinks', () => {
  const routes = new Map();
  const app = { get: (paths, handler) => [paths].flat().forEach((p) => routes.set(p, handler)) };
  mountDownloads(app, { env: { MOSAED_ANDROID_SHA256: FP } });
  const response = () => {
    const out = { headers: {}, setHeader: (k, v) => (out.headers[k.toLowerCase()] = v), type: (t) => ((out.type = t), out), send: (b) => ((out.body = b), out), json: (b) => ((out.body = b), out), redirect: (code, url) => Object.assign(out, { code, url }) };
    return out;
  };
  const links = response();
  routes.get('/.well-known/assetlinks.json')({}, links);
  assert.equal(links.body[0].target.sha256_cert_fingerprints[0], FP);
  const apk = response();
  routes.get('/download/android')({}, apk);
  assert.equal(apk.code, 302);
  const page = response();
  routes.get('/download')({}, page);
  assert.equal(page.type, 'html');
  assert.match(page.headers['content-security-policy'], /script-src 'none'/);
  assert.match(page.body, /<html lang="ar" dir="rtl">/);
  assert.match(page.body, /href="\/download\/android"/);
  assert.match(page.body, /إضافة إلى الشاشة الرئيسية/);
  assert.ok(!/<script/.test(downloadPage()), 'the page runs no script');
});
