/**
 * «فيديو شغل X» — one person's day from BiBo as a short video for the owner
 * (Eyad, 2026-12-16): what they worked on, with the screens behind it, and
 * what sat outside their job — marked for a look, never as a verdict.
 *
 *   1. The person, the day, BiBo's score and verdict, first → last activity.
 *   2. The day in numbers: active hours, focus, idle, core work.
 *   3. «اشتغل على إيه»: BiBo's work items tied to the role (core / supporting),
 *      largest first, each with a screenshot taken during it on the same
 *      site or app (only a matching one: no screen is shown for an item it
 *      does not belong to).
 *   4. «برا إطار شغله»: items BiBo marked non_work, non-work sites and apps,
 *      and items it could not tie to the role (unclear) — each with its
 *      minutes, times and, when there is one, its screen.
 *   5. BiBo's concerns, and its reading of the day against the role.
 *
 * Everything is BiBo's own analysis (built on its server ahead of time, no AI
 * spent here); this only picks, orders and draws it. The screenshots are
 * BiBo's signed links (72 h), loaded by the renderer while it draws.
 * Only for the owner (role admin), like BiBo itself.
 */

import { biboAiConfig, biboDay, biboPersonFor, biboScreenshots } from '../biboAi.js';
import { cairoDay, cairoTime, longDayLabel } from './fixedReports/common.js';

const MAX_WORK = 4;
const MAX_OUTSIDE = 4;

const minutes = (value) => {
  const n = Math.round(Number(value) || 0);
  if (n < 60) return `${n} دقيقة`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return `${h === 1 ? 'ساعة' : h === 2 ? 'ساعتين' : `${h} ساعات`}${m ? ` و${m} دقيقة` : ''}`;
};
const hours = (value) => (Number.isFinite(Number(value)) ? String(Number(Number(value).toFixed(1))) : '—');
const host = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};
/** «web.whatsapp.com» → «whatsapp.com», «my.te.eg» → «te.eg» (one site, not two). */
const site = (name) => {
  const parts = String(name ?? '').toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const keep = /^(com|org|net|gov|edu|co)$/.test(parts.at(-2)) ? 3 : 2;
  return parts.slice(-keep).join('.');
};
const span = (first, last) => (first && last ? `من ${first} لحد ${last}` : null);
const clip = (text, max) => {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1).trim()}…` : value;
};

const VERDICT = { on_track: 'ماشي كويس', mixed: 'متلخبط', off_track: 'بعيد عن شغله', idle: 'خامل', low_activity: 'نشاط قليل', no_data: 'مفيش بيانات' };
const RELATION = { core: 'شغل أساسي', supporting: 'شغل مساند' };

/** The screens BiBo took that day, in Cairo time, with what each one shows. */
export function dayShots(shots, day) {
  return (Array.isArray(shots) ? shots : [])
    .map((shot) => {
      const at = new Date(Number(shot.ts) * 1000);
      return { ...shot, day: cairoDay(at), time: cairoTime(at), host: host(shot.page_url), title: String(shot.page_title ?? '').toLowerCase() };
    })
    .filter((shot) => shot.day === day && shot.image_url)
    .sort((a, b) => a.ts - b.ts);
}

/**
 * A screen taken while the item ran (between its first and last time), on one
 * of its sites or apps; the one nearest the middle of them. null when none
 * matches — a screen is never shown for something it does not belong to.
 */
export function shotFor(item, shots, used = new Set()) {
  const first = item.first ?? '00:00';
  const last = item.last ?? '23:59';
  const marks = [];
  for (const evidence of item.evidence ?? [item]) {
    const h = host(evidence.url) || (/\./.test(evidence.name ?? '') ? String(evidence.name).toLowerCase() : '');
    if (h) marks.push({ host: h });
    const title = String(evidence.title ?? '').toLowerCase().replace(/[…]+$/, '').trim();
    if (title.length >= 5) marks.push({ title: title.slice(0, 24) });
    const source = String(evidence.source ?? (evidence.kind === 'app' ? evidence.name : '') ?? '').toLowerCase();
    if (source.length >= 3 && !/\./.test(source)) marks.push({ title: source });
  }
  if (!marks.length) return null;
  const fits = shots.filter((shot) => !used.has(shot.id ?? shot.image_url) && shot.time >= first && shot.time <= last && marks.some((mark) => (mark.host ? shot.host === mark.host || shot.host.endsWith(`.${mark.host}`) : shot.title.includes(mark.title))));
  if (!fits.length) return null;
  return fits[Math.floor(fits.length / 2)];
}

/** BiBo's day → what was worked on and what was outside the role. */
export function dayItems(day) {
  const tasks = Array.isArray(day?.work?.tasks) ? day.work.tasks : [];
  const work = tasks.filter((task) => RELATION[task.relation]).sort((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0));
  const outside = [];
  for (const task of tasks.filter((item) => item.relation === 'non_work')) outside.push({ ...task, kind: 'non_work' });
  // Non-work sites and apps BiBo saw, unless a non-work item above already covers them.
  const covered = new Set(outside.flatMap((item) => (item.evidence ?? []).map((evidence) => site(host(evidence.url)) || String(evidence.source ?? '').toLowerCase())));
  const seen = new Set();
  for (const row of [...(day?.metrics?.top_non_work ?? []), ...(day?.sites ?? []).filter((site) => site.label === 'non_work').map((site) => ({ kind: 'domain', name: site.domain, minutes: site.minutes })), ...(day?.apps ?? []).filter((app) => app.label === 'non_work').map((app) => ({ kind: 'app', name: app.name, minutes: app.minutes }))]) {
    // Less than a minute is noise; a site BiBo lists under two names («my.te.eg», «te.eg») is one.
    if (!(Number(row.minutes) >= 1)) continue;
    const key = row.kind === 'app' ? String(row.name ?? '').toLowerCase() : site(row.name);
    if (!key || covered.has(key) || seen.has(key)) continue;
    seen.add(key);
    outside.push({ kind: 'non_work', title: row.name, detail: row.category ? `تصنيف BiBo: ${row.category}` : '', minutes: row.minutes, evidence: [{ url: row.kind === 'domain' ? `https://${row.name}` : null, source: row.kind === 'app' ? row.name : null, name: row.name, kind: row.kind }] });
  }
  for (const task of tasks.filter((item) => item.relation === 'unclear')) outside.push({ ...task, kind: 'unclear' });
  return { work: work.slice(0, MAX_WORK), outside: outside.sort((a, b) => (a.kind === b.kind ? (b.minutes ?? 0) - (a.minutes ?? 0) : a.kind === 'non_work' ? -1 : 1)).slice(0, MAX_OUTSIDE) };
}

