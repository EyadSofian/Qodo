/**
 * تقرير التسويق اليومي في صورة واحدة (طلب طه عارف).
 *
 * One picture about one Cairo day (default: yesterday), read from the Insights
 * Hub exactly as its own pages show it:
 *
 *   /api/overview  (day, and the day before)  headline totals and their change
 *   /api/campaigns (day)                      every campaign: spend, CRM leads,
 *                                             attributed revenue, course, and
 *                                             each running campaign's lifetime
 *
 * Bases (the dashboard's own, nothing re-attributed here):
 *   - spend: the ad platforms, by ad date; USD (EGP/SAR at the dashboard rate).
 *   - campaign leads: CRM leads linked to the campaign (Lost included), the
 *     dashboard's crmLeads column; the headline CPL is the dashboard's own
 *     (spend ÷ the platforms' reported leads) and says so.
 *   - campaign revenue: Accounting «USD Paid» on paid invoices dated by Payment
 *     Date, tied to the campaign through its lead — the dashboard's attribution.
 *     Summed over the ad campaigns of the day it equals the overview's
 *     attributedRevenue, and revenue ÷ spend is its attributedRoas.
 *
 * Which campaigns are "best", which platforms are best/worst and which
 * campaigns need intervention are decided by the explicit rules below
 * (DEFAULTS, overridable through settings.marketing), and the picture states them.
 */

import { addDays, cairoDay, change, count, finite, longDayLabel, dayLabel, usd } from './common.js';

/* ── adjustable numbers (settings override any of them) ───────────── */

export const DEFAULTS = {
  minSpend: 10, // a campaign must have spent at least this in the day to be judged
  cplMultiple: 2, // CRM cost per lead ≥ this × its platform's average that day
  neverSoldSpend: 150, // lifetime spend with no collected dollar at all
  weakRoasSpend: 500, // lifetime spend above which a lifetime ROAS < 1 is flagged
  bestMinLeads: 3, // a zero-revenue campaign ranks on CPL only with this many leads
  bestCount: 3,
  campaignRows: 8,
  interventionRows: 6,
};

const PLATFORM = { meta: 'Meta', tiktok: 'TikTok', google: 'Google', snapchat: 'Snapchat', chatgpt: 'ChatGPT' };
const platformName = (key) => PLATFORM[key] ?? String(key || '—');

const clean = (name) => String(name ?? '').replace(/[‎‏‪-‮]/g, '').replace(/\s+/g, ' ').trim();
const clip = (name, max = 30) => {
  const text = clean(name);
  return text.length > max ? `${text.slice(0, max - 1).trim()}…` : text;
};
/** ROAS as a plain figure («0.83»); the column or label says it is ROAS. */
const roas = (value) => {
  const n = finite(value);
  return n === null ? '—' : String(Number(n.toFixed(2)));
};
const ratio = (part, whole) => {
  const a = finite(part);
  const b = finite(whole);
  return a === null || b === null || b === 0 ? null : a / b;
};

/* ── campaigns of the day ─────────────────────────────────────────── */

/**
 * The ad campaigns of the day (those the ad platforms report: they carry a
 * platform), with their figures as the dashboard gives them. Rows without a
 * platform are CRM campaign tags (organic, or ad campaigns that did not run
 * that day): their revenue is reported apart, never inside campaign ROAS.
 */
export function dayCampaigns(campaigns) {
  const rows = Array.isArray(campaigns?.rows) ? campaigns.rows : [];
  const lifetime = campaigns?.activity?.lifetime ?? {};
  const ads = [];
  let otherRevenue = 0;
  for (const row of rows) {
    const platforms = Array.isArray(row.platforms) ? row.platforms.filter(Boolean) : [];
    const spend = finite(row.spend) ?? 0;
    const leads = finite(row.crmLeads) ?? 0;
    const revenue = finite(row.revenue) ?? 0;
    if (!platforms.length) {
      otherRevenue += revenue;
      continue;
    }
    if (spend <= 0 && leads <= 0 && revenue <= 0) continue;
    const life = lifetime[row.key] ?? lifetime[row.campaignKey] ?? null;
    ads.push({
      key: row.key ?? row.campaignKey,
      name: clean(row.campaignName || row.name),
      course: row.course ? String(row.course) : null,
      platform: platforms.length === 1 ? platforms[0] : platforms.join('+'),
      objective: row.objective ?? null,
      spend,
      leads,
      revenue,
      cpl: ratio(spend, leads),
      roas: ratio(revenue, spend),
      lifetime: life
        ? { spend: finite(life.spend) ?? 0, revenue: finite(life.revenue) ?? 0, roas: ratio(life.revenue, life.spend), firstSpendDate: life.firstSpendDate ?? null }
        : null,
    });
  }
  ads.sort((a, b) => b.spend - a.spend || b.revenue - a.revenue || b.leads - a.leads);
  return { ads, otherRevenue };
}

