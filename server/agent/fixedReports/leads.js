/**
 * «توزيع الليدز وأداء التحويل» in one picture (Taha Aref's request): how the
 * leads were shared out yesterday and this month, who converts best and worst,
 * the daily lead rate against an adjustable target, the lost share, the open
 * leads nobody has contacted, and a stated rule for a better split.
 *
 * Every figure comes from the Insights Hub, on the same bases the dashboard
 * pages use:
 *   - /api/teams (صفحة أداء الموظفين): per salesperson `cleanLeads` (leads
 *     created in the period whose CURRENT owner is that person), `won`, `lost`
 *     (cohort: created in the period and Lost now), `conversionRate`
 *     (= won ÷ cleanLeads), `uncalledDistributedLeads`; `totals` holds the
 *     all-leads figures (totalLeads, won, lost) including leads with no owner.
 *   - /api/overview `trend`: leads per creation day (sums to totals.totalLeads).
 *   - /api/uncalled-leads `summary`: open assigned leads of the period with no
 *     call (Yeastar) and no chat reply (Chatwoot) — the dashboard's own
 *     contact-evidence definition; "unknown" is not counted as uncontacted.
 *   - /api/lost: canonical lost reasons on the same creation cohort (only the
 *     recorded-duplicate count is shown: a duplicate is not a lost customer).
 *
 * Adjustable settings (all optional): settings.leads.dailyTarget (leads/day),
 * settings.leads.minLeads (ranking floor, default 30).
 */

import { addDays, cairoDay, count, dayLabel, finite, longDayLabel, monthStart, pct, rangeLabel, share, change } from './common.js';

export const DEFAULT_MIN_LEADS = 30;
/** Accounts below this many leads this month fold into one «آخرون» row (sums kept), so the picture stays phone-sized. */
export const SMALL_ACCOUNT = 20;
const AGENT_FIELDS = ['key', 'name', 'displayName', 'team', 'cleanLeads', 'won', 'lost', 'conversionRate', 'uncalledDistributedLeads'];

const n0 = (value) => finite(value) ?? 0;
const one = (value) => {
  const n = finite(value);
  return n === null ? '—' : Number(n.toFixed(1)).toLocaleString('en-US');
};
const nameOf = (agent) => String(agent?.displayName || agent?.name || agent?.key || '—').trim();
const keyOf = (agent) => String(agent?.key || agent?.name || '').trim().toLowerCase();

/**
 * Strongest / weakest converters among people with at least `minLeads` leads
 * this month. Strongest: highest rate (ties → more won, then more leads), only
 * people with at least one won. Weakest: lowest rate (ties → more leads first,
 * since 0 of 78 says more than 0 of 31), never someone already in strongest.
 */
export function rankConverters(agents, { minLeads = DEFAULT_MIN_LEADS, size = 3 } = {}) {
  const eligible = agents
    .filter((agent) => agent.leads >= minLeads)
    .map((agent) => ({ ...agent, rate: share(agent.won, agent.leads) ?? 0 }));
  const strongest = eligible
    .filter((agent) => agent.won > 0)
    .sort((a, b) => b.rate - a.rate || b.won - a.won || b.leads - a.leads || a.name.localeCompare(b.name))
    .slice(0, size);
  const taken = new Set(strongest.map((agent) => agent.key));
  const weakest = eligible
    .filter((agent) => !taken.has(agent.key))
    .sort((a, b) => a.rate - b.rate || b.leads - a.leads || a.name.localeCompare(b.name))
    .slice(0, size);
  return { eligible, strongest, weakest };
}

/**
 * The distribution rule, computed — never only named:
 *   team rate R = Σ won ÷ Σ leads of the eligible people; average load L = their mean leads.
 *   Give less: rate < R × 0.5 and leads > L → bring them down to L, at this month's pace,
 *   expressed per week: (leads − L) ÷ days × 7.
 *   Give more: rate ≥ R × 1.5 and leads < L → the freed leads split equally between them.
 */
