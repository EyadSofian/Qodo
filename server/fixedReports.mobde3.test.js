import test from 'node:test';
import assert from 'node:assert/strict';

// The registry first: common.js → tools.js → the registry → the templates.
await import('./agent/fixedReports/index.js');
const { compose, interactions, rateOf, totals, clip, default: mobde3 } = await import('./agent/fixedReports/mobde3.js');
const { cleanReport } = await import('./agent/reportFile.js');

const m = (metrics) => ({ views: null, reach: null, impressions: null, likes: null, comments: null, shares: null, saves: null, clicks: null, engagement: null, ...metrics });
const SAUDI = 'سوق العمل السعودي يشهد تحديثات جديدة تفتح المجال لتعزيز مشاركة الكفاءات الوطنية في المهن الفنية والهندسية.';
const HERO = 'إنجاز جديد يُضاف لسجل نجاحات أبطال إنجوسوفت!\n\nنبارك للمهندس محمد اجتيازه اختبار شهادة مدير المرافق المعتمد CFM';
const YT = 'ارتقِ بأداء شركتك من خلال تطوير مهارات موظفيك | Corporate Training';

// pulse_list_posts for 13–14 Dec 2026 (shape and figures of the real answer, links dropped).
const POSTS = [
  { platform: 'instagram', account: 'Engosoft', title: HERO, publishedAt: '2026-12-14T15:15:21+0000', contentType: 'image', metrics: m({ views: 252, reach: 137, likes: 1, comments: 0, shares: 0, saves: 0, engagement: 1 }), engagementRate: 0.73 },
  { platform: 'facebook', account: 'Engosoft', title: HERO, publishedAt: '2026-12-14T15:13:37+0000', contentType: 'post', metrics: m({ views: 692, reach: 520, likes: 1, comments: 0, engagement: 1 }), engagementRate: 0.19 },
  { platform: 'facebook', account: 'Engosoft Saudi Arabia', title: HERO, publishedAt: '2026-12-14T15:13:24+0000', contentType: 'post', metrics: m({ views: 147, reach: 87, likes: 1, comments: 0, engagement: 1 }), engagementRate: 1.15 },
  { platform: 'linkedin', account: 'Engosoft', title: HERO, publishedAt: '2026-12-14T15:07:07.977Z', contentType: 'image', metrics: m({ reach: 105, impressions: 176, likes: 3, comments: 0, shares: 0, clicks: 8 }), engagementRate: 2.86 },
  { platform: 'youtube', account: 'Engosoft Global', title: YT, publishedAt: '2026-12-14T15:00:38Z', contentType: 'video', metrics: m({ views: 92, likes: 6, comments: 1 }), engagementRate: 7.61 },
  { platform: 'instagram', account: 'Engosoft', title: SAUDI, publishedAt: '2026-12-14T10:41:47+0000', contentType: 'image', metrics: m({ views: 216, reach: 109, likes: 0, comments: 0, shares: 0, saves: 0, engagement: 0 }), engagementRate: 0 },
  { platform: 'linkedin', account: 'Engosoft', title: SAUDI, publishedAt: '2026-12-14T10:37:08.167Z', contentType: 'image', metrics: m({ reach: 88, impressions: 142, likes: 2, comments: 0, shares: 0, clicks: 1 }), engagementRate: 2.27 },
  { platform: 'facebook', account: 'Engosoft', title: SAUDI, publishedAt: '2026-12-14T10:36:54+0000', contentType: 'post', metrics: m({ views: 896, reach: 608, likes: 2, comments: 0, engagement: 2 }), engagementRate: 0.33 },
  { platform: 'facebook', account: 'Engosoft Saudi Arabia', title: SAUDI, publishedAt: '2026-12-14T10:36:47+0000', contentType: 'post', metrics: m({ views: 104, reach: 64, likes: 0, comments: 0, engagement: 0 }), engagementRate: 0 },
  // 13 Dec in Cairo (21:30 UTC = 23:30 Cairo): outside the day.
  { platform: 'facebook', account: 'Engosoft', title: 'منشور يوم 13', publishedAt: '2026-12-13T21:30:00+0000', contentType: 'post', metrics: m({ views: 5000, reach: 4000, likes: 50, engagement: 50 }), engagementRate: 1.25 },
];

