/**
 * «منشورات Mobde3»: what went out yesterday on the connected social accounts,
 * in one picture — posts per platform, the most and least engaging posts, and
 * every post's metrics side by side — plus the calendar's late posts and
 * Mobde3's open alerts.
 *
 * Every figure follows Mobde3's own rules (Engosoft-Social-Pulse):
 *   التفاعلات   = the platform's own engagement total when it sends one, else
 *                 likes + comments + shares + saves (src/lib/analytics.ts).
 *                 A post with none of these is «غير مقاس», not zero.
 *   معدل التفاعل = التفاعلات ÷ الوصول × 100; without reach, ÷ views, then ÷
 *                 impressions (server/domain.ts engagementRate — the per-post
 *                 figure is the tool's own `engagementRate`). A group's rate is
 *                 weighted: Σ interactions ÷ Σ basis, as Mobde3's summary does.
 *   totals       = sums of the posts that report the metric (null ≠ 0).
 *
 * The day is a Cairo calendar day. Mobde3's tools cut their from/to window on
 * UTC days, so the template reads a wider window and keeps the posts whose
 * publish time falls on the day in Cairo — what the Analytics tab shows.
 */

import { addDays, cairoDay, cairoTime, count, dayLabel, finite, longDayLabel, pct } from './common.js';

const PLATFORM_AR = {
  facebook: 'فيسبوك',
  instagram: 'إنستجرام',
  linkedin: 'لينكدإن',
  youtube: 'يوتيوب',
  tiktok: 'تيك توك',
  snapchat: 'سناب شات',
  website: 'الموقع',
  x: 'إكس',
};
const platformName = (platform) => PLATFORM_AR[String(platform || '').toLowerCase()] ?? String(platform || '—');

const ACCOUNT_AR = { 'saudi arabia': 'السعودية', global: 'جلوبال', mechanical: 'ميكانيكال', egypt: 'مصر' };
/** «Engosoft Saudi Arabia» → «السعودية»; the main «Engosoft» account → ''. */
function accountName(account) {
  const rest = String(account || '').replace(/^\s*engosoft\b/i, '').trim();
  return rest ? ACCOUNT_AR[rest.toLowerCase()] ?? rest : '';
}

const TITLE_MAX = 40;
/** First line of a caption, clipped to ~40 characters. */
export function clip(text, max = TITLE_MAX) {
  const line = String(text ?? '').split(/\n+/).map((part) => part.trim()).find(Boolean) ?? '';
  const flat = line.replace(/\s+/g, ' ');
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat || 'بدون عنوان';
}

/* ── Mobde3's rules ───────────────────────────────────────────────── */

const ACTIONS = ['likes', 'comments', 'shares', 'saves'];

/** Interactions as Mobde3 counts them, or null when the platform measured none. */
export function interactions(metrics = {}) {
  const engagement = finite(metrics.engagement);
  if (engagement !== null) return engagement;
  const parts = ACTIONS.map((key) => finite(metrics[key]));
  if (parts.every((value) => value === null)) return null;
  return parts.reduce((sum, value) => sum + (value ?? 0), 0);
}

/** What the rate is divided by: reach, else views, else impressions. */
export function basis(metrics = {}) {
  for (const key of ['reach', 'views', 'impressions']) {
    const value = finite(metrics[key]);
    if (value !== null) return { key, value };
  }
  return null;
}

/** Mobde3's per-post rate (2 decimals); the tool's own figure when it sent one. */
export function rateOf(post) {
  const given = finite(post?.engagementRate);
  if (given !== null) return given;
  const actions = interactions(post?.metrics);
  const base = basis(post?.metrics);
  return actions !== null && base && base.value > 0 ? Number(((actions / base.value) * 100).toFixed(2)) : null;
}

