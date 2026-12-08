/**
 * Reading the numbers that live *inside* the sibling dashboards.
 *
 * Until now the assistant could only see workspace data (tasks, people, apps)
 * and had to answer "that figure is in the Insights Hub, go and open it". These
 * fetch the summary endpoints those dashboards already expose, so it can answer
 * the question instead of redirecting.
 *
 * Two things this deliberately does NOT do:
 *
 * 1. Pass the raw payload to the model. `/api/sales` alone is ~1 MB and
 *    `/api/overview` ~46 KB; that is both expensive and worse for accuracy than
 *    a small object of the figures a person actually asks about. Each fetch is
 *    reduced to a flat summary here.
 * 2. Invent a number when a dashboard is unreachable. Every failure returns an
 *    explicit `error`, which the model is instructed to relay rather than paper
 *    over.
 */

import { findOne } from '../store.js';
import { insightsTransport } from '../insightsTransport.js';
import { canOpenApp } from '../../shared/permissions.js';
import { departmentMayRead } from '../agent/departmentAccess.js';

/** The app tile, or the person's department (a marketing person reads campaigns whether or not the tile is on their home screen). */
const mayReadInsights = (user, endpoint) => canOpenApp(user, 'insights') || departmentMayRead(user, 'insights', endpoint);
import { PERIODS, resolvePeriod } from '../../shared/periods.js';

/** Dashboards change on a sync cadence, not per request — a short cache is plenty. */
const CACHE_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;
const cache = new Map();

async function fetchJson(url, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'error',
      headers: { Accept: 'application/json', 'User-Agent': 'Engosoft-Workspace/1.0', ...insightsTransport(url) },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const value = await response.json();
    cache.set(url, { at: Date.now(), value });
    return value;
  } finally {
    clearTimeout(timer);
  }
}

/** The registry is the source of truth for URLs, so an edited tile stays correct. */
async function appUrl(appId, fallback) {
  const app = await findOne('apps', (a) => a.id === appId);
  const base = (app?.url ?? fallback ?? '').replace(/\/$/, '');
  return base || null;
}

const round = (n, places = 2) =>
  typeof n === 'number' && Number.isFinite(n) ? Number(n.toFixed(places)) : null;

const seconds = (n) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.round(n / 60) : null;

/* ------------------------------------------------------------------ */

const money = (n) => round(n, 2);
const pct = (n) => round(n, 1);

/**
 * Marketing and sales figures for one exact period. The period is resolved
 * here (shared/periods.js, Cairo time) and sent to the dashboard; the answer
 * carries the period the dashboard says it computed (`appliedFilters`), the
 * comparison period, the changes against it, and the dashboard's own written
 * summary — so a figure is never paired with the wrong dates.
 */