const PLANS = [
  { id: 'p1', platform: 'facebook', title: SAUDI, scheduledAt: '2026-12-14T10:36:47.873Z', status: 'published', computedState: 'published' },
  { id: 'p2', platform: 'linkedin', title: SAUDI, scheduledAt: '2026-12-14T10:37:00.765Z', status: 'published', computedState: 'published' },
  { id: 'p3', platform: 'instagram', title: 'Elec Reel', scheduledAt: '2026-12-14T16:30:00.000Z', status: 'scheduled', computedState: 'missed' },
  { id: 'p4', platform: 'facebook', title: 'Elec Reel', scheduledAt: '2026-12-14T16:30:00.000Z', status: 'scheduled', computedState: 'missed' },
  { id: 'p5', platform: 'facebook', title: 'مسودة', scheduledAt: '2026-12-14T12:00:00.000Z', status: 'draft', computedState: 'draft' },
  { id: 'p6', platform: 'instagram', title: 'بكرة', scheduledAt: '2026-12-15T09:00:00.000Z', status: 'scheduled', computedState: 'upcoming' },
  { id: 'p7', platform: 'facebook', title: 'ملغي', scheduledAt: '2026-12-15T10:00:00.000Z', status: 'cancelled', computedState: 'cancelled' },
];

const ALERTS = [
  { id: 'a1', planId: 'x', kind: 'missed', message: 'تنبيه: لم يتم تأكيد نشر «Elec Reel» على linkedin بعد موعده.', createdAt: '2026-11-24T16:45:49.824Z' },
  { id: 'a2', planId: 'y', kind: 'missed', message: 'تنبيه: لم يتم تأكيد نشر «Elec Reel» على facebook بعد موعده.', createdAt: '2026-11-24T16:45:49.823Z' },
  { id: 'a3', planId: 'x', kind: 'upcoming', message: 'تذكير: منشور «Elec Reel» على linkedin موعده خلال 60 دقيقة.', createdAt: '2026-11-24T15:30:48.732Z' },
];

const CONNECTORS = [
  { platform: 'facebook', status: 'connected', lastSuccessAt: '2026-12-15T07:24:57.208Z' },
  { platform: 'tiktok', status: 'error', lastSuccessAt: '2026-12-14T11:55:30.948Z' },
  { platform: 'website', status: 'needs_setup', lastSuccessAt: null },
];

const NOW = new Date('2026-12-15T09:00:00Z'); // 11:00 Cairo
const data = (over = {}) => ({ day: '2026-12-14', now: NOW, posts: POSTS, calendar: PLANS, alerts: ALERTS, connectors: CONNECTORS, errors: {}, ...over });
const blockTitled = (page, title) => page.blocks.find((block) => block.title === title);
const stat = (page, label) => page.blocks.find((block) => block.type === 'stats').items.find((item) => item.label === label)?.value;

test('Mobde3 rules: interactions prefer the platform total, rate is per reach, else views', () => {
  assert.equal(interactions(m({ engagement: 4, likes: 1 })), 4);
  assert.equal(interactions(m({ likes: 3, comments: 0, shares: 0 })), 3);
  assert.equal(interactions(m({ views: 10 })), null);
  assert.equal(rateOf({ metrics: m({ reach: 105, likes: 3, comments: 0, shares: 0 }) }), 2.86);
  assert.equal(rateOf({ metrics: m({ views: 92, likes: 6, comments: 1 }) }), 7.61);
  assert.equal(rateOf({ metrics: m({ views: 0, likes: 0 }) }), null);
  const sum = totals(POSTS.slice(0, 9));
  assert.deepEqual([sum.posts, sum.views, sum.reach, sum.interactions, sum.rate], [9, 2399, 1718, 17, 0.94]);
});