/** Per platform: spend, CRM leads, cost per CRM lead, attributed revenue, ROAS. */
export function platformTotals(ads) {
  const byPlatform = new Map();
  for (const ad of ads) {
    const entry = byPlatform.get(ad.platform) ?? { platform: ad.platform, spend: 0, leads: 0, revenue: 0, campaigns: 0 };
    entry.spend += ad.spend;
    entry.leads += ad.leads;
    entry.revenue += ad.revenue;
    entry.campaigns += 1;
    byPlatform.set(ad.platform, entry);
  }
  return [...byPlatform.values()]
    .map((entry) => ({ ...entry, cpl: ratio(entry.spend, entry.leads), roas: ratio(entry.revenue, entry.spend) }))
    .sort((a, b) => b.spend - a.spend);
}

/**
 * Best and worst platform by leads (lowest / highest cost per CRM lead; spend
 * with no lead is the worst) and by return (highest / lowest ROAS; ties at the
 * bottom go to every platform sharing it). Only platforms that spent count.
 */
export function platformVerdicts(platforms) {
  const spent = platforms.filter((p) => p.spend > 0);
  if (spent.length < 2) return null;
  const cplKey = (p) => (p.leads > 0 ? p.cpl : Infinity);
  const byCpl = [...spent].sort((a, b) => cplKey(a) - cplKey(b) || b.leads - a.leads);
  const roasKey = (p) => p.roas ?? 0;
  const byRoas = [...spent].sort((a, b) => roasKey(b) - roasKey(a) || b.revenue - a.revenue);
  const worstCpl = cplKey(byCpl.at(-1));
  const worstRoas = roasKey(byRoas.at(-1));
  return {
    bestLeads: cplKey(byCpl[0]) === Infinity ? null : byCpl[0],
    worstLeads: byCpl.filter((p) => cplKey(p) === worstCpl && p !== byCpl[0]),
    bestReturn: roasKey(byRoas[0]) > 0 ? byRoas[0] : null,
    worstReturn: byRoas.filter((p) => roasKey(p) === worstRoas && p !== byRoas[0]),
  };
}

/**
 * Best course-linked campaigns of the day: attributed revenue first; then,
 * for campaigns with no revenue, the lowest cost per CRM lead among those that
 * brought at least `bestMinLeads` leads.
 */
export function bestCampaigns(ads, options = DEFAULTS) {
  const linked = ads.filter((ad) => ad.course && ad.spend > 0);
  const earners = linked.filter((ad) => ad.revenue > 0).sort((a, b) => b.revenue - a.revenue || (b.roas ?? 0) - (a.roas ?? 0));
  const cheap = linked
    .filter((ad) => ad.revenue <= 0 && ad.leads >= options.bestMinLeads)
    .sort((a, b) => a.cpl - b.cpl || b.leads - a.leads);
  return [...earners, ...cheap].slice(0, options.bestCount);
}

/**
 * Campaigns that need intervention, each with every rule it breaks (judged
 * only for campaigns that spent at least `minSpend` in the day):
 *   noLeads   a leads campaign that brought 0 CRM leads
 *   costly    cost per CRM lead ≥ cplMultiple × its platform's average that day
 *   neverSold lifetime spend ≥ neverSoldSpend and not one collected dollar
 *   weakRoas  lifetime spend ≥ weakRoasSpend and lifetime ROAS below 1
 */
