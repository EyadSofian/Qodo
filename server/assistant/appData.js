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
import { canOpenApp } from '../../shared/permissions.js';
import { PERIODS, resolvePeriod } from '../../shared/periods.js';

/** Dashboards change on a sync cadence, not per request — a short cache is plenty. */
const CACHE_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;
const cache = new Map();

async function fetchJson(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'Engosoft-Workspace/1.0' },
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
  if (!canOpenApp(user, 'insights')) {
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
  support_metrics: supportMetrics,
};

export const APP_DATA_LABELS = {
  insights_metrics: { ar: 'يقرأ أرقام التسويق والمبيعات', en: 'Reading marketing figures' },
  support_metrics: { ar: 'يقرأ أرقام خدمة العملاء', en: 'Reading support figures' },
};