test('compose: the Cairo day, per-platform totals that add up to the headline', () => {
  const { pages, text, figures } = compose(data());
  assert.equal(pages.length, 1);
  const [page] = pages;
  assert.match(page.title, /الاثنين 14 ديسمبر 2026/);
  assert.match(page.subtitle, /يوم 14 ديسمبر بتوقيت القاهرة/);
  assert.match(page.subtitle, /آخر قراءة من المنصات 15 ديسمبر 09:24/);
  // The 23:30 Cairo post of the 13th is not in the day.
  assert.equal(figures.all.posts, 9);
  assert.equal(stat(page, 'المنشورات'), '9');
  assert.equal(stat(page, 'المشاهدات'), '2,399');
  assert.equal(stat(page, 'الوصول'), '1,718');
  assert.equal(stat(page, 'التفاعلات'), '17');
  assert.equal(stat(page, 'معدل التفاعل'), '0.94%');

  const byPlatform = blockTitled(page, 'حسب المنصة');
  assert.deepEqual(byPlatform.rows, [
    ['فيسبوك', '4', '1,839', '1,279', '4', '0.31%'],
    ['إنستجرام', '2', '468', '246', '1', '0.41%'],
    ['لينكدإن', '2', '—', '193', '5', '2.59%'],
    ['يوتيوب', '1', '92', '—', '7', '7.61%'],
  ]);
  const sum = (index) => byPlatform.rows.reduce((total, row) => total + (Number(row[index].replace(/,/g, '')) || 0), 0);
  assert.equal(sum(1), 9);
  assert.equal(sum(2), 2399);
  assert.equal(sum(3), 1718);
  assert.equal(sum(4), 17);

  assert.match(text, /^منشورات مبدع يوم الاثنين 14 ديسمبر 2026: 9 منشورات على 4 منصات/);
  assert.ok(text.split('\n').length <= 4);
});

test('compose: top and bottom by Mobde3 engagement rate, never the same post twice', () => {
  const { pages, figures } = compose(data());
  const [page] = pages;
  assert.deepEqual(figures.top.map((post) => post.rate), [7.61, 2.86, 2.27]);
  // Ties at 0%: the post more people saw without reacting comes first.
  assert.deepEqual(figures.bottom.map((post) => [post.platform, post.rate, post.base.value]), [
    ['instagram', 0, 109],
    ['facebook', 0, 64],
    ['facebook', 0.19, 520],
  ]);
  const top = blockTitled(page, 'الأعلى تفاعلًا (بمعدل التفاعل)');
  assert.deepEqual(top.rows[0], ['1', `يوتيوب · ${clip(YT)}`, '7', '92 مشاهدة', '7.61%']);
  assert.equal(top.rows[1][3], '105 وصول');
  const bottom = blockTitled(page, 'الأقل تفاعلًا (بمعدل التفاعل)');
  // Two Facebook accounts posted that day, so their rows name the account.
  assert.equal(bottom.rows[1][1], `فيسبوك (السعودية) · ${clip(SAUDI)}`);
  const shared = figures.top.filter((post) => figures.bottom.includes(post));
  assert.equal(shared.length, 0);
});

test('compose: every post in one table, grouped by platform, «—» where a platform has no figure', () => {
  const [page] = compose(data()).pages;
  const table = blockTitled(page, 'كل منشورات اليوم حسب المنصة');
  assert.equal(table.columns.length, 7);
  assert.equal(table.rows.length, 9);
  assert.deepEqual(table.rows.map((row) => row[0].split(' ')[0]), ['فيسبوك', 'فيسبوك', 'فيسبوك', 'فيسبوك', 'إنستجرام', 'إنستجرام', 'لينكدإن', 'لينكدإن', 'يوتيوب']);
  const youtube = table.rows.at(-1);
  assert.deepEqual(youtube.slice(1), ['92', '—', '6', '1', '—', '7 · 7.61%']);
  const linkedin = table.rows[6];
  assert.equal(linkedin[1], '—');
  for (const row of table.rows) assert.ok(row[0].length <= 60);
});

test('compose: calendar, late posts, alerts and broken connectors', () => {
  const [page] = compose(data()).pages;
  assert.equal(stat(page, 'مخطط في التقويم'), '4');
  assert.equal(stat(page, 'متأخر منه'), '2');
  assert.equal(stat(page, 'مجدول 15 ديسمبر'), '1');
  const notes = page.blocks.filter((block) => block.type === 'note').map((block) => block.text);
  const late = notes.find((note) => note.startsWith('متأخر من خطة 14 ديسمبر'));
  assert.match(late, /«Elec Reel» على إنستجرام وفيسبوك \(18:30\)/);
  const alerts = notes.find((note) => note.startsWith('تنبيهات مفتوحة'));
  assert.match(alerts, /منشورين مجدولة|2 منشور/);
  assert.match(alerts, /لينكدإن وفيسبوك \(24 نوفمبر\)/);
  assert.ok(notes.some((note) => /تيك توك \(الربط متوقف\)/.test(note)));
  assert.ok(!notes.some((note) => /الموقع/.test(note)));
  assert.ok(notes.some((note) => note.startsWith('التفاعلات (كما يحسبها مبدع)')));
  assert.ok(page.summary.some((line) => line.startsWith('التوصية:')));
});