const sumKnown = (values) => {
  const known = values.map(finite).filter((value) => value !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

/** Totals for a group of posts, as Mobde3's summary adds them up. */
export function totals(posts) {
  let rateActions = 0;
  let rateBasis = 0;
  const actions = [];
  for (const post of posts) {
    const value = interactions(post.metrics);
    actions.push(value);
    const base = basis(post.metrics);
    if (value !== null && base && base.value > 0) {
      rateActions += value;
      rateBasis += base.value;
    }
  }
  return {
    posts: posts.length,
    views: sumKnown(posts.map((post) => post.metrics?.views)),
    reach: sumKnown(posts.map((post) => post.metrics?.reach)),
    likes: sumKnown(posts.map((post) => post.metrics?.likes)),
    comments: sumKnown(posts.map((post) => post.metrics?.comments)),
    shares: sumKnown(posts.map((post) => post.metrics?.shares)),
    interactions: sumKnown(actions),
    rate: rateBasis > 0 ? Math.round((rateActions / rateBasis) * 10000) / 100 : null,
  };
}

/* ── compose ──────────────────────────────────────────────────────── */

const BASIS_AR = { reach: 'وصول', views: 'مشاهدة', impressions: 'ظهور' };
const STATE_LATE = new Set(['missed', 'due']);
const msHours = (ms) => Math.max(0, Math.round(ms / 3_600_000));
/** Mobde3 treats a post's figures as settled after two days (MATURITY_DAYS). */
const SETTLED_HOURS = 48;
/** Up to this many posts the full table stays on the one picture; more get their own. */
const ONE_PAGE_ROWS = 15;
const TABLE_ROWS = 30;

/** «منشور واحد», «منشورين», «9 منشورات», «12 منشور». */
export function counted(n, one, two, few, many = one) {
  if (n === 1) return `${one} واحد`;
  if (n === 2) return two;
  return `${count(n)} ${n >= 3 && n <= 10 ? few : many}`;
}
const postsWord = (n) => counted(n, 'منشور', 'منشورين', 'منشورات');
const platformsWord = (n) => (n === 1 ? 'منصة واحدة' : n === 2 ? 'منصتين' : `${count(n)} ${n <= 10 ? 'منصات' : 'منصة'}`);

function postLabel(post, multiAccount, max = TITLE_MAX) {
  const account = multiAccount.has(post.platform) ? accountName(post.account) : '';
  return `${platformName(post.platform)}${account ? ` (${account})` : ''} · ${clip(post.title, max)}`;
}

/** Order for the top: highest rate, then more interactions, then larger basis. */
const byRateDesc = (a, b) => b.rate - a.rate || (b.actions ?? 0) - (a.actions ?? 0) || (b.base?.value ?? 0) - (a.base?.value ?? 0);
/** Order for the bottom: lowest rate, then fewer interactions, then seen by more people for nothing. */
const byRateAsc = (a, b) => a.rate - b.rate || (a.actions ?? 0) - (b.actions ?? 0) || (b.base?.value ?? 0) - (a.base?.value ?? 0);

/** «Elec Reel» على linkedin → { title, platform }. */
function alertParts(message) {
  const match = /«(.+?)»\s*على\s+([A-Za-z]+)/.exec(String(message || ''));
  return match ? { title: match[1], platform: match[2].toLowerCase() } : { title: clip(message, 30), platform: '' };
}

/** The missed-publish alerts, one line per planned post, newest first. */
function missedAlertsText(alerts) {
  const missed = alerts.filter((alert) => alert.kind === 'missed');
  if (!missed.length) return null;
  const groups = new Map();
  for (const alert of [...missed].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))) {
    const { title, platform } = alertParts(alert.message);
    const day = alert.createdAt ? cairoDay(new Date(alert.createdAt)) : '';
    const key = `${title}|${day}`;
    if (!groups.has(key)) groups.set(key, { title, day, platforms: [] });
    if (platform && !groups.get(key).platforms.includes(platform)) groups.get(key).platforms.push(platform);
  }
  const items = [...groups.values()].map((group) => `«${clip(group.title, 30)}» على ${group.platforms.map(platformName).join(' و') || '—'}${group.day ? ` (${dayLabel(group.day)})` : ''}`);
  const head = `تنبيهات مفتوحة في مبدع: ${missed.length === 1 ? 'منشور مجدول لم يتأكد نشره' : `${postsWord(missed.length)} مجدولة لم يتأكد نشرها`} بعد موعده — `;
  let text = head;
  for (const [index, item] of items.entries()) {
    const next = `${index ? '، ' : ''}${item}`;
    if ((text + next).length > 270) {
      const rest = items.length - index;
      text += rest === 1 ? '، وواحد غيره' : `، و${count(rest)} غيرها`;
      break;
    }
    text += next;
  }
  return `${text}.`;
}

/**
 * Turns what the tools returned into the chat text and one picture.
 * data: { day, now, posts?: [post], postsTruncated?, calendar?: [plan], alerts?: [alert], connectors?: [connector], errors: { posts?, calendar?, alerts?, overview? } }
 */