/**
 * The video's story (../reportVideo `story`): BiBo's day for `name`, with the
 * screens that match. → { intro, scenes, footer }
 */
export function workStory(day, { shots = [], name = '' } = {}) {
  const m = day?.metrics ?? {};
  const employee = day?.employee ?? {};
  const who = name || employee.name_ar || employee.name || '';
  const date = day?.day;
  const screens = dayShots(shots, date);
  const used = new Set();
  const take = (item) => {
    const shot = shotFor(item, screens, used);
    if (shot) used.add(shot.id ?? shot.image_url);
    return shot;
  };
  const { work, outside } = dayItems(day);
  const scenes = [];

  scenes.push({
    type: 'tiles',
    kicker: `اليوم بالأرقام · ${date ? longDayLabel(date) : ''}`,
    title: m.first_activity ? `من ${m.first_activity} لحد ${m.last_activity}` : 'اليوم بالأرقام',
    tiles: [
      { value: hours(m.active_hours), label: 'ساعة شغل فعلي', tone: 'good' },
      { value: `${Math.round(Number(m.focus_pct) || 0)}%`, label: 'تركيز', tone: Number(m.focus_pct) >= 70 ? 'good' : Number(m.focus_pct) >= 45 ? 'warn' : 'bad' },
      { value: `${Math.round(Number(m.idle_pct) || 0)}%`, label: 'خمول', tone: Number(m.idle_pct) <= 15 ? 'good' : Number(m.idle_pct) <= 35 ? 'warn' : 'bad' },
      { value: hours(m.core_hours), label: 'ساعة في شغله الأساسي', tone: 'info' },
    ],
    note: [
      ...(Number(m.non_work_hours) > 0 ? [{ text: `${hours(m.non_work_hours)} ساعة برا الشغل`, tone: 'bad', strong: true }] : []),
      ...(day?.work?.match_reason ? [{ text: clip(day.work.match_reason, 150), tone: 'muted' }] : []),
    ],
  });

  work.forEach((task, i) => {
    const shot = take(task);
    scenes.push({
      type: 'shot',
      kicker: `اشتغل على إيه · ${i + 1} من ${work.length}`,
      title: clip(task.title, 70),
      tone: 'good',
      image: shot?.image_url ?? null,
      caption: shot ? `${shot.time} · ${shot.host || clip(shot.page_title, 40)}` : '',
      lines: [clip(task.detail, 140)].filter(Boolean),
      chips: [RELATION[task.relation], minutes(task.minutes), span(task.first, task.last)].filter(Boolean),
    });
  });

  if (outside.length) {
    outside.forEach((item, i) => {
      const shot = take(item);
      const bad = item.kind === 'non_work';
      scenes.push({
        type: 'shot',
        kicker: `${bad ? 'برا إطار شغله' : 'مش واضح إنه من شغله'} · ${i + 1} من ${outside.length}`,
        title: clip(item.title, 70),
        tone: bad ? 'bad' : 'warn',
        image: shot?.image_url ?? null,
        caption: shot ? `${shot.time} · ${shot.host || clip(shot.page_title, 40)}` : '',
        lines: [clip(item.detail, 140), bad ? 'محتاج مراجعة' : 'BiBo مقدرش يربطه بدوره — اتأكد منه'].filter(Boolean),
        chips: [minutes(item.minutes), span(item.first, item.last)].filter(Boolean),
      });
    });
  } else {
    scenes.push({ type: 'cards', kicker: 'برا إطار شغله', cards: [{ title: 'مفيش حاجة برا إطار شغله', lines: ['كل اللي BiBo شافه في اليوم ده متربط بدوره'], tone: 'good', big: true }] });
  }

  const concerns = (day?.analysis?.concerns ?? []).filter(Boolean).slice(0, 3);
  if (concerns.length) scenes.push({ type: 'cards', kicker: 'ملاحظات BiBo', stack: true, cards: concerns.map((text) => ({ title: clip(text, 90), lines: [], tone: 'warn' })) });
  const closing = [day?.analysis?.summary, day?.analysis?.role_fit].filter(Boolean).map((text) => clip(text, 220));
  if (closing.length) scenes.push({ type: 'cards', kicker: 'الخلاصة', stack: true, cards: closing.map((text, i) => ({ title: i === 0 ? 'اليوم في سطرين' : 'مقارنة بدوره', lines: [text], tone: 'info' })) });

  const verdict = VERDICT[m.verdict] ?? m.verdict ?? '';
  return {
    intro: {
      title: `شغل ${who}`,
      subtitle: [employee.job, date ? longDayLabel(date) : ''].filter(Boolean).join(' · '),
      chip: Number.isFinite(Number(m.score)) ? `درجة BiBo ${Math.round(Number(m.score))}${verdict ? ` · ${verdict}` : ''}` : verdict,
      line: [employee.department, employee.manager ? `المدير: ${employee.manager}` : ''].filter(Boolean).join(' · '),
    },
    scenes,
    footer: `شغل ${who} · BiBo · مساعد`,
    counts: { work: work.length, outside: outside.length, screens: [...used].length },
  };
}