export async function insightsMetrics(input, user, lang) {
  if (!mayReadInsights(user, '/api/overview')) {
    return { error: lang === 'en' ? 'You do not have access to Insights Hub.' : 'لا تملك صلاحية الوصول إلى Insights Hub.' };
  }
  const base = await appUrl('insights', 'https://engosoft-insights-hub-production.up.railway.app');
  if (!base) return { error: 'The Insights Hub app is not registered in the workspace.' };

  const period = resolvePeriod(input ?? {});
  const query = new URLSearchParams();
  if (period.from) {
    query.set('from', period.from);
    query.set('to', period.to);
  } else {
    query.set('range', 'all');
  }
  for (const key of ['course', 'platform', 'source']) {
    if (typeof input?.[key] === 'string' && input[key].trim()) query.set(key, input[key].trim().slice(0, 120));
  }

  let data;
  try {
    data = await fetchJson(`${base}/api/overview?${query}`);
  } catch (err) {
    return {
      error:
        lang === 'en'
          ? `Could not reach the Insights Hub (${err.message}). Do not guess a figure — say it is unavailable.`
          : `تعذّر الوصول إلى Insights Hub (${err.message}). لا تُخمّن رقماً — أخبر المستخدم أنه غير متاح.`,
    };
  }

  const t = data.totals ?? {};
  const applied = data.appliedFilters ?? {};
  const coverage = data.coverage ?? {};
  const dataUntil = [coverage.revenueDateMax, coverage.crmDateMax, coverage.adsDateMax].filter(Boolean).sort()[0] ?? null;
  const deltas = data.deltas ?? {};
  // Each figure carries its own change and meaning, so a change can never be
  // read against the wrong count (+148% belongs to active CRM leads, not all leads).
  const figure = (value, deltaKey, means, places = 2) => ({
    value: typeof value === 'number' ? round(value, places) : value ?? null,
    ...(deltaKey && typeof deltas[deltaKey] === 'number' ? { changeVsPreviousPercent: pct(deltas[deltaKey]) } : {}),
    means,
  });
  return {
    source: 'Insights Hub (/api/overview)',
    period: {
      from: applied.from ?? period.from,
      to: applied.to ?? period.to,
      label: period.label,
      asked: input?.period ?? (input?.from || input?.to ? 'custom' : input?.month ? 'month' : 'this_month (default)'),
      ...(applied.from && period.from && (applied.from !== period.from || applied.to !== period.to)
        ? { warning: `The dashboard computed ${applied.from} → ${applied.to}, not the requested ${period.from} → ${period.to}. Report the dashboard's dates.` }
        : {}),
    },
    comparedWith: data.prevComparable && data.prevRange ? { from: data.prevRange.from, to: data.prevRange.to, note: 'Every changeVsPreviousPercent is against this period.' } : null,
    filters: Object.fromEntries(['course', 'platform', 'source'].filter((key) => applied[key]).map((key) => [key, applied[key]])),
    currency: {
      code: 'USD',
      note: `All money is in US dollars; EGP and SAR are converted at ${applied.fxEgp ?? '50.5'} EGP and ${applied.fxSar ?? '3.7453'} SAR per dollar.`,
    },
    sales: {
      collectedRevenue: figure(t.accountingRevenue ?? t.revenue, 'accountingRevenue', 'التحصيل الفعلي — فلوس اتدفعت فعلًا (Odoo)، بتاريخ الدفع. ده «بعنا بكام».'),
      paidOrders: figure(t.orders, 'orders', 'عدد الأوردرات المدفوعة في الحسابات (مش صفقات الـ CRM).', 0),
      averageOrder: figure(t.avgOrder, 'avgOrder', 'متوسط قيمة الأوردر المدفوع.'),
      revenueFromAdCampaigns: figure(t.attributedRevenue, 'attributedRevenue', 'جزء التحصيل اللي متتبَّع لحملة إعلانية بعينها.'),
    },
    crm: {
      wonDeals: figure(t.won, 'won', 'صفقات Won في الـ CRM.', 0),
      lostDeals: figure(t.lost, 'lost', 'صفقات Lost في الـ CRM.', 0),
      activeCrmLeads: figure(t.crmLeads, 'crmLeads', 'ليدز شغالة في الـ CRM (من غير الـ Lost).', 0),
      allLeads: figure(t.totalLeads, 'totalLeads', 'كل الليدز = الشغالة + الـ Lost.', 0),
      winRatePercent: figure(t.conversionRate, 'conversionRate', 'Won ÷ كل الليدز، كنسبة مئوية.', 1),
      avgDaysToClose: figure(t.avgCloseDays, 'avgCloseDays', 'متوسط الأيام من الليد للـ Won.', 1),
      note: 'Won deals are CRM records; paid orders are accounting rows — different counts, never mixed.',
    },
    advertising: {
      spend: figure(t.spend, 'spend', 'صرف الإعلانات على كل المنصات.'),
      spendByPlatform: { meta: money(t.spendMeta), snapchat: money(t.spendSnap), tiktok: money(t.spendTikTok), google: money(t.spendGoogle) },
      leadsFromPlatforms: figure(t.platformLeads, 'platformLeads', 'ليدز سجّلتها منصات الإعلانات نفسها.', 0),
      costPerLead: figure(t.cpl, 'cpl', 'صرف الإعلانات ÷ الليدز.'),
      costPerWonDeal: figure(t.cpaWon, 'cpaWon', 'صرف الإعلانات ÷ صفقات الـ Won.'),
      adRoas: figure(t.attributedRoas, 'attributedRoas', 'العائد الإعلاني: التحصيل المتتبَّع لحملات ÷ الصرف. ده الـ ROAS الحقيقي.'),
      collectedRevenueToSpend: figure(t.roas, 'roas', 'كل التحصيل ÷ صرف الإعلانات — مش ROAS إعلاني، لإن فيه فلوس ماجتش من إعلانات.'),
      spendComplete: data.spendCoverage?.complete ?? null,
    },
    topCoursesByRevenue: (data.courseSales ?? []).slice(0, 6).map((course) => ({
      course: course.course,
      revenue: money(course.revenue),
      paidInvoices: course.paidInvoices ?? null,
      won: course.won ?? null,
      leads: course.leads ?? null,
      spend: money(course.spend),
    })),
    dashboardSummary: data.summary?.ar ?? data.summary?.en ?? null,
    freshness: {
      syncedAt: data.syncedAt ?? null,
      dataUntil,
      staleSources: data.staleTabs ?? [],
      fetchErrors: data.fetchErrors ?? [],
      note: dataUntil && period.to && dataUntil < period.to ? `Data only reaches ${dataUntil}; say the figures run to that date.` : undefined,
    },
  };
}