export function distributionAdvice(eligible, { days }) {
  if (!eligible.length || !days) return { rate: null, load: null, less: [], more: [], moved: 0 };
  const leads = eligible.reduce((sum, agent) => sum + agent.leads, 0);
  const won = eligible.reduce((sum, agent) => sum + agent.won, 0);
  const rate = leads ? (won / leads) * 100 : 0;
  const load = leads / eligible.length;
  const lowCut = rate * 0.5;
  const highCut = rate * 1.5;
  const less = eligible
    .filter((agent) => (share(agent.won, agent.leads) ?? 0) < lowCut && agent.leads > load)
    .map((agent) => ({ ...agent, perWeek: Math.round(((agent.leads - load) / days) * 7) }))
    .filter((agent) => agent.perWeek >= 1)
    .sort((a, b) => b.perWeek - a.perWeek || a.name.localeCompare(b.name));
  const highs = eligible
    .filter((agent) => rate > 0 && (share(agent.won, agent.leads) ?? 0) >= highCut && agent.leads < load)
    .sort((a, b) => (share(b.won, b.leads) ?? 0) - (share(a.won, a.leads) ?? 0) || a.name.localeCompare(b.name));
  const moved = highs.length ? less.reduce((sum, agent) => sum + agent.perWeek, 0) : 0;
  // Equal split in whole leads; the remainder goes one each to the best converters first.
  const base = highs.length ? Math.floor(moved / highs.length) : 0;
  let left = highs.length ? moved - base * highs.length : 0;
  const more = highs.map((agent) => ({ ...agent, perWeek: base + (left-- > 0 ? 1 : 0) })).filter((agent) => agent.perWeek > 0);
  return { rate, load, lowCut, highCut, less: highs.length ? less : [], lessCandidates: less, more, moved };
}

const shortName = (name) => name.split(/\s+/).slice(0, 2).join(' ');