/** One-line chat text for the video. */
export function workText(day, story, name) {
  const m = day?.metrics ?? {};
  const outside = story.counts.outside;
  return [
    `🎬 شغل ${name} — ${day?.day ? longDayLabel(day.day) : ''}: ${hours(m.active_hours)} ساعة شغل، تركيز ${Math.round(Number(m.focus_pct) || 0)}%، درجة BiBo ${Math.round(Number(m.score) || 0)}.`,
    outside ? `فيه ${outside} حاجة برا إطار شغله أو مش واضحة — موجودة في الفيديو للمراجعة.` : 'مفيش حاجة برا إطار شغله في اليوم ده.',
  ].join('\n');
}

/**
 * The person asked for → their BiBo day → the video bytes.
 * → { ok: true, bytes, text, story } | { ok: false, text }
 */
export async function makeWorkVideo(viewer, query, { date = null, known: person = null, deps = {} } = {}) {
  if (viewer?.role !== 'admin') return { ok: false, text: 'الفيديو ده للإدارة بس.' };
  const config = deps.config ?? biboAiConfig();
  if (!config.enabled) return { ok: false, text: 'BiBo مش متوصّل هنا.' };
  const raw = String(query ?? '').trim();
  // From the brief the person is already known in BiBo (`known`: { biboId, name }); otherwise found by name.
  let who = person?.biboId ? { user_id: person.biboId, name: person.name } : null;
  let name = person?.name ?? null;
  if (!who) {
    const { findPeople } = deps.findPeople ? { findPeople: deps.findPeople } : await import('./people.js');
    const { nameDirectory, personByName } = await import('./names.js');
    const { matches } = await findPeople(viewer, raw).catch(() => ({ matches: [] }));
    const user = matches?.length === 1 ? matches[0].user : null;
    const directory = await (deps.nameDirectory ?? nameDirectory)(viewer).catch(() => null);
    const spelled = user ? personByName(directory, { userId: user.id }) : personByName(directory, { name: raw });
    who = await (deps.personFor ?? biboPersonFor)({ email: user?.email ?? spelled?.emails?.[0], names: [...new Set([user?.name, spelled?.en, spelled?.ar, raw].filter(Boolean))] });
    if (who?.ambiguous) return { ok: false, text: `فيه أكتر من حد بالاسم ده في BiBo — تقصد مين؟\n${who.ambiguous.map((row) => `• ${row.name_ar || row.name}${row.job ? ` — ${row.job}` : ''}`).join('\n')}` };
    if (!who) return { ok: false, text: `مش لاقي «${raw}» في BiBo. اكتب الاسم زي ما هو متسجّل.` };
    name = spelled?.ar || user?.name || who.name_ar || who.name;
  }
  const day = await (deps.day ?? biboDay)(who.user_id, { date: date ?? undefined });
  if (!day?.day || !day?.metrics) return { ok: false, text: `BiBo مفيهوش يوم متحلّل لـ ${name || who.name_ar || who.name}${date ? ` في ${date}` : ''}.` };
  name = name || who.name_ar || who.name || raw;
  const from = Math.floor(Date.parse(`${day.day}T00:00:00Z`) / 1000) - 3 * 3600;
  const shots = await (deps.screenshots ?? biboScreenshots)(who.user_id, { from, to: from + 27 * 3600 }).catch(() => []);
  const story = workStory(day, { shots, name });
  const { videoHtml } = await import('./reportVideo/index.js');
  const page = videoHtml([], { name: story.intro.title, seed: `work:${who.user_id}:${day.day}`, day: day.day, slot: 0, theme: deps.theme ?? 'midnight', story });
  const { renderVideo } = await import('./reportVideo/render.js');
  const bytes = await (deps.renderVideo ?? renderVideo)(page.html);
  return { ok: true, bytes, text: workText(day, story, name), story, seconds: page.total, name };
}