/* ── campaigns, from the same dashboard ──────────────────────────── */

const SORTS = { spend: 'spend', revenue: 'revenue', leads: 'crmLeads', won: 'won', roas: 'roas', cpl: 'cpl' };

function campaignRow(row, delivery) {
  const status = delivery?.[row.key];
  return {
    name: row.campaignName || row.name,
    platforms: row.platforms ?? [],
    course: row.course ?? null,
    objective: row.objective ?? null,
    ...(status
      ? { status: status.effectiveStatus ?? status.configuredStatus ?? null, serving: status.servingStatus ?? null, statusReason: status.statusReason ?? null }
      : {}),
    spend: money(row.spend),
    impressions: row.impressions ?? null,
    linkClicks: row.linkClicks ?? null,
    ctrLinkPercent: round(row.ctrLink, 2),
    leadsOnPlatform: row.platformLeads ?? null,
    leadsInCrm: row.crmLeads ?? null,
    won: row.won ?? null,
    lost: row.lost ?? null,
    paidInvoices: row.invoices ?? null,
    revenue: money(row.revenue),
    costPerLead: money(row.cpl),
    costPerWon: money(row.cpa),
    roas: round(row.roas, 2),
    deliveredFrom: row.spendDateMin || null,
    deliveredUntil: row.spendDateMax || null,
  };
}

/**
 * Campaigns for one exact period: which are running now (the ad platforms'
 * own ACTIVE status, as the dashboard checks it), and how every campaign did —
 * spend, leads, Won, collected revenue, CPL, ROAS — plus the dashboard's own
 * best, worst, zero-result and at-risk calls.
 */
