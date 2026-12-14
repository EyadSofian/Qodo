/**
 * «مساعد» on Telegram (server/telegram.js): a Telegram chat is nobody until
 * its owner links it with a one-time link from Mosaed; then it gets the same
 * Mosaed turn as the app, and Mosaed's own messages (reminders, schedules).
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-telegram-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

const store = await import('./store.js');
const { createTelegram, telegramConfig, toTelegramHtml, answerText, chunks, threadIdFor, LINKS } = await import('./telegram.js');

after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

const sara = { id: 'u-sara', name: 'Sara Adel', email: 'sara@engosoft.test', role: 'member', status: 'active' };
const boss = { id: 'u-boss', name: 'Eyad', email: 'eyad@engosoft.test', role: 'admin', status: 'active' };
await store.create('users', sara);
await store.create('users', boss);

const config = { enabled: true, token: '123:abcdefghijklmnopqrstuvwxyz', secret: 's'.repeat(32), base: 'https://qodo.example' };
const quiet = { info() {}, warn() {}, log() {} };

function bot({ answer = { text: 'تمام **يا سارة**', pendingAction: false } } = {}) {
  const calls = [];
  const turns = [];
  const fetchImpl = async (url, init) => {
    const method = String(url).split('/').pop();
    const body = init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init?.body || '{}');
    calls.push({ method, body });
    if (method === 'getMe') return Response.json({ ok: true, result: { username: 'mosa3d_engosoft_bot' } });
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  const turn = async (user, text, options) => {
    turns.push({ user: user.id, text, options });
    return typeof answer === 'function' ? answer(text) : answer;
  };
  const telegram = createTelegram({ turn, config, fetchImpl, log: quiet });
  const sent = (method = 'sendMessage') => calls.filter((call) => call.method === method).map((call) => call.body);
  return { telegram, calls, turns, sent };
}

const message = (chatId, text, extra = {}) => ({ update_id: 1, message: { message_id: 5, chat: { id: chatId, type: 'private' }, from: { id: chatId, username: 'sara_t' }, text, ...extra } });

test('config: needs a real token and a secret', () => {
  assert.equal(telegramConfig({ TELEGRAM_BOT_TOKEN: '123456789:FAKE-token-for-tests_abcdefghijk', TELEGRAM_WEBHOOK_SECRET: 'x'.repeat(48), APP_URL: 'https://qodo.example/' }).enabled, true);
  assert.equal(telegramConfig({ TELEGRAM_BOT_TOKEN: '123456789:FAKE-token-for-tests_abcdefghijk' }).enabled, false, 'no secret');
  assert.equal(telegramConfig({ TELEGRAM_BOT_TOKEN: 'nonsense', TELEGRAM_WEBHOOK_SECRET: 'x'.repeat(48) }).enabled, false);
  assert.equal(telegramConfig({ RAILWAY_PUBLIC_DOMAIN: 'qodo.up.railway.app' }).base, 'https://qodo.up.railway.app');
});

test('text for Telegram: bold kept, markup escaped, cards as lines, long answers split', () => {
  assert.equal(toTelegramHtml('**أحمد** <script> & co'), '<b>أحمد</b> &lt;script&gt; &amp; co');
  assert.equal(answerText({ text: 'التحصيل النهارده', blocks: [{ type: 'stats', items: [{ label: 'التحصيل', value: '$12,649' }] }] }), 'التحصيل النهارده\n\n• التحصيل: $12,649');
  const parts = chunks(`${'أ'.repeat(3000)}\n\n${'ب'.repeat(3000)}`);
  assert.equal(parts.length, 2);
  assert.ok(parts.every((part) => part.length <= 4000));
  assert.match(threadIdFor(42, '2026-12-14'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(threadIdFor(42, '2026-12-14'), threadIdFor(42, '2026-12-15'), 'a fresh thread each day');
});

test('only Telegram, with the secret, may post updates', async () => {
  const { telegram, turns } = bot();
  const app = express();
  app.use('/api/telegram', telegram.router);
  const server = app.listen(0);
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/telegram/webhook`;
    const wrong = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'guess' }, body: JSON.stringify(message(1, 'hi')) });
    assert.equal(wrong.status, 401);
    const none = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(none.status, 401);
    const right = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': config.secret }, body: JSON.stringify(message(1, 'hi')) });
    assert.equal(right.status, 200);
    assert.equal(turns.length, 0, 'an unlinked chat never reaches Mosaed');
  } finally {
    server.close();
  }
});

test('an unlinked chat is told how to link; the one-time link ties it to the account, once', async () => {
  const { telegram, sent, turns } = bot();
  await telegram.handle(message(1001, 'عايز مهامي'));
  assert.match(sent().at(-1).text, /اربط تليجرام/);
  assert.equal(turns.length, 0);

  const { url, bot: name } = await telegram.linkFor(sara);
  assert.equal(name, '@mosa3d_engosoft_bot');
  const code = new URL(url).searchParams.get('start');
  assert.match(url, /^https:\/\/t\.me\/mosa3d_engosoft_bot\?start=[\w-]{20,}$/);

  await telegram.handle(message(1001, `/start ${code}`));
  assert.match(sent().at(-1).text, /مرحبًا <b>Sara Adel<\/b>/);
  const link = await store.findOne(LINKS, (item) => item.id === '1001');
  assert.equal(link.userId, 'u-sara');

  // The same link from another Telegram does nothing.
  await telegram.handle(message(2002, `/start ${code}`));
  assert.match(sent().at(-1).text, /انتهت صلاحية/);
  assert.equal(await store.findOne(LINKS, (item) => item.id === '2002'), null);
});

test('a linked chat talks to Mosaed as that person; approvals come as buttons; /stop unlinks', async () => {
  const { telegram, sent, turns } = bot({
    answer: (text) => (text === 'اعمل مهمة لعمر' ? { text: 'هعمل الآتي:\n• إنشاء مهمة', pendingAction: true } : { text: `تمام: ${text}`, pendingAction: false, files: [{ name: 'report.png', mime: 'image/png', data: Buffer.from('png').toString('base64') }] }),
  });
  const { url } = await telegram.linkFor(sara);
  await telegram.handle(message(3003, `/start ${new URL(url).searchParams.get('start')}`));

  await telegram.handle(message(3003, 'اعمل مهمة لعمر'));
  assert.equal(turns[0].user, 'u-sara');
  assert.match(turns[0].options.conversationId, /^[0-9a-f-]{36}$/);
  assert.equal(turns[0].options.dialect, 'fusha', 'Telegram speaks فصحى');
  const ask = sent().at(-1);
  assert.equal(ask.parse_mode, 'HTML');
  assert.deepEqual(ask.reply_markup.inline_keyboard[0].map((button) => button.callback_data), ['mosaed:approve', 'mosaed:refuse']);

  await telegram.handle({ update_id: 2, callback_query: { id: 'q1', data: 'mosaed:approve', message: { message_id: 9, chat: { id: 3003, type: 'private' } } } });
  assert.equal(turns.at(-1).text, 'موافق');
  assert.equal(sent('sendPhoto').length, 1, 'the report image follows the words');

  // Moving the link: linking from another chat drops the first.
  const again = await telegram.linkFor(sara);
  await telegram.handle(message(4004, `/start ${new URL(again.url).searchParams.get('start')}`));
  assert.equal(await store.findOne(LINKS, (item) => item.id === '3003'), null);

  await telegram.handle(message(4004, '/stop'));
  assert.equal(await store.findOne(LINKS, (item) => item.userId === 'u-sara'), null);
  const before = turns.length;
  await telegram.handle(message(4004, 'لسه هنا؟'));
  assert.equal(turns.length, before, 'unlinked: not answered as Sara any more');
});

test('groups are ignored; voice is for management only', async () => {
  const { telegram, turns, sent } = bot();
  await telegram.handle({ update_id: 3, message: { message_id: 1, chat: { id: -500, type: 'group' }, text: '/start abcdefghijk' } });
  assert.equal(sent().length, 0);

  const { url } = await telegram.linkFor(sara);
  await telegram.handle(message(5005, `/start ${new URL(url).searchParams.get('start')}`));
  await telegram.handle(message(5005, '', { voice: { file_id: 'f1', mime_type: 'audio/ogg' } }));
  assert.match(sent().at(-1).text, /للإدارة فقط/);
  assert.equal(turns.length, 0);
});

test('Mosaed\'s own messages (reminders, schedules) reach a linked Telegram, and only a linked one', async () => {
  const { telegram, sent } = bot();
  assert.equal(await telegram.deliver(boss, '⏰ فكرتك: الاجتماع'), false, 'not linked');
  const { url } = await telegram.linkFor(boss);
  await telegram.handle(message(6006, `/start ${new URL(url).searchParams.get('start')}`));
  assert.equal(await telegram.deliver(boss, '📊 تقرير المبيعات', { blocks: [{ type: 'stats', items: [{ label: 'التحصيل', value: '$1' }] }] }), true);
  const last = sent().at(-1);
  assert.equal(last.chat_id, '6006');
  assert.match(last.text, /تقرير المبيعات\n\n• التحصيل: \$1/);
});

test('a dropped connection to Telegram is tried again, so the welcome after linking is not lost', async () => {
  let drops = 2;
  const sent = [];
  const fetchImpl = async (url, init) => {
    const method = String(url).split('/').pop();
    if (method === 'sendMessage' && drops > 0) {
      drops -= 1;
      throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } });
    }
    if (method === 'getMe') return Response.json({ ok: true, result: { username: 'mosa3d_engosoft_bot' } });
    if (method === 'sendMessage') sent.push(JSON.parse(init.body));
    return Response.json({ ok: true, result: {} });
  };
  const telegram = createTelegram({ turn: async () => ({ text: 'x' }), config, fetchImpl, log: quiet, retryDelayMs: 1 });
  const { url } = await telegram.linkFor(sara);
  await telegram.handle(message(7007, `/start ${new URL(url).searchParams.get('start')}`));
  assert.equal(sent.length, 1, 'sent on the third try');
  assert.match(sent[0].text, /مرحبًا/);
  assert.equal((await store.findOne(LINKS, (item) => item.id === '7007')).userId, 'u-sara');
});

test('cards and charts reach Telegram as one image, the words as text', async () => {
  const { cardReport } = await import('./telegram.js');
  const out = {
    text: '**المبيعات النهارده** ماشية كويس.',
    blocks: [
      { type: 'stats', items: [{ label: 'التحصيل', value: '$12,649' }] },
      { type: 'work', title: 'اشتغل على إيه', summary: 'شغال على الـAPI.', items: [{ title: 'API الدفع', minutes: 150, kind: 'core' }] },
    ],
  };
  const report = cardReport(out);
  assert.equal(report.title, 'المبيعات النهارده ماشية كويس.');
  assert.deepEqual(report.blocks.map((block) => block.type), ['stats', 'note', 'bars']);
  assert.equal(report.blocks[2].items[0].value, 150);
  assert.equal(cardReport({ text: 'x' }), null, 'no cards, no image');

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ method: String(url).split('/').pop(), body: init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init.body) });
    return Response.json({ ok: true, result: {} });
  };
  const drawn = [];
  const telegram = createTelegram({ turn: async () => out, config, fetchImpl, log: quiet, renderCard: async (given) => (drawn.push(given), Buffer.from('png')) });
  const { url } = await telegram.linkFor(boss).catch(() => ({ url: null }));
  assert.ok(url);
  await telegram.handle(message(8008, `/start ${new URL(url).searchParams.get('start')}`));
  calls.length = 0;
  await telegram.handle(message(8008, 'المبيعات'));
  const order = calls.filter((call) => call.method !== 'sendChatAction').map((call) => call.method);
  assert.deepEqual(order, ['sendPhoto'], 'one message: the words and the cards together');
  const photo = calls.find((call) => call.method === 'sendPhoto').body;
  assert.equal(photo.caption, '<b>المبيعات النهارده</b> ماشية كويس.');
  assert.equal(photo.show_caption_above_media, 'true', 'the words above the cards, as in the app');
  assert.equal(photo.parse_mode, 'HTML');
  assert.ok(!photo.caption.includes('• التحصيل'), 'the figures are in the image, not repeated as lines');
  assert.equal(drawn.length, 1);

  // Words longer than a caption: they go first, the cards right under them.
  const long = createTelegram({ turn: async () => ({ ...out, text: 'أ'.repeat(1500) }), config, fetchImpl, log: quiet, renderCard: async () => Buffer.from('png') });
  calls.length = 0;
  await long.handle(message(8008, 'المبيعات'));
  assert.deepEqual(calls.filter((call) => call.method !== 'sendChatAction').map((call) => call.method), ['sendMessage', 'sendPhoto']);
  assert.equal(calls.find((call) => call.method === 'sendPhoto').body.caption, undefined);

  // Waiting for «موافق»: the buttons ride on the same message.
  const asking = createTelegram({ turn: async () => ({ ...out, pendingAction: true }), config, fetchImpl, log: quiet, renderCard: async () => Buffer.from('png') });
  calls.length = 0;
  await asking.handle(message(8008, 'المبيعات'));
  const withButtons = calls.find((call) => call.method === 'sendPhoto').body;
  assert.deepEqual(JSON.parse(withButtons.reply_markup).inline_keyboard[0].map((button) => button.callback_data), ['mosaed:approve', 'mosaed:refuse']);

  // No printer: the cards come as lines, as before.
  const plain = createTelegram({ turn: async () => out, config, fetchImpl, log: quiet, renderCard: async () => null });
  calls.length = 0;
  await plain.handle(message(8008, 'المبيعات'));
  assert.match(calls.find((call) => call.method === 'sendMessage').body.text, /• التحصيل: \$12,649/);
});