/** In chat a video takes minutes: drawn in the background, it arrives as its own message. */
const JOBS = new Map();

/**
 * Starts one person's video in the background; it arrives in `chat` as its own
 * message. → false when that same video is already being drawn.
 */
export function startWorkVideo(user, { employee, known = null, date = null, chat, deps = {} } = {}) {
  const key = `${user.id}:${known?.biboId ?? String(employee).trim().toLowerCase()}:${date ?? ''}`;
  if (JOBS.has(key)) return false;
  const job = (async () => {
    const send = deps.send ?? (async (...args) => (await import('./checkins.js')).sendAsAssistant(...args));
    try {
      const out = await (deps.make ?? makeWorkVideo)(user, employee, { date, known });
      if (!out.ok) await send(chat, user, out.text, {});
      else await send(chat, user, out.text, {}, { files: [{ name: `شغل ${out.name}.mp4`, mime: 'video/mp4', bytes: out.bytes }] });
    } catch (error) {
      await send(chat, user, `مقدرتش أعمل فيديو شغل «${known?.name ?? employee}» المرة دي (${error?.message}).`, {}).catch(() => {});
    } finally {
      JOBS.delete(key);
    }
  })();
  JOBS.set(key, job);
  return job;
}

/**
 * After the owner's brief on someone («X بيعمل إيه دلوقتي»): during the day
 * the video is offered; once the day is over — a past day, BiBo's day closed,
 * or past WORK_VIDEO_AUTO_FROM (Cairo, default 17:00) — it is sent at once.
 * → 'auto' | 'offer' | null
 */