test('compose: a source that fails is named, the rest still shows, no invented figure', () => {
  const { pages, text } = compose(data({ posts: [], errors: { posts: 'pulse_list_posts: timeout' } }));
  const [page] = pages;
  assert.ok(page.blocks[0].type === 'note' && page.blocks[0].tone === 'bad');
  assert.match(page.blocks[0].text, /تعذّر قراءة منشورات مبدع/);
  assert.equal(stat(page, 'المنشورات'), undefined);
  assert.equal(stat(page, 'متأخر منه'), '2');
  assert.match(text, /تعذّر قراءة المنشورات/);

  const noCalendar = compose(data({ calendar: [], errors: { calendar: 'down' } })).pages[0];
  assert.ok(noCalendar.blocks.some((block) => block.type === 'note' && /تعذّر قراءة تقويم المحتوى/.test(block.text)));
  assert.equal(stat(noCalendar, 'مخطط في التقويم'), undefined);

  const empty = compose(data({ posts: [] })).pages[0];
  assert.ok(empty.blocks.some((block) => block.type === 'note' && /ما فيش منشورات/.test(block.text)));
});

test('every page passes cleanReport, within its limits', () => {
  for (const variant of [data(), data({ posts: [] }), data({ errors: { posts: 'x', calendar: 'y', alerts: 'z' }, posts: [], calendar: [], alerts: [] })]) {
    for (const page of compose(variant).pages) {
      const clean = cleanReport(page);
      assert.equal(clean.blocks.length, page.blocks.length);
      assert.ok(page.blocks.length <= 12);
      for (const block of page.blocks) {
        if (block.type === 'note') assert.ok(block.text.length <= 300, block.text);
        if (block.type === 'stats') assert.ok(block.items.length <= 8);
        if (block.type === 'table') assert.ok(block.columns.length <= 7 && block.rows.length <= 40);
      }
      for (const line of page.summary) assert.ok(line.length <= 400);
    }
  }
});

test('build: reads a two-UTC-day window and keeps the Cairo day', async () => {
  const calls = [];
  const call = async (name, args) => {
    calls.push([name, args]);
    if (name === 'pulse_list_posts') return { total: POSTS.length, returned: POSTS.length, posts: POSTS };
    if (name === 'pulse_overview') return { connectors: CONNECTORS };
    if (name === 'pulse_calendar') return { posts: PLANS };
    if (name === 'pulse_alerts') return { open: ALERTS.length, alerts: ALERTS };
    throw new Error(`unexpected ${name}`);
  };
  const out = await mobde3.build({ call, now: NOW, day: null, settings: {} });
  assert.deepEqual(calls.find(([name]) => name === 'pulse_list_posts')[1], { from: '2026-12-13', to: '2026-12-14', limit: 100 });
  assert.equal(out.figures.all.posts, 9);
  assert.match(out.pages[0].title, /14 ديسمبر/);
});

test('compose: a busy day puts the full posts table on its own picture', () => {
  const many = Array.from({ length: 40 }, (_, index) => ({
    platform: ['facebook', 'instagram', 'linkedin'][index % 3],
    account: 'Engosoft',
    title: `منشور رقم ${index + 1}`,
    publishedAt: `2026-12-14T${String(8 + (index % 12)).padStart(2, '0')}:00:00Z`,
    metrics: m({ views: 100 + index, reach: 50 + index, likes: index % 4, comments: 0, shares: 0 }),
  }));
  const { pages } = compose(data({ posts: many }));
  assert.equal(pages.length, 3);
  assert.ok(!pages[0].blocks.some((block) => block.title === 'كل منشورات اليوم حسب المنصة'));
  assert.equal(pages[1].blocks[0].rows.length + pages[2].blocks[0].rows.length, 40);
  assert.match(pages[1].title, /1 من 2/);
  for (const page of pages) cleanReport(page);
  // Rates computed by the template when the tool sends none: 3 likes / 53 reach.
  assert.equal(rateOf(many[3]), 5.66);
});