/** Fetched data → { text, pages }. Pure. */
export function compose(data, { settings = {} } = {}) {
  const { day } = data;
  const from = data.from ?? monthStart(day);
  const days = Number(day.slice(8, 10)) - Number(from.slice(8, 10)) + 1;
  const errors = data.errors ?? {};
  const leadSettings = settings?.leads ?? {};
  const target = finite(leadSettings.dailyTarget) > 0 ? finite(leadSettings.dailyTarget) : null;
  const minLeads = finite(leadSettings.minLeads) > 0 ? Math.round(finite(leadSettings.minLeads)) : DEFAULT_MIN_LEADS;
  const period = rangeLabel(from, day);
  const blocks = [];
  const problems = [];

  /* ── the month and yesterday, per person ─────────────────────────── */
  const monthTotals = data.monthTotals ?? null;
  const dayTotals = data.dayTotals ?? null;
  const dayByKey = new Map((data.dayAgents ?? []).map((agent) => [keyOf(agent), agent]));
  const haveMonth = Array.isArray(data.monthAgents) && monthTotals;
  const haveDay = Array.isArray(data.dayAgents) && dayTotals;
  const people = (data.monthAgents ?? [])
    .map((agent) => ({
      key: keyOf(agent),
      name: nameOf(agent),
      leads: n0(agent.cleanLeads),
      won: n0(agent.won),
      lost: n0(agent.lost),
      uncontacted: finite(agent.uncalledDistributedLeads),
      yesterday: haveDay ? n0(dayByKey.get(keyOf(agent))?.cleanLeads) : null,
    }))
    // Someone with leads yesterday but none in the month cannot happen on these bases; keep them anyway.
    .concat(haveDay ? (data.dayAgents ?? []).filter((agent) => n0(agent.cleanLeads) > 0 && !(data.monthAgents ?? []).some((m) => keyOf(m) === keyOf(agent))).map((agent) => ({ key: keyOf(agent), name: nameOf(agent), leads: 0, won: 0, lost: 0, uncontacted: null, yesterday: n0(agent.cleanLeads) })) : [])
    .filter((person) => person.leads > 0 || (person.yesterday ?? 0) > 0);

  const totalMonth = haveMonth ? finite(monthTotals.totalLeads) : null;
  const wonMonth = haveMonth ? finite(monthTotals.won) : null;
  const lostMonth = haveMonth ? finite(monthTotals.lost) : null;
  const trend = Array.isArray(data.trend) ? data.trend.filter((point) => point?.date >= from && point?.date <= day) : null;
  const trendSum = trend ? trend.reduce((sum, point) => sum + n0(point.leads), 0) : null;
  const trendDay = trend ? finite(trend.find((point) => point.date === day)?.leads) : null;
  const totalDay = haveDay ? finite(dayTotals.totalLeads) : trendDay;
  const monthLeads = totalMonth ?? trendSum;
  const average = monthLeads === null ? null : monthLeads / days;

  if (trend && totalMonth !== null && trendSum !== totalMonth) {
    problems.push(`مجموع الليدز اليومية في صفحة التحليلات (${count(trendSum)}) لا يساوي إجمالي صفحة أداء الموظفين (${count(totalMonth)}) — الأرقام اتعرضت من المصدرين كما هي.`);
  }

  /* ── block: lead volume ─────────────────────────────────────────── */
  const volume = [
    { label: `ليدز أمس ${dayLabel(day)} (والفرق عن المتوسط)`, value: count(totalDay), change: change(totalDay, average) },
    { label: `ليدز الشهر (${period})`, value: count(monthLeads) },
    { label: `المتوسط اليومي (${days} يوم)`, value: one(average) },
    target ? { label: 'الهدف اليومي', value: count(target) } : { label: 'الهدف اليومي', value: 'غير محدد' },
  ];
  blocks.push({ type: 'stats', title: 'معدل الليدز اليومي', items: volume });
  if (target) {
    blocks.push({
      type: 'progress',
      title: `الإنجاز مقابل الهدف اليومي (${count(target)} ليد)`,
      items: [
        ...(totalDay !== null ? [{ label: `أمس ${dayLabel(day)}`, value: share(totalDay, target), caption: `${count(totalDay)} من ${count(target)}` }] : []),
        ...(average !== null ? [{ label: `متوسط ${period}`, value: share(average, target), caption: `${one(average)} من ${count(target)} يوميًا` }] : []),
      ],
    });
  } else {
    blocks.push({ type: 'note', tone: 'info', text: 'الهدف اليومي غير محدد — يتحدد من مساعد' });
  }
  if (trend && trend.length >= 2) {
    const points = trend.map((point) => ({ label: `${Number(point.date.slice(8, 10))}/${Number(point.date.slice(5, 7))}`, value: n0(point.leads) }));
    const series = [{ name: 'الليدز', points }];
    if (target) series.push({ name: 'الهدف', points: points.map((point) => ({ label: point.label, value: target })) });
    blocks.push({ type: 'line', title: `الليدز يوم بيوم — ${period}`, series });
  }

  /* ── block: outcome of the month's leads ─────────────────────────── */
  const uncalled = data.uncalled ?? null;
  const uncontacted = uncalled ? finite(uncalled.uncalled) : null;
  const severity = uncalled?.severity ?? {};
  const late = n0(severity.warning) + n0(severity.critical);
  const outcome = [
    { label: 'مكسوب (Won)', value: count(wonMonth) },
    { label: 'نسبة التحويل', value: pct(share(wonMonth, totalMonth)) },
    { label: 'نسبة الليدز الخاسرة', value: pct(share(lostMonth, totalMonth)) },
    { label: 'بدون أي تواصل (مفتوحة)', value: count(uncontacted) },
  ];
  blocks.push({ type: 'stats', title: `نتيجة ليدز ${period} حتى الآن`, items: outcome });

  const reasons = Array.isArray(data.lostReasons) ? data.lostReasons.filter((reason) => n0(reason.count) > 0) : null;
  const duplicate = reasons?.find((reason) => reason.canonicalReasonKey === 'duplicate');
  const lostLine = haveMonth
    ? `الخاسرة = ليدز اتسجلت ${period} وحالتها الآن Lost: ${count(lostMonth)} من ${count(totalMonth)}${duplicate ? `، منها ${count(duplicate.count)} سببها «مكرر» (سجل مكرر، مش عميل ضاع)` : ''}.`
    : '';
  const contactLine = uncalled
    ? `بدون تواصل = ليد مفتوح موزَّع من ${period} بلا أي مكالمة (Yeastar) ولا رد شات (Chatwoot) وقت التجهيز: ${count(uncontacted)} من ${count(uncalled.assignedLeads)}${late ? ` — منها ${count(late)} متأخرة (${count(severity.critical)} حرجة)` : ''}.`
    : '';
  if (lostLine || contactLine) blocks.push({ type: 'note', tone: uncontacted ? 'warning' : 'info', text: [lostLine, contactLine].filter(Boolean).join(' ') });

  /* ── block: distribution table ──────────────────────────────────── */
  let ranking = { eligible: [], strongest: [], weakest: [] };
  let advice = null;
  if (haveMonth) {
    const shown = people.filter((person) => person.leads >= SMALL_ACCOUNT).sort((a, b) => b.leads - a.leads || (b.yesterday ?? 0) - (a.yesterday ?? 0) || a.name.localeCompare(b.name));
    const folded = people.filter((person) => !shown.includes(person));
    const sum = (list, field) => list.reduce((total, person) => total + n0(person[field]), 0);
    const ownedMonth = sum(people, 'leads');
    const ownedDay = haveDay ? sum(people, 'yesterday') : null;
    const ownedLost = sum(people, 'lost');
    const ownedWon = sum(people, 'won');
    const ownedUncontacted = sum(people, 'uncontacted');
    const row = (label, p) => [label, p.yesterday === null ? '—' : count(p.yesterday), count(p.leads), count(p.won), p.leads ? pct(share(p.won, p.leads)) : '—', count(p.lost), p.uncontacted === null ? '—' : count(p.uncontacted)];
    const rows = shown.map((person) => row(person.name, person));
    if (folded.length) {
      rows.push(row(`آخرون (${folded.length} حساب أقل من ${SMALL_ACCOUNT} ليد)`, { yesterday: haveDay ? sum(folded, 'yesterday') : null, leads: sum(folded, 'leads'), won: sum(folded, 'won'), lost: sum(folded, 'lost'), uncontacted: sum(folded, 'uncontacted') }));
    }
    const unowned = {
      yesterday: haveDay && totalDay !== null ? totalDay - ownedDay : null,
      leads: totalMonth - ownedMonth,
      won: wonMonth - ownedWon,
      lost: lostMonth - ownedLost,
      uncontacted: uncontacted === null ? null : uncontacted - ownedUncontacted,
    };
    if (unowned.leads || unowned.yesterday) rows.push(row('بدون مسؤول حالي', unowned));
    rows.push(row('الإجمالي', { yesterday: haveDay ? totalDay : null, leads: totalMonth, won: wonMonth, lost: lostMonth, uncontacted }));
    blocks.push({
      type: 'table',
      title: `توزيع الليدز على الموظفين — أمس ${dayLabel(day)} والشهر ${period}`,
      columns: ['الموظف', 'أمس', 'الشهر', 'مكسوب', 'تحويل', 'خاسر', 'بدون تواصل'],
      rows,
    });

    /* ── strongest / weakest ─────────────────────────────────────── */
    ranking = rankConverters(people, { minLeads });
    const rankRows = [
      ...ranking.strongest.map((person, index) => [`الأقوى ${index + 1}`, person.name, count(person.leads), count(person.won), pct(person.rate)]),
      ...ranking.weakest.map((person, index) => [`الأضعف ${index + 1}`, person.name, count(person.leads), count(person.won), pct(person.rate)]),
    ];
    if (rankRows.length) {
      blocks.push({
        type: 'table',
        title: `الأقوى والأضعف في التحويل — ${period} (لمن استلم ${minLeads} ليد أو أكثر: ${ranking.eligible.length} موظف)`,
        columns: ['الترتيب', 'الموظف', 'ليدز الشهر', 'مكسوب', 'التحويل'],
        rows: rankRows,
      });
    } else {
      blocks.push({ type: 'note', tone: 'info', text: `مفيش موظف استلم ${minLeads} ليد أو أكتر في ${period}، فالترتيب بالتحويل مش هيكون عادل لسه.` });
    }

    /* ── distribution advice ─────────────────────────────────────── */
    advice = distributionAdvice(ranking.eligible, { days });
    const rule = advice.rate === null
      ? ''
      : `القاعدة: متوسط تحويل الموظفين المؤهلين ${pct(advice.rate)} ومتوسط حملهم ${one(advice.load)} ليد في الشهر. اللي تحويله أقل من ${pct(advice.lowCut)} وحمله فوق المتوسط ينزل للمتوسط، والفرق يتوزع بالتساوي على اللي تحويله ${pct(advice.highCut)} أو أكتر وحمله تحت المتوسط (بمعدل الشهر، في الأسبوع).`;
    if (advice.less.length && advice.more.length) {
      blocks.push({
        type: 'table',
        title: `اقتراح توزيع أفضل — ${count(advice.moved)} ليد في الأسبوع`,
        columns: ['الموظف', 'التحويل', 'ليدز الشهر', 'الاقتراح'],
        rows: [
          ...advice.less.map((person) => [person.name, pct(share(person.won, person.leads)), count(person.leads), `أقل ${count(person.perWeek)} في الأسبوع`]),
          ...advice.more.map((person) => [person.name, pct(share(person.won, person.leads)), count(person.leads), `أكتر ${count(person.perWeek)} في الأسبوع`]),
        ],
      });
      blocks.push({ type: 'note', tone: 'info', text: `${rule} اقتراح حسابي من أرقام الشهر فقط؛ راجع الكورس والمصدر لكل موظف قبل التنفيذ.` });
    } else if (rule) {
      const why = !advice.lessCandidates?.length
        ? 'مفيش موظف تحويله ضعيف وحمله فوق المتوسط، فالتوزيع الحالي ماشي مع القاعدة.'
        : 'فيه موظفين تحويلهم ضعيف وحملهم عالي، بس مفيش موظف تحويله عالي وحمله تحت المتوسط يستلم الفرق.';
      blocks.push({ type: 'note', tone: 'info', text: `اقتراح التوزيع: ${why} ${rule}` });
    }
  }

  /* ── what could not be read ─────────────────────────────────────── */
  const missing = [];
  if (errors.month || !haveMonth) missing.push('أداء الموظفين للشهر (التوزيع والتحويل والخسارة)');
  if (errors.day || !haveDay) missing.push('توزيع أمس على الموظفين');
  if (errors.trend || !trend) missing.push('الليدز يوم بيوم');
  if (errors.uncalled || !uncalled) missing.push('الليدز اللي ما اتواصلش معاها');
  if (errors.lost || !reasons) missing.push('عدد الخاسرة بسبب «مكرر»');
  if (missing.length) problems.unshift(`ما قدرتش أقرا: ${missing.join('، ')} — الجزء ده ناقص من الصورة.`);
  if (problems.length) blocks.push({ type: 'note', tone: 'bad', text: problems.join(' ') });
  blocks.push({
    type: 'note',
    tone: 'info',
    text: `الأساس: كل ليد بتاريخ تسجيله في CRM وعلى المسؤول الحالي عنه (صفحة أداء الموظفين في Insights Hub). التحويل = مكسوب ÷ ليدز الفترة. «أمس» = ليدز اتسجلت ${dayLabel(day)}.`,
  });

  /* ── summary and chat text ──────────────────────────────────────── */
  const best = ranking.strongest[0];
  const worst = ranking.weakest[0];
  const reading = [];
  if (best) reading.push(`الأقوى ${shortName(best.name)} (${pct(best.rate)} من ${count(best.leads)} ليد)`);
  if (worst) reading.push(`الأضعف ${shortName(worst.name)} (${pct(worst.rate)} من ${count(worst.leads)})`);
  if (target && totalDay !== null) reading.push(`أمس ${pct(share(totalDay, target))} من الهدف اليومي`);
  else if (totalDay !== null && average !== null) reading.push(`أمس ${totalDay >= average ? 'فوق' : 'تحت'} متوسط الشهر`);
  if (uncontacted) reading.push(`${count(uncontacted)} ليد مفتوح محتاج أول تواصل`);

  // The cards carry the figures; the summary is only the reading (or the headline when there is none).
  const summary = reading.length
    ? [`قراءتي: ${reading.join('، ')}.`]
    : [`أمس ${count(totalDay)} ليد، والشهر ${count(monthLeads)} ليد بمتوسط ${one(average)} يوميًا.`];

  const text = [
    `توزيع الليدز — ${longDayLabel(day)}`,
    `أمس ${count(totalDay)} ليد • الشهر ${count(monthLeads)} (متوسط ${one(average)}/يوم)${target ? ` • الهدف ${count(target)}/يوم` : ''}`,
    haveMonth ? `تحويل ${pct(share(wonMonth, totalMonth))} (${count(wonMonth)} مكسوب) • خاسرة ${pct(share(lostMonth, totalMonth))}${uncontacted !== null ? ` • بدون تواصل ${count(uncontacted)}` : ''}` : 'أداء الموظفين ما اتقراش المرة دي.',
    reading.length ? `قراءتي: ${reading.slice(0, 2).join('، ')}.` : '',
  ].filter(Boolean).join('\n');

  return {
    checks: leadsChecks(data),
    text,
    pages: [
      {
        title: 'توزيع الليدز وأداء التحويل',
        subtitle: `أمس ${longDayLabel(day)} · الشهر ${period} ${day.slice(0, 4)}`,
        summary,
        blocks,
      },
    ],
  };
}

