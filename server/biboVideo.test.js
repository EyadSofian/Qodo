/**
 * «فيديو شغل X» (agent/biboVideo.js): one person's BiBo day as a video — what
 * they worked on with the matching screens, and what sat outside their job.
 * The day below keeps the shape of BiBo's /employees/{id}/day answer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { dayItems, dayShots, shotFor, workStory, workText, makeWorkVideo, workVideoTools, briefVideoPlan, offerWorkVideo, takeWorkVideoOffer, startWorkVideo, WANTS_VIDEO } = await import('./agent/biboVideo.js');
const { videoHtml } = await import('./agent/reportVideo/index.js');

// 15 December 2026 in Cairo (UTC+2): HH:MM Cairo → unix seconds.
const at = (hhmm) => Date.parse(`2026-12-15T${hhmm}:00+02:00`) / 1000;
const shot = (id, hhmm, url, title) => ({ id, ts: at(hhmm), trigger: 'page', page_url: url, page_title: title, width: 1366, height: 768, image_url: `https://bibo.test/s/${id}.jpg?sig=1` });

const DAY = () => ({
  day: '2026-12-15',
  employee: { name: 'Mona Ali', name_ar: 'منى علي', job: 'Sales Specialist', department: 'Sales', manager: 'ENG.Taha Aref', user_id: 'u1' },
  metrics: { score: 72, verdict: 'mixed', active_hours: 5.4, focus_pct: 61, idle_pct: 18, core_hours: 3.1, non_work_hours: 0.6, first_activity: '10:05', last_activity: '18:40', top_non_work: [{ kind: 'domain', name: 'youtube.com', minutes: 34, category: 'video' }] },
  work: {
    match: 'partly',
    match_reason: 'معظم الوقت على واتساب والـ CRM، وجزء على يوتيوب.',
    tasks: [
      { title: 'متابعة العملاء على واتساب', detail: 'رد على محادثات العملاء.', minutes: 120, first: '10:10', last: '17:50', relation: 'core', evidence: [{ url: 'https://web.whatsapp.com', kind: 'site', title: 'WhatsApp', source: 'web.whatsapp.com', minutes: 120 }] },
      { title: 'تحديث فرص البيع في Odoo', detail: 'تحديث مراحل الفرص.', minutes: 70, first: '11:00', last: '16:00', relation: 'supporting', evidence: [{ url: 'https://erp.engosoft.com/web', kind: 'site', title: 'Odoo - Pipeline', source: 'erp.engosoft.com', minutes: 70 }] },
      { title: 'تصفح مجلدات', detail: 'تنقل بين مجلدات.', minutes: 15, first: '12:00', last: '18:00', relation: 'unclear', evidence: [{ url: null, kind: 'app', title: 'Downloads', source: 'Windows Explorer', minutes: 15 }] },
    ],
  },
  sites: [{ label: 'non_work', domain: 'youtube.com', minutes: 34 }],
  apps: [],
  analysis: { summary: 'يوم مبيعات عادي مع وقت على يوتيوب.', concerns: ['34 دقيقة على يوتيوب وقت الشغل'], role_fit: 'الشغل الأساسي متوافق مع دور المبيعات.' },
});

const SHOTS = () => [
  shot('a', '10:30', 'https://web.whatsapp.com/', 'WhatsApp'),
  shot('b', '12:15', 'https://erp.engosoft.com/web#action=1', 'Odoo - Pipeline'),
  shot('c', '14:02', 'https://www.youtube.com/watch?v=1', 'Some video - YouTube'),
  shot('d', '15:30', 'https://web.whatsapp.com/', 'WhatsApp'),
  shot('e', '09:00', 'https://web.whatsapp.com/', 'WhatsApp'), // before the item began
  { ...shot('f', '13:00', 'https://web.whatsapp.com/', 'WhatsApp'), ts: Date.parse('2026-12-14T13:00:00+02:00') / 1000 }, // another day
];

test('work and outside: core/supporting are the work; non-work items and sites, then unclear, are outside', () => {
  const { work, outside } = dayItems(DAY());
  assert.deepEqual(work.map((task) => task.title), ['متابعة العملاء على واتساب', 'تحديث فرص البيع في Odoo']);
  assert.deepEqual(outside.map((item) => [item.kind, item.title]), [['non_work', 'youtube.com'], ['unclear', 'تصفح مجلدات']]);
  assert.equal(outside[0].minutes, 34, 'the site is listed once, though BiBo gave it twice');
  const twice = DAY();
  twice.metrics.top_non_work = [{ kind: 'domain', name: 'my.te.eg', minutes: 10 }, { kind: 'domain', name: 'te.eg', minutes: 4 }, { kind: 'domain', name: 'x.com', minutes: 0.2 }];
  twice.sites = [];
  assert.deepEqual(dayItems(twice).outside.map((item) => item.title), ['my.te.eg', 'تصفح مجلدات'], 'one site under two names is one; under a minute is noise');
});

test('a screen is shown only when it was taken during the item, on its site or app', () => {
  const screens = dayShots(SHOTS(), '2026-12-15');
  assert.deepEqual(screens.map((s) => s.id), ['e', 'a', 'b', 'c', 'd'], 'the other day\'s screen is dropped');
  const [whatsapp, odoo] = dayItems(DAY()).work;
  assert.ok(['a', 'd'].includes(shotFor(whatsapp, screens).id));
  assert.equal(shotFor(odoo, screens).id, 'b');
  const youtube = dayItems(DAY()).outside[0];
  assert.equal(shotFor(youtube, screens).id, 'c');
  const folders = dayItems(DAY()).outside[1];
  assert.equal(shotFor(folders, screens), null, 'no Explorer screen: none is shown rather than a wrong one');
});

test('the story: the numbers, each work item with its screen, the outside items marked for review, BiBo\'s notes', () => {
  const story = workStory(DAY(), { shots: SHOTS(), name: 'منى علي' });
  assert.equal(story.intro.title, 'شغل منى علي');
  assert.equal(story.intro.chip, 'درجة BiBo 72 · متلخبط');
  const [tiles, w1, w2, o1, o2, notes, closing] = story.scenes;
  assert.equal(tiles.type, 'tiles');
  assert.deepEqual(tiles.tiles.map((tile) => tile.value), ['5.4', '61%', '18%', '3.1']);
  assert.equal(tiles.title, 'من 10:05 لحد 18:40');
  assert.equal(w1.kicker, 'اشتغل على إيه · 1 من 2');
  assert.match(w1.image, /^https:\/\/bibo\.test\/s\/[ad]\.jpg/);
  assert.deepEqual(w1.chips, ['شغل أساسي', 'ساعتين', 'من 10:10 لحد 17:50']);
  assert.match(w2.image, /\/b\.jpg/);
  assert.equal(o1.kicker, 'برا إطار شغله · 1 من 2');
  assert.equal(o1.tone, 'bad');
  assert.match(o1.image, /\/c\.jpg/);
  assert.ok(o1.lines.includes('محتاج مراجعة'));
  assert.equal(o2.kicker, 'مش واضح إنه من شغله · 2 من 2');
  assert.equal(o2.image, null);
  assert.equal(notes.kicker, 'ملاحظات BiBo');
  assert.equal(closing.kicker, 'الخلاصة');
  assert.deepEqual(story.counts, { work: 2, outside: 2, screens: 3 });
  assert.match(workText(DAY(), story, 'منى علي'), /فيه 2 حاجة برا إطار شغله/);
});

test('a clean day says so instead of an empty «outside» part', () => {
  const day = DAY();
  day.work.tasks = day.work.tasks.filter((task) => task.relation !== 'unclear');
  day.metrics.top_non_work = [];
  day.sites = [];
  const story = workStory(day, { shots: SHOTS() });
  assert.ok(story.scenes.some((scene) => scene.type === 'cards' && scene.cards[0].title === 'مفيش حاجة برا إطار شغله'));
});

test('the video page draws every scene, screens as <img>, nothing undefined', () => {
  const story = workStory(DAY(), { shots: SHOTS(), name: 'منى علي' });
  const { html, sceneCount, total } = videoHtml([], { name: story.intro.title, seed: 'work:u1:2026-12-15', story, theme: 'midnight' });
  assert.equal(sceneCount, 1 + story.scenes.length);
  assert.ok(total < 90, `length ${total}`);
  assert.equal((html.match(/<img src="https:\/\/bibo\.test/g) ?? []).length, 3);
  assert.match(html, /مفيش صورة شاشة للجزء ده/);
  assert.ok(!/undefined|NaN/.test(html));
});

test('only the owner: anyone else gets no video and no tool', async () => {
  assert.equal((await makeWorkVideo({ role: 'member' }, 'منى')).ok, false);
  const [tool] = workVideoTools({ chat: {} });
  assert.equal(tool.name, 'employee_work_video');
  assert.deepEqual(await tool.run({ employee: 'منى' }, { user: { id: 'x', role: 'member' } }), { started: false, error: 'Only the owner (admin) can see BiBo.' });
});

test('the owner\'s video: the person is found in BiBo, the day and its screens read, the video drawn', async () => {
  const calls = [];
  const out = await makeWorkVideo({ id: 'o', role: 'admin' }, 'منى علي', {
    date: '2026-12-15',
    deps: {
      config: { enabled: true },
      findPeople: async () => ({ matches: [] }),
      nameDirectory: async () => null,
      personFor: async (query) => (calls.push(['personFor', query.names]), { user_id: 'u1', name: 'Mona Ali', name_ar: 'منى علي' }),
      day: async (id, options) => (calls.push(['day', id, options.date]), DAY()),
      screenshots: async (id, window) => (calls.push(['shots', id, window.to - window.from]), SHOTS()),
      renderVideo: async (html) => Buffer.from(html.length ? 'mp4' : ''),
    },
  });
  assert.equal(out.ok, true);
  assert.equal(out.name, 'منى علي');
  assert.deepEqual(calls, [['personFor', ['منى علي']], ['day', 'u1', '2026-12-15'], ['shots', 'u1', 27 * 3600]]);
  const ambiguous = await makeWorkVideo({ role: 'admin' }, 'منى', { deps: { config: { enabled: true }, findPeople: async () => ({ matches: [] }), nameDirectory: async () => null, personFor: async () => ({ ambiguous: [{ name: 'Mona Ali', job: 'Sales' }, { name: 'Mona Hassan' }] }) } });
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.text, /تقصد مين/);
});

test('after a brief: the video is offered while the day runs, sent at once when it is over', () => {
  const video = { biboId: 'u1', name: 'منى علي', date: '2026-12-16', final: false };
  const cairo = (hhmm, day = '2026-12-16') => new Date(`${day}T${hhmm}:00+02:00`);
  assert.equal(briefVideoPlan(video, { now: cairo('11:30'), env: {} }), 'offer');
  assert.equal(briefVideoPlan(video, { now: cairo('16:59'), env: {} }), 'offer');
  assert.equal(briefVideoPlan(video, { now: cairo('17:00'), env: {} }), 'auto', 'end of the day: straight away');
  assert.equal(briefVideoPlan(video, { now: cairo('15:00'), env: { WORK_VIDEO_AUTO_FROM: '15:00' } }), 'auto', 'the hour is adjustable');
  assert.equal(briefVideoPlan({ ...video, date: '2026-12-15' }, { now: cairo('10:00'), env: {} }), 'auto', 'yesterday is a finished day');
  assert.equal(briefVideoPlan({ ...video, final: true }, { now: cairo('12:00'), env: {} }), 'auto', 'BiBo closed the day');
  assert.equal(briefVideoPlan(null), null, 'nobody in BiBo: nothing to offer');
});

test('the offer waits half an hour for «آه», and is answered once', () => {
  offerWorkVideo('owner', { biboId: 'u1', name: 'منى', date: '2026-12-16' }, 1000);
  assert.equal(takeWorkVideoOffer('owner', 1000 + 29 * 60_000).biboId, 'u1');
  assert.equal(takeWorkVideoOffer('owner', 1000 + 29 * 60_000), null, 'taken once');
  offerWorkVideo('owner', { biboId: 'u1', name: 'منى', date: '2026-12-16' }, 1000);
  assert.equal(takeWorkVideoOffer('owner', 1000 + 31 * 60_000), null, 'too late');
  for (const yes of ['اعمله', 'ابعت الفيديو', 'اه اعمله', 'ايوه فيديو', 'ياريت', 'عايزه']) assert.ok(WANTS_VIDEO.test(yes), yes);
  for (const no of ['لا', 'مش دلوقتي', 'تفاصيل احمد', 'مهامي']) assert.ok(!WANTS_VIDEO.test(no), no);
});

test('a video already being drawn is not started twice; its result arrives as a message', async () => {
  const sent = [];
  const deps = { make: async () => ({ ok: true, bytes: Buffer.from('mp4'), text: '🎬 شغل منى', name: 'منى' }), send: async (...args) => sent.push(args) };
  const job = startWorkVideo({ id: 'o', role: 'admin' }, { employee: 'منى', known: { biboId: 'u1', name: 'منى' }, date: '2026-12-16', chat: 'C', deps });
  assert.ok(job);
  assert.equal(startWorkVideo({ id: 'o', role: 'admin' }, { employee: 'منى', known: { biboId: 'u1', name: 'منى' }, date: '2026-12-16', chat: 'C', deps }), false);
  await job;
  assert.equal(sent.length, 1);
  assert.equal(sent[0][2], '🎬 شغل منى');
  assert.equal(sent[0][4].files[0].name, 'شغل منى.mp4');
});