export function interventions(ads, platforms, options = DEFAULTS) {
  const average = new Map(platforms.map((p) => [p.platform, p.cpl]));
  const out = [];
  for (const ad of ads) {
    if (ad.spend < options.minSpend) continue;
    const reasons = [];
    const leadsCampaign = !ad.objective || ad.objective === 'leads';
    if (leadsCampaign && ad.leads === 0) reasons.push({ rule: 'noLeads', text: 'ولا ليد CRM رغم الصرف' });
    const avg = average.get(ad.platform);
    if (leadsCampaign && ad.leads > 0 && avg && ad.cpl >= options.cplMultiple * avg) {
      reasons.push({ rule: 'costly', text: `ليد بـ ${usd(ad.cpl)} = ${Number((ad.cpl / avg).toFixed(1))} ضعف متوسط ${platformName(ad.platform)}` });
    }
    const life = ad.lifetime;
    if (life && life.spend >= options.neverSoldSpend && life.revenue <= 0) {
      reasons.push({ rule: 'neverSold', text: `${usd(life.spend)} على عمرها بلا بيع` });
    } else if (life && life.spend >= options.weakRoasSpend && life.roas !== null && life.roas < 1) {
      reasons.push({ rule: 'weakRoas', text: `ROAS عمرها ${roas(life.roas)} (${usd(life.spend)})` });
    }
    if (reasons.length) out.push({ ...ad, reasons });
  }
  return out.sort((a, b) => b.spend - a.spend);
}

/* ── the page ─────────────────────────────────────────────────────── */

/** «حملة واحدة»، «حملتين»، «3 حملات»، «11 حملة». */
export function campaignsText(n) {
  if (n === 1) return 'حملة واحدة';
  if (n === 2) return 'حملتين';
  return `${count(n)} ${n >= 3 && n <= 10 ? 'حملات' : 'حملة'}`;
}

const stat = (label, value, changeValue) => ({ label, value, ...(changeValue === null || changeValue === undefined ? {} : { change: changeValue }) });

/**
 * data = { day, prevDay, overview, previous, campaigns, errors: { overview?, previous?, campaigns? } }
 *   overview / previous: the `data` of /api/overview for the day / the day before
 *   campaigns: the `data` of /api/campaigns for the day
 * → { text, pages: [page] }
 */