export async function insightsCampaigns(input, user, lang) {
  if (!mayReadInsights(user, '/api/campaigns')) {
    return { error: lang === 'en' ? 'You do not have access to Insights Hub.' : 'لا تملك صلاحية الوصول إلى Insights Hub.' };
  }
  const base = await appUrl('insights', 'https://engosoft-insights-hub-production.up.railway.app');
  if (!base) return { error: 'The Insights Hub app is not registered in the workspace.' };
  const period = resolvePeriod(input ?? {});
  const query = new URLSearchParams();
  if (period.from) {
    query.set('from', period.from);
    query.set('to', period.to);
  } else {
    query.set('range', 'all');
  }
  for (const key of ['course', 'platform']) {
    if (typeof input?.[key] === 'string' && input[key].trim()) query.set(key, input[key].trim().slice(0, 120));
  }
  let data;
  try {
    data = await fetchJson(`${base}/api/campaigns?${query}`);
  } catch (err) {
    return { error: `Could not reach the Insights Hub campaigns (${err.message}). Do not guess — say it is unavailable.` };
  }
  const activity = data.activity ?? {};
  const delivery = activity.delivery ?? {};
  const scope = ['running', 'all'].includes(input?.scope) ? input.scope : 'running';
  const sortKey = SORTS[input?.sortBy] ?? 'spend';
  const limit = Math.min(Math.max(Number(input?.limit) || 30, 1), 60);
  const source = scope === 'running' ? activity.rows ?? [] : data.rows ?? [];
  const sorted = [...source].sort((a, b) => (sortKey === 'cpl' ? (a.cpl ?? Infinity) - (b.cpl ?? Infinity) : (b[sortKey] ?? 0) - (a[sortKey] ?? 0)));
  const named = (row) => (row ? { name: row.campaignName || row.name, course: row.course ?? null, spend: money(row.spend), leadsInCrm: row.crmLeads ?? null, won: row.won ?? null, revenue: money(row.revenue), roas: round(row.roas, 2) } : null);
  const applied = data.appliedFilters ?? {};
  return {
    source: 'Insights Hub (/api/campaigns)',
    period: { from: applied.from ?? period.from, to: applied.to ?? period.to, label: period.label },
    scope,
    running: {
      definition: 'Running = ACTIVE right now on the ad platform itself (Meta, TikTok, Google, Snapchat), as the dashboard checks it — not merely "spent in the period".',
      count: (activity.rows ?? []).length,
      byPlatform: Object.fromEntries((activity.platformHealth ?? []).map((platform) => [platform.platform, platform.ok ? platform.active ?? 0 : `not checked: ${platform.message || 'unavailable'}`])),
      checkedAt: activity.generatedAt ?? null,
    },
    // The dashboard's own verdicts first: for «أحسن / أسوأ حملة» this is the answer.
    headline: [
      `الشغال دلوقتي على المنصات: ${(activity.rows ?? []).length} حملة.`,
      activity.best ? `أحسن حملة حسب الداشبورد: ${activity.best.campaignName || activity.best.name} — تحصيل ${money(activity.best.revenue)} دولار في الفترة.` : null,
      activity.worst ? `أسوأ حملة حسب الداشبورد: ${activity.worst.campaignName || activity.worst.name} — صرفت ${money(activity.worst.spend)} دولار في الفترة وفلوسها مارجعتش.` : null,
      (activity.zeroResult ?? []).length ? `صرفت من غير ولا نتيجة: ${(activity.zeroResult ?? []).map((row) => row.campaignName || row.name).join('، ')}.` : null,
      (activity.atRisk ?? []).length ? `في خطر (عمرها ما باعت): ${(activity.atRisk ?? []).length} حملة.` : null,
    ].filter(Boolean),
    dashboardCalls: {
      note: 'These are the dashboard\'s own official calls among running campaigns with meaningful spend (at least $5–25 per platform). When asked for the best, worst, wasted or risky campaigns, report THESE first, by name and with their definition; any other angle (e.g. highest ROAS) comes after, labelled as your own view.',
      best: { definition: 'أحسن حملة = أعلى تحصيل فعلي في الفترة (ثم التحصيل على عمرها، ثم Won، ثم الليدز)، ومن غير الحملات اللي عمرها ما باعت.', campaign: named(activity.best) },
      worst: { definition: 'أسوأ حملة = أكتر فلوس اتصرفت عليها ومارجعتش (الصرف ناقص التحصيل على عمر الحملة).', campaign: named(activity.worst) },
      spentWithoutResult: { definition: 'صرفت مبلغ مؤثر في الفترة ومفيش ولا ليد ولا Won ولا فاتورة ولا تحصيل.', campaigns: (activity.zeroResult ?? []).map(named) },
      atRisk: { definition: 'في خطر = شغالة وبتصرف وعمرها ما باعت حاجة من أول ما اشتغلت.', campaigns: (activity.atRisk ?? []).map(named) },
    },
    campaigns: sorted.slice(0, limit).map((row) => campaignRow(row, delivery)),
    totalCampaigns: source.length,
    ...(source.length > limit ? { note: `Showing ${limit} of ${source.length}, sorted by ${input?.sortBy ?? 'spend'}. Ask with a higher limit or a course/platform filter for the rest.` } : {}),
    currency: 'USD (EGP and SAR converted at the dashboard rates).',
    caveat: 'Campaign revenue is collected revenue traced to that campaign; some collected revenue is not traced to any campaign, so ROAS understates the true return.',
  };
}

/* ── creatives (ads), from the same dashboard ──────────────────────── */

const clip = (text, length) => (typeof text === 'string' && text.trim() ? (text.length > length ? `${text.slice(0, length)}…` : text) : undefined);