export function briefVideoPlan(video, { now = new Date(), env = process.env } = {}) {
  if (!video?.biboId || !video.date) return null;
  const from = /^\d{1,2}:\d{2}$/.test(String(env.WORK_VIDEO_AUTO_FROM || '')) ? String(env.WORK_VIDEO_AUTO_FROM).padStart(5, '0') : '17:00';
  const today = cairoDay(now);
  if (video.date < today || video.final || cairoTime(now) >= from) return 'auto';
  return 'offer';
}

/** The video offered after a brief, waiting for the owner's «آه» (half an hour). */
const OFFERS = new Map();
const OFFER_MS = 30 * 60_000;
export function offerWorkVideo(userId, video, now = Date.now()) {
  OFFERS.set(userId, { ...video, at: now });
}
/** The offer waiting for this person, taken (so it is answered once), or null. */
export function takeWorkVideoOffer(userId, now = Date.now()) {
  const offer = OFFERS.get(userId) ?? null;
  OFFERS.delete(userId);
  return offer && now - offer.at <= OFFER_MS ? offer : null;
}
/** «اعمله» / «ابعت الفيديو» / «اه اعمل فيديو»: a yes to the video, in words. */
export const WANTS_VIDEO = /^(?:(?:اه|ايوه|ايوا|اكيد|تمام|ماشي|يلا|ياريت|يا ريت|اوكي|ok|yes)\s*)*(?:اعمله|اعمليه|اعملهولي|اعمل|ابعته|ابعتهولي|ابعت|هاته|هاتو|عايزه|عاوزه|عايز|عاوز)?\s*(?:ال)?(?:فيديو)?\s*(?:لو سمحت|من فضلك|يا مساعد)?$/i;

export function workVideoTools({ chat } = {}) {
  return [
    {
      name: 'employee_work_video',
      title: 'An employee\'s day from BiBo as a video',
      description:
        'Owner only. Makes a short video of one employee\'s day from BiBo: what they worked on with the screenshots behind it, and what was outside their job (non-work or unclear) for review. ' +
        'Use it when they ask for a video of someone\'s work («اعملي فيديو بشغل X», «فيديو مجمع لشغل X امبارح», «وريني X اشتغل على إيه في فيديو»). It is drawn in the background and arrives in a few minutes as its own message; answer in one line that it is being made.',
      inputSchema: {
        type: 'object',
        properties: {
          employee: { type: 'string', description: 'The person\'s name as written.' },
          date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'The day (YYYY-MM-DD). Default: today; «امبارح» = yesterday.' },
        },
        required: ['employee'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      async run(args, ctx) {
        if (ctx.user?.role !== 'admin') return { started: false, error: 'Only the owner (admin) can see BiBo.' };
        const { videoRendererConfig } = await import('./reportVideo/render.js');
        if (!videoRendererConfig().enabled || !chat) return { started: false, error: 'Videos are not set up on this server; answer with bibo_employee_day instead.' };
        if (!startWorkVideo(ctx.user, { employee: args.employee, date: args.date ?? null, chat })) return { started: false, note: 'That video is already being made; say it arrives in a few minutes.' };
        return { started: true, note: 'Say in one line that the video is being made and arrives in a few minutes, in this chat.' };
      },
    },
  ];
}