export function compose(data, options = {}) {
  const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options ?? {}).filter(([key, value]) => key in DEFAULTS && finite(value) !== null && finite(value) >= 0).map(([key, value]) => [key, finite(value)])) };
  const { day, prevDay } = data;
  const errors = data.errors ?? {};
  const t = data.overview?.totals ?? null;
  const p = data.previous?.totals ?? null;
  const blocks = [];
  const warnings = [];
  const d = (key) => (t && p ? change(t[key], p[key]) : null);

  // 1–2. Headline totals (the overview of the day; change vs the day before).
  if (t) {
    blocks.push({
      type: 'stats',
      title: `الإعلانات والليدز · مقارنة بيوم ${dayLabel(prevDay)}`,
      items: [
        stat('الصرف الإعلاني', usd(t.spend), d('spend')),
        stat('الانطباعات', count(t.impressions), d('impressions')),
        stat('النقرات', count(t.clicksAll), d('clicksAll')),
        stat(p ? `CPC · قبله ${usd(p.cpc)}` : 'CPC', usd(t.cpc)),
        stat('ليدز CRM (كلها)', count(t.totalLeads), d('totalLeads')),
        stat('ليدز المنصات', count(t.platformLeads), d('platformLeads')),
        stat(p ? `تكلفة ليد المنصة · قبله ${usd(p.cpl)}` : 'تكلفة ليد المنصة', usd(t.cpl)),
        stat('صفقات Won', count(t.won), d('won')),
      ],
    });
    blocks.push({
      type: 'stats',
      title: 'العائد',
      items: [
        stat('التحصيل الفعلي', usd(t.accountingRevenue ?? t.revenue), d('accountingRevenue')),
        stat('إيراد الحملات', usd(t.attributedRevenue), d('attributedRevenue')),
        stat('ROAS الحملات', `${roas(t.attributedRoas)}×`, d('attributedRoas')),
        stat('التحصيل ÷ الصرف', `${roas(t.roas)}×`, d('roas')),
      ],
    });
  } else {
    warnings.push(`الإجماليات (صفحة تحليلات البيزنس) ما اتقريتش${errors.overview ? `: ${errors.overview}` : ''}.`);
  }
  if (t && !p) warnings.push(`أرقام يوم ${dayLabel(prevDay)} ما اتقريتش، فالمقارنة مش موجودة.`);

  // 3–6. Campaigns: best, spend vs revenue, platforms, interventions.
  let ads = [];
  let platforms = [];
  let verdicts = null;
  let best = [];
  let flagged = [];
  let otherRevenue = 0;
  if (data.campaigns) {
    ({ ads, otherRevenue } = dayCampaigns(data.campaigns));
    platforms = platformTotals(ads);
    verdicts = platformVerdicts(platforms);
    best = bestCampaigns(ads, o);
    flagged = interventions(ads, platforms, o);

    if (best.length) {
      blocks.push({
        type: 'table',
        title: 'أفضل الحملات المرتبطة بالكورسات',
        columns: ['#', 'الحملة', 'الكورس', 'ليه'],
        rows: best.map((ad, index) => [
          String(index + 1),
          clip(ad.name),
          ad.course,
          ad.revenue > 0 ? `إيراد ${usd(ad.revenue)} من صرف ${usd(ad.spend)} (ROAS ${roas(ad.roas)})` : `${count(ad.leads)} ليد CRM بـ ${usd(ad.cpl)} لليد`,
        ]),
      });
    }

    const spent = ads.filter((ad) => ad.spend > 0);
    if (ads.length) {
      const shown = ads.slice(0, o.campaignRows);
      const rest = ads.slice(o.campaignRows);
      const sum = (list, key) => list.reduce((total, ad) => total + ad[key], 0);
      const rows = shown.map((ad) => [clip(ad.name, 28), ad.course ?? '—', usd(ad.spend), count(ad.leads), usd(ad.revenue), roas(ad.roas)]);
      if (rest.length) rows.push([`+${count(rest.length)} حملة أخرى`, '', usd(sum(rest, 'spend')), count(sum(rest, 'leads')), usd(sum(rest, 'revenue')), roas(ratio(sum(rest, 'revenue'), sum(rest, 'spend')))]);
      rows.push([`الإجمالي (${campaignsText(spent.length)} صرفت)`, '', usd(sum(ads, 'spend')), count(sum(ads, 'leads')), usd(sum(ads, 'revenue')), roas(ratio(sum(ads, 'revenue'), sum(ads, 'spend')))]);
      blocks.push({ type: 'table', title: 'صرف كل حملة مقابل إيرادها', columns: ['الحملة', 'الكورس', 'الصرف', 'ليدز CRM', 'الإيراد', 'ROAS'], rows });
    } else {
      warnings.push(`ما فيش حملة إعلانية صرفت يوم ${dayLabel(day)}.`);
    }

    if (platforms.length) {
      blocks.push({
        type: 'table',
        title: 'المنصات',
        columns: ['المنصة', 'الصرف', 'ليدز CRM', 'تكلفة ليد CRM', 'الإيراد', 'ROAS'],
        rows: platforms.map((pl) => [platformName(pl.platform), usd(pl.spend), count(pl.leads), usd(pl.cpl), usd(pl.revenue), roas(pl.roas)]),
      });
      if (verdicts) {
        const names = (list) => list.map((pl) => platformName(pl.platform)).join(' و');
        const parts = [];
        if (verdicts.bestLeads) parts.push(`الأفضل في الليدز: ${platformName(verdicts.bestLeads.platform)} (ليد بـ ${usd(verdicts.bestLeads.cpl)})`);
        if (verdicts.worstLeads.length) {
          const w = verdicts.worstLeads[0];
          parts.push(`الأضعف: ${names(verdicts.worstLeads)} (${w.leads > 0 ? `ليد بـ ${usd(w.cpl)}` : `صرف ${usd(w.spend)} من غير ليد`})`);
        }
        if (verdicts.bestReturn) parts.push(`الأفضل في العائد: ${platformName(verdicts.bestReturn.platform)} (ROAS ${roas(verdicts.bestReturn.roas)})`);
        else parts.push('ولا منصة جابت إيراد مرتبط بحملاتها في اليوم');
        if (verdicts.bestReturn && verdicts.worstReturn.length) parts.push(`الأضعف: ${names(verdicts.worstReturn)} (ROAS ${roas(verdicts.worstReturn[0].roas ?? 0)})`);
        blocks.push({ type: 'note', tone: 'info', text: `${parts.join(' · ')}.` });
      }
    }

    if (flagged.length) {
      const shown = flagged.slice(0, o.interventionRows);
      const rows = shown.map((ad) => [clip(ad.name, 26), platformName(ad.platform), usd(ad.spend), ad.reasons.map((r) => r.text).join('؛ ')]);
      if (flagged.length > shown.length) rows.push([`+${count(flagged.length - shown.length)} حملة أخرى`, '', usd(flagged.slice(o.interventionRows).reduce((s, ad) => s + ad.spend, 0)), '']);
      blocks.push({ type: 'table', title: `حملات محتاجة تدخل (${count(flagged.length)})`, columns: ['الحملة', 'المنصة', 'صرف اليوم', 'السبب'], rows });
    } else if (ads.length) {
      blocks.push({ type: 'note', tone: 'good', text: 'ولا حملة عدّت قواعد التدخل في اليوم.' });
    }
    if (ads.length) {
      blocks.push({
        type: 'note',
        tone: 'warning',
        text:
          `قواعد التدخل (لحملة صرفت ${usd(o.minSpend)} أو أكتر في اليوم): ① هدفها ليدز وجابت 0 ليد CRM ② تكلفة ليد CRM ≥ ${o.cplMultiple} ضعف متوسط منصتها في نفس اليوم ` +
          `③ صرفت ${usd(o.neverSoldSpend)} أو أكتر على عمرها ومحصّلتش ولا دولار ④ صرفت ${usd(o.weakRoasSpend)} أو أكتر على عمرها وROAS عمرها أقل من 1.`,
      });
    }
  } else {
    warnings.push(`صفحة الحملات ما اتقريتش${errors.campaigns ? `: ${errors.campaigns}` : ''}، فمفيش جدول حملات ولا منصات ولا تدخلات.`);
  }

  // Freshness and the bases.
  if (data.overview?.spendCoverage && data.overview.spendCoverage.complete === false) warnings.push('بيانات الصرف لليوم ده لسه مش كاملة على الداشبورد، فالأرقام ممكن تتغير.');
  if (Array.isArray(data.overview?.fetchErrors) && data.overview.fetchErrors.length) warnings.push(`الداشبورد بلّغ عن مصادر ما اتقريتش: ${data.overview.fetchErrors.length}.`);
  blocks.push({
    type: 'note',
    tone: 'info',
    text:
      'الأساس: الصرف من المنصات بتاريخ الإعلان. ليدز CRM = الليدز المربوطة بالحملة (منها الـ Lost). ' +
      'الإيراد = USD Paid لفواتير مدفوعة بتاريخ الدفع ومربوطة بالحملة عن طريق الليد، حسب الداشبورد. ROAS = الإيراد ÷ الصرف. كل المبالغ بالدولار.',
  });
  const rest = t ? (finite(t.accountingRevenue ?? t.revenue) ?? 0) - (finite(t.attributedRevenue) ?? 0) : 0;
  if (t && data.campaigns && rest > 0.5) {
    const tagged = Math.min(otherRevenue, rest);
    blocks.push({
      type: 'note',
      tone: 'info',
      text:
        `باقي التحصيل ${usd(rest)} مش داخل في ROAS الحملات: ${usd(tagged)} من ليدز حملات ما صرفتش في اليوم (قديمة أو أورجانيك)` +
        `${rest - tagged > 0.5 ? ` و${usd(rest - tagged)} من غير حملة` : ''}.`,
    });
  }
  for (const warning of warnings.reverse()) blocks.unshift({ type: 'note', tone: 'warning', text: warning });

  // Summary and the chat text.
  const summary = [];
  const textLines = [];
  if (t) {
    const sc = d('spend');
    const collected = finite(t.accountingRevenue ?? t.revenue) ?? 0;
    summary.push(
      `صرفنا ${usd(t.spend)}${sc === null ? '' : ` (${sc >= 0 ? '+' : ''}${sc}% عن ${dayLabel(prevDay)})`}، وجالنا ${count(t.totalLeads)} ليد في الـ CRM${collected > 0 ? `، والتحصيل الفعلي ${usd(collected)} — منه ${usd(t.attributedRevenue)} مرتبط بحملات صرفت في اليوم (ROAS الحملات ${roas(t.attributedRoas)})` : '، ومفيش تحصيل مسجّل في اليوم'}.`,
    );
    textLines.push(
      `تقرير التسويق — ${longDayLabel(day)}: صرف ${usd(t.spend)}${sc === null ? '' : ` (${sc >= 0 ? '+' : ''}${sc}% عن اليوم اللي قبله)`}، ${count(t.totalLeads)} ليد CRM${collected > 0 ? `، تحصيل فعلي ${usd(collected)} منه ${usd(t.attributedRevenue)} من الحملات (ROAS ${roas(t.attributedRoas)})` : '، ومفيش تحصيل مسجّل في اليوم'}.`,
    );
  }
  if (best[0]) {
    const top = best[0];
    const why = top.revenue > 0 ? `إيراد ${usd(top.revenue)} من صرف ${usd(top.spend)}` : `${count(top.leads)} ليد بـ ${usd(top.cpl)} لليد`;
    const platformLine = verdicts
      ? ` أفضل منصة في الليدز: ${verdicts.bestLeads ? platformName(verdicts.bestLeads.platform) : '—'}، وفي العائد: ${verdicts.bestReturn ? platformName(verdicts.bestReturn.platform) : 'ولا واحدة'}.`
      : '';
    textLines.push(`أحسن حملة: ${clip(top.name, 40)} (${top.course}) — ${why}.${platformLine}`);
  }
  if (data.campaigns && ads.length) {
    const totalSpend = ads.reduce((s, ad) => s + ad.spend, 0);
    const flaggedSpend = flagged.reduce((s, ad) => s + ad.spend, 0);
    const reading = flagged.length
      ? `قراءتي: ${campaignsText(flagged.length)} محتاجة تدخل صرفت ${usd(flaggedSpend)} في اليوم (${Math.round((flaggedSpend / totalSpend) * 100)}% من الصرف) — أكبرها ${clip(flagged[0].name, 34)}: ${flagged[0].reasons[0].text}.`
      : 'قراءتي: ولا حملة عدّت قواعد التدخل في اليوم.';
    summary.push(reading);
    textLines.push(reading);
  }
  if (!textLines.length) textLines.push(`تقرير التسويق — ${longDayLabel(day)}: الداشبورد ما ردّش، فمفيش أرقام المرة دي.`);

  const page = {
    title: `تقرير التسويق اليومي — ${dayLabel(day)}`,
    subtitle: `${longDayLabel(day)} (يوم واحد بتوقيت القاهرة) · المقارنة بيوم ${dayLabel(prevDay)} · بالدولار`,
    summary: summary.length ? summary : [`ما قدرناش نقرا أرقام يوم ${dayLabel(day)} من الداشبورد.`],
    blocks: blocks.slice(0, 12),
  };
  return { text: textLines.slice(0, 4).join('\n'), pages: [page] };
}