/**
 * The ads people actually see, for one exact period: the creative (headline,
 * text, image or video link, the live post), its status and review, and what
 * it delivered — spend, leads, Won, collected revenue, ROAS. Sorted the way
 * the dashboard sorts them: Won, then CRM leads, then platform leads, then spend.
 */
export async function insightsCreatives(input, user, lang) {
  if (!mayReadInsights(user, '/api/ads-creatives')) {
    return { error: lang === 'en' ? 'You do not have access to Insights Hub.' : 'لا تملك صلاحية الوصول إلى Insights Hub.' };
  }
  const base = await appUrl('insights', 'https://engosoft-insights-hub-production.up.railway.app');
  if (!base) return { error: 'The Insights Hub app is not registered in the workspace.' };
  const period = resolvePeriod(input ?? {});
  const query = new URLSearchParams();
  if (period.from) {
    query.set('from', period.from);
    query.set('to', period.to);
  } else {
    query.set('range', 'all');
  }
  if (typeof input?.platform === 'string' && input.platform) query.set('platform', input.platform);
  const contains = (value, wanted) => !wanted || String(value || '').toLowerCase().includes(String(wanted).toLowerCase());
  let data;
  let failure = null;
  // The creative report reads the ad platforms live and is large; give it time,
  // and one more try — it sometimes drops the connection while Meta answers.
  for (let attempt = 0; attempt < 2 && !data; attempt += 1) {
    try {
      data = await fetchJson(`${base}/api/ads-creatives?${query}`, { timeoutMs: 150_000 });
    } catch (err) {
      failure = err;
    }
  }
  if (!data) {
    // Results per ad still come from the faster ads report — without the images.
    try {
      const ads = await fetchJson(`${base}/api/ads?${query}&grain=ad`, { timeoutMs: 60_000 });
      let rows = (ads.byAd ?? []).filter((row) => contains(row.campaignName, input?.campaign) && (contains(row.campaignName, input?.course) || contains(row.name, input?.course) || contains(row.course, input?.course)));
      rows = [...rows].sort((a, b) => (b.won ?? 0) - (a.won ?? 0) || (b.crmLeads ?? 0) - (a.crmLeads ?? 0) || (b.spend ?? 0) - (a.spend ?? 0));
      if (input?.sortBy && ['spend', 'revenue', 'crmLeads', 'won', 'roas'].includes(input.sortBy)) rows.sort((a, b) => (b[input.sortBy] ?? 0) - (a[input.sortBy] ?? 0));
      const limit = Math.min(Math.max(Number(input?.limit) || 12, 1), 50);
      return {
        source: 'Insights Hub (/api/ads, per ad)',
        imagesUnavailable: `The creative report (images, text, live post) did not answer just now (${failure?.message ?? 'no answer'}); these are the same ads' results from the ads report. Say the images could not be loaded right now and offer to try again in a minute.`,
        period: { from: ads.appliedFilters?.from ?? period.from, to: ads.appliedFilters?.to ?? period.to, label: period.label },
        total: rows.length,
        ads: rows.slice(0, limit).map((row) => ({
          ad: row.name,
          campaign: row.campaignName,
          adset: row.adsetName || undefined,
          platform: row.platforms?.[0],
          course: row.course || undefined,
          spend: money(row.spend),
          impressions: row.impressions ?? null,
          ctrLinkPercent: round(row.ctrLink, 2),
          leadsOnPlatform: row.platformLeads ?? null,
          leadsInCrm: row.crmLeads ?? null,
          won: row.won ?? null,
          revenue: money(row.revenue),
          costPerLead: money(row.cpl),
          roas: round(row.roas, 2),
        })),
        currency: 'USD',
      };
    } catch (err) {
      return { error: `Could not read the creatives or the ads report from the Insights Hub (${failure?.message ?? ''}; ${err.message}). Do not guess — say it is unavailable and offer to try again.` };
    }
  }
  let rows = (data.rows ?? []).filter(
    (row) =>
      contains(row.campaign, input?.campaign) &&
      (contains(row.campaign, input?.course) || contains(row.ad, input?.course) || contains(row.adset, input?.course)) &&
      (!input?.activeOnly || String(row.status || '').toUpperCase() === 'ACTIVE')
  );
  const sortBy = input?.sortBy;
  if (sortBy && ['spend', 'revenue', 'crmLeads', 'won', 'roas'].includes(sortBy)) rows = [...rows].sort((a, b) => (b[sortBy] ?? 0) - (a[sortBy] ?? 0));
  const limit = Math.min(Math.max(Number(input?.limit) || 12, 1), 50);
  const applied = data.appliedFilters ?? {};
  return {
    source: 'Insights Hub (/api/ads-creatives)',
    period: { from: applied.from ?? period.from, to: applied.to ?? period.to, label: period.label },
    total: rows.length,
    creatives: rows.slice(0, limit).map((row) => ({
      ad: row.ad,
      campaign: row.campaign,
      adset: row.adset || undefined,
      platform: row.platform,
      status: row.status || undefined,
      review: row.reviewStatus && row.reviewStatus !== 'APPROVED' ? `${row.reviewStatus}${row.reviewReason ? `: ${row.reviewReason}` : ''}` : undefined,
      type: row.mediaType || row.creativeType || undefined,
      headline: clip(row.headline, 160),
      text: clip(row.body, 280),
      image: row.imageUrl || row.thumbnailUrl || undefined,
      video: row.videoUrl || undefined,
      post: row.permalinkUrl || undefined,
      landingPage: row.landingPageUrl || undefined,
      spend: money(row.spend),
      impressions: row.impressions ?? null,
      ctrPercent: round(row.ctrAll, 2),
      leadsOnPlatform: row.platformLeads ?? null,
      leadsInCrm: row.crmLeads ?? null,
      won: row.won ?? null,
      revenue: money(row.revenue),
      roas: round(row.roas, 2),
    })),
    ...(rows.length > limit ? { note: `Showing ${limit} of ${rows.length}. Filter by campaign or course, or raise the limit.` } : {}),
    note2: 'Links (image, video, post) are the real assets: share them as they are so the person can open the creative.',
    currency: 'USD',
  };
}

