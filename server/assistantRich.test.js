/**
 * Qodo Assistant in chat: visual blocks in replies, voice messages, and the
 * assignee hearing about a task in their own chat.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksAsText, cleanBlocks, extractBlocks } from '../shared/chat/blocks.js';
import { transcribeAudio } from './agent/transcribe.js';
import { taskNoticeText } from './agent/taskNotice.js';

test('blocks are taken out of the answer, checked and clipped; the words stay', () => {
  const answer = [
    'من 1 لحد 8 ديسمبر اتحصّل **$12,649**.',
    '```qodo',
    JSON.stringify([
      { type: 'stats', items: [{ label: 'التحصيل', value: '$12,649', change: -37.42 }, { label: 'أوردرات', value: 42 }, { label: '', value: 'x' }] },
      { type: 'progress', title: 'التارجت', items: [{ label: 'وحدة بهاء', value: '13.3%' }, { label: 'وحدة أسماء', value: 'n/a' }] },
      { type: 'bars', items: [{ label: 'PMP', value: 2709.6 }, { label: 'Auto', value: 2670 }] },
      { type: 'note', tone: 'scary', text: 'الصرف زاد أسرع من الإيراد.' },
      { type: 'html', items: [] },
    ]),
    '```',
    'قراءتي: التحويل ضعيف.',
  ].join('\n');
  const { text, blocks } = extractBlocks(answer);
  assert.equal(text, 'من 1 لحد 8 ديسمبر اتحصّل **$12,649**.\n\nقراءتي: التحويل ضعيف.');
  assert.deepEqual(blocks.map((block) => block.type), ['stats', 'progress', 'bars', 'note']);
  assert.deepEqual(blocks[0].items, [{ label: 'التحصيل', value: '$12,649', change: -37.4 }, { label: 'أوردرات', value: '42' }]);
  assert.deepEqual(blocks[1].items, [{ label: 'وحدة بهاء', value: 13.3 }], 'a non-number progress row is dropped');
  assert.equal(blocks[3].tone, 'info', 'an unknown tone falls back to info');
});

test('a malformed block never breaks the message', () => {
  const { text, blocks } = extractBlocks('الإجابة.\n```qodo\n{not json\n```\nالباقي.');
  assert.equal(blocks.length, 0);
  assert.equal(text, 'الإجابة.\n\nالباقي.');
  assert.deepEqual(cleanBlocks('nope'), []);
  assert.deepEqual(cleanBlocks([{ type: 'bars', items: [{ label: 'one', value: 1 }] }]), [], 'a chart of one bar is not a chart');
});

test('blocks copy as plain lines', () => {
  const lines = blocksAsText([
    { type: 'stats', items: [{ label: 'التحصيل', value: '$12,649', change: -37.4 }] },
    { type: 'progress', title: 'التارجت', items: [{ label: 'وحدة بهاء', value: 13.3 }] },
  ]);
  assert.match(lines, /• التحصيل: \$12,649 \(-37.4%\)/);
  assert.match(lines, /التارجت\n• وحدة بهاء: 13.3%/);
});

test('a recording is sent to OpenAI with the company vocabulary, and the text comes back', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, model: init.body.get('model'), prompt: init.body.get('prompt'), file: init.body.get('file'), auth: init.headers.Authorization };
    return Response.json({ text: ' اعمل تاسك لإياد ' });
  };
  const config = { enabled: true, apiKey: 'test-key', model: 'gpt-transcribe', baseURL: 'https://api.test/v1' };
  const out = await transcribeAudio(Buffer.from('fake-audio'), 'audio/webm;codecs=opus', { fetchImpl, config });
  assert.deepEqual(out, { text: 'اعمل تاسك لإياد' });
  assert.equal(sent.url, 'https://api.test/v1/audio/transcriptions');
  assert.equal(sent.model, 'gpt-transcribe');
  assert.match(sent.prompt, /تاسك/);
  assert.equal(sent.file.name, 'voice.webm');
  assert.equal(sent.auth, 'Bearer test-key');
});

test('transcription failures come back as short codes', async () => {
  const config = { enabled: true, apiKey: 'k', model: 'm', baseURL: 'https://api.test/v1' };
  await assert.rejects(() => transcribeAudio(Buffer.alloc(0), 'audio/webm', { config }), { code: 'empty_recording' });
  await assert.rejects(() => transcribeAudio(Buffer.from('x'), 'audio/webm', { config: { ...config, enabled: false } }), { code: 'voice_not_configured' });
  await assert.rejects(() => transcribeAudio(Buffer.from('x'), 'audio/webm', { config, fetchImpl: async () => new Response('boom', { status: 500 }) }), { code: 'transcription_failed' });
  await assert.rejects(() => transcribeAudio(Buffer.from('x'), 'audio/webm', { config, fetchImpl: async () => Response.json({ text: '  ' }) }), { code: 'nothing_heard' });
});

test('the assignee reads who asked, what and by when', () => {
  const text = taskNoticeText({ title: 'تقرير المبيعات', description: 'أرقام الأسبوع', dueDate: '2026-12-10', priority: 'high', reference: 'TSK-1' }, { name: 'إياد صوفيان' });
  assert.match(text, /مهمة جديدة من إياد صوفيان/);
  assert.match(text, /«تقرير المبيعات»/);
  assert.match(text, /التسليم: \*\*.*10.*ديسمبر/);
  assert.match(text, /الأولوية: عالية/);
  assert.match(text, /«المهام»/);
});