/* ── fetching ─────────────────────────────────────────────────────── */

/** insights_get answer → the endpoint's own JSON (`data`), or a thrown error. */
function endpointData(answer, endpoint) {
  if (answer && typeof answer === 'object' && answer.httpStatus && Number(answer.httpStatus) >= 400) {
    throw new Error(`${endpoint} answered HTTP ${answer.httpStatus}`);
  }
  const value = answer && typeof answer === 'object' && 'data' in answer ? answer.data : answer;
  if (!value || typeof value !== 'object') throw new Error(`${endpoint}: unexpected answer`);
  return value;
}

const reason = (error) => String(error?.message || error || 'error').slice(0, 120);

export default {
  id: 'marketing',
  label: 'تقرير التسويق اليومي',
  describe:
    'daily marketing report in one picture (yesterday, Cairo): ad spend, leads, collected and campaign revenue with ROAS vs the day before; best course-linked campaigns, spend vs revenue per campaign, best/worst platforms, and campaigns that need intervention with the reason',
  async build({ call, now = new Date(), day = null, settings = {} }) {
    const reportDay = day ?? addDays(cairoDay(now), -1);
    const prevDay = addDays(reportDay, -1);
    const read = (endpoint, from, extra = {}) =>
      call('insights_get', { endpoint, params: { from, to: from }, limit: 1000, ...extra }).then((answer) => endpointData(answer, endpoint));
    const [overview, previous, campaigns] = await Promise.allSettled([
      read('/api/overview', reportDay),
      read('/api/overview', prevDay),
      read('/api/campaigns', reportDay),
    ]);
    const value = (result, key) => (result.status === 'fulfilled' && (key ? result.value?.[key] : true) ? result.value : null);
    return compose(
      {
        day: reportDay,
        prevDay,
        overview: value(overview, 'totals'),
        previous: value(previous, 'totals'),
        campaigns: value(campaigns, 'rows'),
        errors: {
          overview: overview.status === 'rejected' ? reason(overview.reason) : value(overview, 'totals') ? null : 'no totals',
          previous: previous.status === 'rejected' ? reason(previous.reason) : null,
          campaigns: campaigns.status === 'rejected' ? reason(campaigns.reason) : value(campaigns, 'rows') ? null : 'no rows',
        },
      },
      settings?.marketing ?? {},
    );
  },
};