export function compose(data, { rankSize = 3 } = {}) {
  const day = data.day;
  const now = data.now instanceof Date ? data.now : new Date(data.now ?? Date.now());
  const errors = data.errors ?? {};
  const nextDay = addDays(day, 1);
  // When the platforms were last read: the newest successful connector sync, else now.
  const syncs = (data.connectors ?? []).map((connector) => Date.parse(connector?.lastSuccessAt ?? '')).filter(Number.isFinite);
  const readAt = syncs.length ? new Date(Math.max(...syncs)) : now;

  const posts = (data.posts ?? [])
    .filter((post) => post?.publishedAt && cairoDay(new Date(post.publishedAt)) === day)
    .map((post) => ({ ...post, platform: String(post.platform || '').toLowerCase(), metrics: post.metrics ?? {} }))
    .map((post) => ({ ...post, actions: interactions(post.metrics), base: basis(post.metrics), rate: rateOf(post), at: new Date(post.publishedAt) }));

  // Platforms by how much they posted; posts inside a platform by time.
  const platforms = [...new Set(posts.map((post) => post.platform))]
    .map((platform) => ({ platform, posts: posts.filter((post) => post.platform === platform).sort((a, b) => a.at - b.at) }))
    .sort((a, b) => b.posts.length - a.posts.length || platformName(a.platform).localeCompare(platformName(b.platform), 'ar'));
  const multiAccount = new Set(platforms.filter((group) => new Set(group.posts.map((post) => post.account)).size > 1).map((group) => group.platform));
  const all = totals(posts);
  const perPlatform = platforms.map((group) => ({ platform: group.platform, ...totals(group.posts) }));

  // Ranking: Mobde3's engagement rate, so a post seen by many does not win on size alone.
  const ranked = posts.filter((post) => post.rate !== null);
  const unranked = posts.length - ranked.length;
  // Top and bottom never share a post: with few posts the top takes the better half.
  const size = Math.max(1, Math.min(5, Math.round(finite(rankSize) ?? 3)));
  const topCount = Math.min(size, Math.ceil(ranked.length / 2));
  const top = [...ranked].sort(byRateDesc).slice(0, topCount);
  const bottom = [...ranked].filter((post) => !top.includes(post)).sort(byRateAsc).slice(0, Math.min(size, ranked.length - topCount));

  // The content calendar: what was planned for the day, and what is planned for the next.
  const plans = (data.calendar ?? []).filter((plan) => plan?.scheduledAt);
  const dayPlans = plans.filter((plan) => cairoDay(new Date(plan.scheduledAt)) === day && plan.status !== 'cancelled' && plan.computedState !== 'cancelled');
  const planned = dayPlans.filter((plan) => plan.status !== 'draft' && plan.computedState !== 'draft');
  const publishedPlans = planned.filter((plan) => plan.computedState === 'published');
  const latePlans = planned.filter((plan) => STATE_LATE.has(plan.computedState));
  const nextPlans = plans.filter((plan) => cairoDay(new Date(plan.scheduledAt)) === nextDay && ['scheduled', 'approved', 'published'].includes(plan.status) && plan.computedState !== 'cancelled');

  const alerts = data.alerts ?? [];
  const brokenConnectors = (data.connectors ?? []).filter((connector) => connector.status && connector.status !== 'connected' && connector.platform !== 'website');

  /* ── the picture ── */
  const blocks = [];
  if (errors.posts) {
    blocks.push({ type: 'note', tone: 'bad', text: `تعذّر قراءة منشورات مبدع (${String(errors.posts).slice(0, 120)}) — أرقام المنشورات والتفاعل غير متاحة في هذا التقرير.` });
  }

  const statItems = [];
  if (!errors.posts) {
    statItems.push(
      { label: 'المنشورات', value: count(all.posts) },
      { label: 'المشاهدات', value: count(all.views) },
      { label: 'الوصول', value: count(all.reach) },
      { label: 'التفاعلات', value: count(all.interactions) },
      { label: 'معدل التفاعل', value: pct(all.rate, 2) },
    );
  }
  if (!errors.calendar) {
    statItems.push(
      { label: 'مخطط في التقويم', value: count(planned.length) },
      { label: 'متأخر منه', value: count(latePlans.length) },
      { label: `مجدول ${dayLabel(nextDay)}`, value: count(nextPlans.length) },
    );
  }
  if (statItems.length) blocks.push({ type: 'stats', title: `أرقام ${dayLabel(day)}`, items: statItems });

  if (!errors.posts && !posts.length) {
    blocks.push({ type: 'note', tone: 'info', text: `ما فيش منشورات اتنشرت يوم ${dayLabel(day)} على الحسابات المربوطة بمبدع.` });
  }

  if (perPlatform.length) {
    blocks.push({
      type: 'table',
      title: 'حسب المنصة',
      columns: ['المنصة', 'المنشورات', 'المشاهدات', 'الوصول', 'التفاعلات', 'معدل التفاعل'],
      rows: perPlatform.map((row) => [platformName(row.platform), count(row.posts), count(row.views), count(row.reach), count(row.interactions), pct(row.rate, 2)]),
    });
  }

  const rankRow = (post, index) => [
    String(index + 1),
    postLabel(post, multiAccount),
    count(post.actions),
    post.base ? `${count(post.base.value)} ${BASIS_AR[post.base.key]}` : '—',
    pct(post.rate, 2),
  ];
  const rankColumns = ['#', 'المنشور', 'التفاعلات', 'من', 'معدل التفاعل'];
  if (top.length) blocks.push({ type: 'table', title: 'الأعلى تفاعلًا (بمعدل التفاعل)', columns: rankColumns, rows: top.map(rankRow) });
  if (bottom.length) blocks.push({ type: 'table', title: 'الأقل تفاعلًا (بمعدل التفاعل)', columns: rankColumns, rows: bottom.map(rankRow) });

  // Every post, grouped by platform. A busy day moves the table to its own picture(s).
  const postRows = platforms.flatMap((group) =>
    group.posts.map((post) => [
      postLabel(post, multiAccount, 30),
      count(post.metrics.views),
      count(post.metrics.reach),
      count(post.metrics.likes),
      count(post.metrics.comments),
      count(post.metrics.shares),
      post.actions === null ? 'غير مقاس' : `${count(post.actions)} · ${pct(post.rate, 2)}`,
    ]),
  );
  const postColumns = ['المنشور', 'المشاهدات', 'الوصول', 'إعجاب', 'تعليق', 'مشاركة', 'التفاعلات · المعدل'];
  const ownPages = postRows.length > ONE_PAGE_ROWS;
  if (postRows.length && !ownPages) blocks.push({ type: 'table', title: 'كل منشورات اليوم حسب المنصة', columns: postColumns, rows: postRows });

  // How to read it: the definition, the fairness caveats.
  if (posts.length) {
    const hoursOld = posts.map((post) => msHours(readAt - post.at));
    const names = (rows) => rows.map((row) => platformName(row.platform)).join(' و');
    const noViews = perPlatform.filter((row) => row.views === null);
    const noReach = perPlatform.filter((row) => row.reach === null);
    const missing = [];
    if (noReach.length) missing.push(`${names(noReach)} لا يرسل وصول فيُحسب معدله من المشاهدات`);
    if (noViews.length) missing.push(`${names(noViews)} لا يرسل مشاهدات`);
    blocks.push({
      type: 'note',
      tone: 'info',
      text:
        'التفاعلات (كما يحسبها مبدع) = إجمالي التفاعل اللي ترسله المنصة، وإلا إعجاب + تعليق + مشاركة + حفظ. ' +
        `معدل التفاعل = التفاعلات كنسبة من الوصول.${missing.length ? ` ${missing.join('، ')}.` : ''}`,
    });
    const span = Math.min(...hoursOld) === Math.max(...hoursOld) ? `${Math.min(...hoursOld)}` : `${Math.min(...hoursOld)} إلى ${Math.max(...hoursOld)}`;
    blocks.push({
      type: 'note',
      tone: 'info',
      text:
        (Math.min(...hoursOld) < SETTLED_HOURS
          ? `عمر المنشورات وقت آخر قراءة ${span} ساعة، ومبدع يعتبر الأرقام مستقرة بعد يومين: المنشور الأحدث أخذ وقت أقل وأرقامه لسه بتزيد. `
          : `كل المنشورات عدّت اليومين اللي مبدع بيعتبر الأرقام بعدهم مستقرة. `) +
        `الترتيب بالمعدل مش بالعدد، عشان المنشور اللي وصل لناس أكتر ما ياخدش ميزة.${unranked ? ` ${unranked === 1 ? 'منشور واحد' : postsWord(unranked)} خارج الترتيب لأن معدله غير محسوب (بدون تفاعل أو وصول مقاس).` : ''}`,
    });
  }
  if (data.postsTruncated) blocks.push({ type: 'note', tone: 'warning', text: 'مبدع رجّع جزء من المنشورات بس (الحد 100 لكل قراءة) — العدد الفعلي ممكن يكون أكبر.' });

  if (errors.calendar) {
    blocks.push({ type: 'note', tone: 'warning', text: `تعذّر قراءة تقويم المحتوى (${String(errors.calendar).slice(0, 120)}) — المتأخر والمجدول غير ظاهرين.` });
  } else if (latePlans.length) {
    // One line per planned post: the same title at the same time on several platforms is one item.
    const groups = new Map();
    for (const plan of [...latePlans].sort((a, b) => String(a.scheduledAt).localeCompare(String(b.scheduledAt)))) {
      const title = clip(plan.title || plan.caption, 30);
      const time = cairoTime(new Date(plan.scheduledAt));
      const key = `${title}|${time}`;
      if (!groups.has(key)) groups.set(key, { title, time, platforms: [] });
      if (!groups.get(key).platforms.includes(plan.platform)) groups.get(key).platforms.push(plan.platform);
    }
    const list = [...groups.values()].map((group) => `«${group.title}» على ${group.platforms.map(platformName).join(' و')} (${group.time})`).join('، ');
    blocks.push({ type: 'note', tone: 'bad', text: `متأخر من خطة ${dayLabel(day)} (موعده عدّى ولم يتأكد نشره): ${list}` });
  }

  if (errors.alerts) {
    blocks.push({ type: 'note', tone: 'warning', text: `تعذّر قراءة تنبيهات مبدع (${String(errors.alerts).slice(0, 120)}).` });
  } else {
    const missedText = missedAlertsText(alerts);
    if (missedText) blocks.push({ type: 'note', tone: 'warning', text: missedText });
  }

  if (brokenConnectors.length) {
    const list = brokenConnectors.map((connector) => `${platformName(connector.platform)} (${connector.status === 'error' ? 'الربط متوقف' : 'غير مربوط'})`).join('، ');
    blocks.push({ type: 'note', tone: 'warning', text: `منصات مبدع مش بيقراها دلوقتي: ${list} — منشوراتها غير محسوبة هنا.` });
  }

  /* ── summary and chat text ── */
  const bestPlatform = [...perPlatform].filter((row) => row.rate !== null).sort((a, b) => b.rate - a.rate)[0];
  const worstPlatform = [...perPlatform].filter((row) => row.rate !== null).sort((a, b) => a.rate - b.rate)[0];
  const headline = errors.posts
    ? 'تعذّر قراءة المنشورات من مبدع.'
    : posts.length
      ? `${postsWord(all.posts)} على ${platformsWord(perPlatform.length)}: ${count(all.views)} مشاهدة، ${count(all.reach)} وصول، ${count(all.interactions)} تفاعل (معدل ${pct(all.rate, 2)}).`
      : 'ما فيش منشورات على الحسابات المربوطة.';
  const rankLine = top.length
    ? `الأعلى: ${platformName(top[0].platform)} «${clip(top[0].title, 30)}» ${pct(top[0].rate, 2)}${bottom.length ? ` — الأقل: ${platformName(bottom[0].platform)} «${clip(bottom[0].title, 30)}» ${pct(bottom[0].rate, 2)}` : ''}.`
    : null;

  let reading = null;
  if (bestPlatform && worstPlatform && bestPlatform.platform !== worstPlatform.platform) {
    reading = `قراءتي: ${platformName(bestPlatform.platform)} أعلى معدل تفاعل (${pct(bestPlatform.rate, 2)}) و${platformName(worstPlatform.platform)} الأقل (${pct(worstPlatform.rate, 2)})`;
    const mostViewed = [...perPlatform].filter((row) => row.views !== null).sort((a, b) => b.views - a.views)[0];
    if (mostViewed && mostViewed.platform === worstPlatform.platform) reading += ` رغم إنه الأعلى مشاهدات`;
    reading += '.';
  } else if (bestPlatform) {
    reading = `قراءتي: معدل التفاعل على ${platformName(bestPlatform.platform)} ${pct(bestPlatform.rate, 2)}.`;
  }

  const advice = [];
  if (latePlans.length) advice.push(`تابع ${postsWord(latePlans.length)} متأخر من خطة ${dayLabel(day)}`);
  if (brokenConnectors.some((connector) => connector.status === 'error')) advice.push(`صلّح ربط ${brokenConnectors.filter((connector) => connector.status === 'error').map((connector) => platformName(connector.platform)).join(' و')} عشان منشوراتها تتحسب`);
  const missedCount = alerts.filter((alert) => alert.kind === 'missed').length;
  if (missedCount) advice.push(`أكّد نشر أو اقفل ${count(missedCount)} تنبيه قديم في مبدع`);
  if (bestPlatform && worstPlatform && bestPlatform.platform !== worstPlatform.platform && worstPlatform.rate !== null && worstPlatform.rate < 1) {
    advice.push(`راجع صيغة المحتوى على ${platformName(worstPlatform.platform)} (معدل أقل من 1%)`);
  }
  const adviceLine = advice.length ? `التوصية: ${advice.slice(0, 3).join('؛ ')}.` : null;

  const summary = [headline, rankLine, reading, adviceLine].filter(Boolean);
  const page = {
    title: `منشورات مبدع — ${longDayLabel(day)}`,
    subtitle: `المنشورات المنشورة يوم ${dayLabel(day)} بتوقيت القاهرة على الحسابات المربوطة · آخر قراءة من المنصات ${dayLabel(cairoDay(readAt))} ${cairoTime(readAt)}`,
    summary,
    blocks: blocks.slice(0, 12),
  };

  const text = [`منشورات مبدع يوم ${longDayLabel(day)}: ${headline}`, rankLine, reading].filter(Boolean).join('\n');
  const pages = [page];
  if (ownPages) {
    const chunks = [];
    for (let index = 0; index < postRows.length; index += TABLE_ROWS) chunks.push(postRows.slice(index, index + TABLE_ROWS));
    for (const [index, rows] of chunks.entries()) {
      pages.push({
        title: `منشورات مبدع — ${longDayLabel(day)} (كل المنشورات${chunks.length > 1 ? ` ${index + 1} من ${chunks.length}` : ''})`,
        subtitle: page.subtitle,
        summary: index ? [] : [`${postsWord(postRows.length)} مرتبة حسب المنصة، بأرقام كل منشور كما قرأها مبدع.`],
        blocks: [{ type: 'table', title: 'كل منشورات اليوم حسب المنصة', columns: postColumns, rows }],
      });
    }
  }
  return { text, pages, figures: { all, perPlatform, top, bottom, planned: planned.length, published: publishedPlans.length, late: latePlans.length, next: nextPlans.length } };
}