/* ── cross-checks ─────────────────────────────────────────────────── */

/**
 * Each figure against the same figure read another way, before a video goes
 * out (../reportVideo): the month's leads per day add up to the month's total,
 * yesterday is in that list with the same count, the people's leads never pass
 * the total (the rest are leads with no owner), and won / lost fit inside the
 * total. A failed check stops the video; the picture still goes, with its own
 * notes. → [{ id, ok, detail }]
 */
export function leadsChecks(data) {
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail });
  const from = data.from ?? monthStart(data.day);
  const total = finite(data.monthTotals?.totalLeads);
  add('month_read', Array.isArray(data.monthAgents) && total !== null, total !== null ? `ليدز الشهر ${count(total)}` : 'أرقام الشهر ما اتقرتش');
  add('day_read', Array.isArray(data.dayAgents) && finite(data.dayTotals?.totalLeads) !== null, 'أرقام أمس');
  const trend = Array.isArray(data.trend) ? data.trend.filter((point) => point?.date >= from && point?.date <= data.day) : null;
  if (total !== null) {
    const perDay = trend ? trend.reduce((sum, point) => sum + n0(point.leads), 0) : null;
    add('days_add_up', perDay === total, trend ? `مجموع الأيام ${count(perDay)} مقابل الشهر ${count(total)}` : 'الليدز يوم بيوم ما اتقرتش');
    const owned = (data.monthAgents ?? []).reduce((sum, agent) => sum + n0(agent.cleanLeads), 0);
    add('people_within_total', owned <= total, `ليدز الموظفين ${count(owned)} من إجمالي ${count(total)} (الباقي من غير مسؤول)`);
    const won = finite(data.monthTotals?.won) ?? 0;
    const lost = finite(data.monthTotals?.lost) ?? 0;
    add('outcomes_fit', won + lost <= total, `مكسوب ${count(won)} + خاسر ${count(lost)} من ${count(total)}`);
  }
  const dayTotal = finite(data.dayTotals?.totalLeads);
  if (trend && dayTotal !== null) {
    const inList = finite(trend.find((point) => point.date === data.day)?.leads) ?? 0;
    add('day_in_month', inList === dayTotal, `أمس في قايمة الشهر ${count(inList)} مقابل أرقام أمس ${count(dayTotal)}`);
  }
  return checks;
}