export async function supportMetrics(_input, user, lang) {
  if (!canOpenApp(user, 'support')) {
    return { error: lang === 'en' ? 'You do not have access to Support Analytics.' : 'لا تملك صلاحية الوصول إلى تحليلات خدمة العملاء.' };
  }
  const base = await appUrl('support', 'https://chatwootdashpoard-production.up.railway.app');
  if (!base) return { error: 'The Support Analytics app is not registered in the workspace.' };

  let data;
  try {
    data = await fetchJson(`${base}/api/overview`);
  } catch (err) {
    return {
      error:
        lang === 'en'
          ? `Could not reach Support Analytics (${err.message}). Do not guess a figure — say it is unavailable.`
          : `تعذّر الوصول إلى تحليلات خدمة العملاء (${err.message}). لا تُخمّن رقماً — أخبر المستخدم أنه غير متاح.`,
    };
  }

  const k = data.kpis ?? {};
  return {
    source: 'Support Analytics (Chatwoot)',
    conversations: {
      total: k.totalConversations ?? null,
      openNow: k.openNow ?? null,
      awaitingReply: k.needsReply ?? null,
    },
    // Raw seconds are unreadable in an answer; minutes are what people say.
    responseTime: {
      averageMinutes: seconds(k.avgResponseSeconds),
      medianMinutes: seconds(k.medianResponseSeconds),
      note: 'Measured from assignment, not from the customer message.',
    },
    resolutionTime: { averageMinutes: seconds(k.avgResolutionSeconds) },
    slaBreaches: k.slaBreaches ?? null,
    campaigns: { sent: k.campaignsSent ?? null, replies: k.campaignReplies ?? null },
  };
}