/* ── build: read only ─────────────────────────────────────────────── */

const PLATFORMS = ['facebook', 'instagram', 'tiktok', 'snapchat', 'youtube', 'linkedin', 'website'];

async function readPosts(call, day) {
  // Mobde3 cuts its window on UTC days; a Cairo day spans two of them.
  const window = { from: addDays(day, -1), to: day };
  const first = await call('pulse_list_posts', { ...window, limit: 100 });
  if (!(finite(first?.total) > finite(first?.returned))) return { posts: first?.posts ?? [], truncated: false };
  const posts = [];
  let truncated = false;
  for (const platform of PLATFORMS) {
    const part = await call('pulse_list_posts', { ...window, platform, limit: 100 });
    posts.push(...(part?.posts ?? []));
    if (finite(part?.total) > finite(part?.returned)) truncated = true;
  }
  return { posts, truncated };
}

export default {
  id: 'mobde3',
  label: 'منشورات مبدع',
  describe: 'yesterday\'s posts on Mobde3 (Social Pulse) by platform, the most and least engaging by engagement rate, every post\'s metrics, and late/unconfirmed scheduled posts',
  async build({ call, now = new Date(), day = null, settings = {} }) {
    const reportDay = day || addDays(cairoDay(now), -1);
    const errors = {};
    const grab = async (key, run) => {
      try {
        return await run();
      } catch (error) {
        errors[key] = error?.message || 'error';
        return null;
      }
    };
    const [posts, overview, calendar, alerts] = await Promise.all([
      grab('posts', () => readPosts(call, reportDay)),
      grab('overview', () => call('pulse_overview', { from: reportDay, to: reportDay })),
      grab('calendar', () => call('pulse_calendar', { from: addDays(reportDay, -1), to: addDays(reportDay, 2), limit: 200 })),
      grab('alerts', () => call('pulse_alerts', {})),
    ]);
    return compose(
      {
        day: reportDay,
        now,
        posts: posts?.posts ?? [],
        postsTruncated: posts?.truncated ?? false,
        calendar: calendar?.posts ?? [],
        alerts: alerts?.alerts ?? [],
        connectors: overview?.connectors ?? [],
        errors,
      },
      { rankSize: settings?.rankSize },
    );
  },
};