/* ── fetching ─────────────────────────────────────────────────────── */

/** Reads one list endpoint path whole, page by page. */
async function readList(call, endpoint, params, path, fields) {
  const items = [];
  let offset = 0;
  for (let guard = 0; guard < 20; guard += 1) {
    const answer = await call('insights_get', { endpoint, params, path, offset, limit: 500, ...(fields ? { fields } : {}) });
    const data = answer?.data;
    if (!Array.isArray(data)) throw new Error(`${endpoint} ${path}: no list in the answer`);
    items.push(...data);
    if (answer.nextOffset === undefined || answer.nextOffset === null || answer.nextOffset <= offset) break;
    offset = answer.nextOffset;
  }
  return items;
}

async function readObject(call, endpoint, params, path) {
  const answer = await call('insights_get', { endpoint, params, path });
  if (!answer?.data || typeof answer.data !== 'object') throw new Error(`${endpoint} ${path}: empty answer`);
  return answer.data;
}

export default {
  id: 'leads',
  label: 'توزيع الليدز وأداء التحويل',
  describe:
    'lead distribution and conversion in one picture: leads per salesperson yesterday and month-to-date, won, conversion, lost, strongest/weakest converters, daily lead rate vs an adjustable target, lost share, never-contacted open leads, and a stated redistribution rule',
  async build({ call, now = new Date(), day = null, settings = {} }) {
    const reportDay = day ?? addDays(cairoDay(now), -1);
    const from = monthStart(reportDay);
    const month = { from, to: reportDay };
    const yesterday = { from: reportDay, to: reportDay };
    const errors = {};
    const attempt = async (part, work) => {
      try {
        return await work();
      } catch (error) {
        errors[part] = error?.message || 'failed';
        return null;
      }
    };
    const [monthAgents, monthTotals, dayAgents, dayTotals, trend, uncalled, lostReasons] = await Promise.all([
      attempt('month', () => readList(call, '/api/teams', month, 'agents', AGENT_FIELDS)),
      attempt('month', () => readObject(call, '/api/teams', month, 'totals')),
      attempt('day', () => readList(call, '/api/teams', yesterday, 'agents', AGENT_FIELDS)),
      attempt('day', () => readObject(call, '/api/teams', yesterday, 'totals')),
      attempt('trend', () => readList(call, '/api/overview', month, 'trend')),
      attempt('uncalled', () => readObject(call, '/api/uncalled-leads', month, 'summary')),
      attempt('lost', () => readList(call, '/api/lost', month, 'breakdown.byReasonCanonical')),
    ]);
    return compose(
      { day: reportDay, from, monthAgents, monthTotals, dayAgents, dayTotals, trend, uncalled, lostReasons, errors },
      { settings: settings ?? {} },
    );
  },
};