export const APP_DATA_TOOLS = [
  {
    name: 'insights_metrics',
    description:
      'Marketing and sales figures from the Insights Hub dashboard: ad spend across Meta and Snapchat, ' +
      'impressions, clicks, CPC, leads, won and lost deals, conversion rate and revenue. ' +
      'Call this for any question about advertising cost, lead volume, sales performance or revenue ("بعنا بكام"). ' +
      'Always say which period: a named period, a month (YYYY-MM) or exact from/to dates; with none it reads this month to date. ' +
      'Report the period it returns, the basis and currency it states, and the comparison with the previous period. ' +
      'These are live figures — never answer such a question from memory, and never add or recompute them.',
    input_schema: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: PERIODS, description: 'Named period, resolved in Cairo time (weeks run Saturday → Friday).' },
        month: { type: 'string', description: 'A whole month, YYYY-MM.' },
        from: { type: 'string', description: 'Start date, YYYY-MM-DD (with to).' },
        to: { type: 'string', description: 'End date, YYYY-MM-DD.' },
        course: { type: 'string', description: 'Optional: one course, as the dashboard names it (e.g. PMP).' },
        platform: { type: 'string', enum: ['meta', 'snapchat', 'tiktok', 'google', 'chatgpt'], description: 'Optional: one ad platform.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'insights_campaigns',
    description:
      'Ad campaigns from the Insights Hub for one exact period: which campaigns are running now (their ACTIVE status on Meta, TikTok, Google, Snapchat) ' +
      'and how each did — spend, platform and CRM leads, Won, paid invoices, collected revenue, cost per lead, cost per Won, ROAS — plus the dashboard\'s ' +
      'best, worst, spent-without-result and at-risk campaigns in "headline" and "dashboardCalls" — for «أحسن / أسوأ حملة» that IS the answer (the dashboard\'s own ranking), whatever scope you read. ' +
      'Use it for «إيه الحملات الشغالة»، «أحسن حملة»، «حملات بتصرف من غير نتيجة», ' +
      'or one course\'s campaigns. scope "running" (default) = active now; "all" = every campaign that spent in the period.',
    input_schema: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: PERIODS },
        month: { type: 'string', description: 'YYYY-MM' },
        from: { type: 'string', description: 'YYYY-MM-DD' },
        to: { type: 'string', description: 'YYYY-MM-DD' },
        scope: { type: 'string', enum: ['running', 'all'] },
        course: { type: 'string', description: 'Optional: one course as the dashboard names it (PMP, CFM, BIM…).' },
        platform: { type: 'string', enum: ['meta', 'snapchat', 'tiktok', 'google'] },
        sortBy: { type: 'string', enum: Object.keys(SORTS) },
        limit: { type: 'integer', minimum: 1, maximum: 60 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'insights_creatives',
    description:
      'The ads / creatives from the Insights Hub for one exact period: each ad with its campaign, status and review, headline and text, the image or video ' +
      'and the live post link, and what it delivered (spend, leads, Won, collected revenue, ROAS). Sorted by Won, then leads, then spend. ' +
      'Use it for «أحسن كرييتيف», «الإعلانات الشغالة», «ورّيني إعلانات حملة كذا». It reads the ad platforms live, so it can take up to a minute or two.',
    input_schema: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: PERIODS },
        month: { type: 'string', description: 'YYYY-MM' },
        from: { type: 'string', description: 'YYYY-MM-DD' },
        to: { type: 'string', description: 'YYYY-MM-DD' },
        campaign: { type: 'string', description: 'Part of a campaign name, as insights_campaigns returned it.' },
        course: { type: 'string', description: 'A course name that appears in the campaign or ad name (PMP, CFM…).' },
        platform: { type: 'string', enum: ['meta', 'snapchat', 'tiktok', 'google'] },
        activeOnly: { type: 'boolean', description: 'Only ads whose status is ACTIVE.' },
        sortBy: { type: 'string', enum: ['spend', 'revenue', 'crmLeads', 'won', 'roas'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'support_metrics',
    description:
      'Customer-service figures from the Support Analytics dashboard: conversation volume, how many are ' +
      'open or awaiting a reply, response and resolution times, SLA breaches and campaign replies. ' +
      'Call this for any question about customer support load, response speed or service level.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

export const APP_DATA_EXECUTORS = {
  insights_metrics: insightsMetrics,
  insights_campaigns: insightsCampaigns,
  insights_creatives: insightsCreatives,
  support_metrics: supportMetrics,
};

export const APP_DATA_LABELS = {
  insights_campaigns: { ar: 'يقرأ الحملات الإعلانية', en: 'Reading ad campaigns' },
  insights_creatives: { ar: 'يقرأ الإعلانات والكرييتيف', en: 'Reading the ads' },
  insights_metrics: { ar: 'يقرأ أرقام التسويق والمبيعات', en: 'Reading marketing figures' },
  support_metrics: { ar: 'يقرأ أرقام خدمة العملاء', en: 'Reading support figures' },
};
