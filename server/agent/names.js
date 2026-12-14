/**
 * Every person's name in Arabic and in English, in one place.
 *
 * BiBo knows people by an English name (its `name_ar` is a guess, and
 * sometimes a wrong one); a Qodo account may be in either script; the HR file
 * has both as HR wrote them. Mosaed used to show whichever it met first — or
 * transliterate "Shahenda" into Arabic on its own, wrongly. Now one directory
 * joins them per person:
 *
 *   Arabic   a correction the owner made > the HR file's Arabic name >
 *            an account name written in Arabic > BiBo's name_ar (a guess)
 *   English  a correction > the HR file's English name > an account name in
 *            Latin letters > BiBo's name
 *
 * joined by the account link (HR file ↔ Qodo account), then e-mail, then a
 * name that fits exactly one person. Corrections live in `personNames`
 * (set_name_spelling, owner and HR only) and win over every source.
 *
 * Used by the brief's heading, find_people, and every BiBo answer the agent
 * reads (each `name` gets the right `name_ar` beside it), so a name is never
 * spelled by the model.
 */

import crypto from 'node:crypto';
import { create, find, getStore } from '../store.js';
import { organizationState } from '../hrModule.js';
import { organizationOf } from '../../shared/organization.js';
import { PERMISSIONS, can, isActiveUser } from '../../shared/permissions.js';
import { matchPeople, normalizePersonName } from '../../shared/personMatch.js';
import { biboAiConfig, biboTeam } from '../biboAi.js';

export const NAMES = 'personNames';
const TTL_MS = 10 * 60_000;
const ARABIC = /[؀-ۿ]/;
const LATIN = /[A-Za-z]/;
const isArabic = (text) => ARABIC.test(String(text || '')) && !LATIN.test(String(text || ''));
const isLatin = (text) => LATIN.test(String(text || '')) && !ARABIC.test(String(text || ''));
const key = (text) => normalizePersonName(String(text || '').replace(/@.*$/, '').replace(/[._-]+/g, ' '));
const email = (text) => String(text || '').trim().toLowerCase();

const cache = new Map();

/** Forget the cached directory (after a correction, or in tests). */
export function resetNames() {
  cache.clear();
}

/**
 * Build the directory from its sources. `sources` (tests): { profiles, users,
 * bibo, overrides }; by default read from HR, Qodo accounts, BiBo and
 * `personNames`.
 */
export function buildNameDirectory({ profiles = [], users = [], bibo = [], overrides = [] } = {}) {
  const people = [];
  const byUser = new Map();
  const byEmail = new Map();
  const byCode = new Map();
  const remember = (person) => {
    if (person.userId) byUser.set(person.userId, person);
    for (const address of person.emails) byEmail.set(address, person);
    if (person.code) byCode.set(String(person.code), person);
  };
  const fresh = (extra) => ({ code: null, userId: null, biboIds: [], emails: [], hrAr: '', hrEn: '', accountName: '', biboName: '', biboAr: '', ar: '', en: '', names: [], ...extra });

  for (const profile of profiles) {
    if (!profile?.employeeCode) continue;
    const person = fresh({ code: String(profile.employeeCode), userId: profile.linkedUserId ?? null, hrAr: profile.nameArabic || '', hrEn: profile.nameEnglish || '', emails: [email(profile.companyEmail)].filter(Boolean) });
    people.push(person);
    remember(person);
  }
  for (const user of users) {
    if (!user?.id) continue;
    let person = byUser.get(user.id) ?? (user.email ? byEmail.get(email(user.email)) : null);
    if (!person) {
      person = fresh({ userId: user.id });
      people.push(person);
    }
    person.userId ??= user.id;
    person.accountName = user.name || '';
    if (user.email && !person.emails.includes(email(user.email))) person.emails.push(email(user.email));
    remember(person);
  }
  // BiBo: by e-mail, else by a name that fits one person exactly (two devices = two rows, one person).
  const candidates = () => people.map((person) => ({ id: person, names: [person.hrAr, person.hrEn, person.accountName].filter(Boolean), person }));
  for (const row of bibo) {
    if (!row?.user_id) continue;
    let person = row.email ? byEmail.get(email(row.email)) : null;
    if (!person && row.name) {
      const { matches, ambiguous } = matchPeople(row.name, candidates());
      const strong = matches.filter((match) => match.strong);
      if (!ambiguous && strong.length === 1) person = strong[0].person;
    }
    if (!person) {
      person = fresh({});
      people.push(person);
    }
    person.biboIds.push(row.user_id);
    person.biboName ||= row.name || '';
    person.biboAr ||= row.name_ar || '';
    if (row.email && !person.emails.includes(email(row.email))) person.emails.push(email(row.email));
    remember(person);
  }

  for (const person of people) {
    person.ar = person.hrAr || (isArabic(person.accountName) ? person.accountName : '') || person.biboAr || '';
    person.en = person.hrEn || (isLatin(person.accountName) ? person.accountName : '') || person.biboName || '';
    person.arSource = person.hrAr ? 'hr' : isArabic(person.accountName) && person.accountName ? 'account' : person.biboAr ? 'bibo' : null;
  }

  // The owner's corrections: matched by the person they were made for, else by any name given.
  for (const fix of overrides) {
    if (fix?.cancelledAt) continue;
    const person =
      (fix.userId && byUser.get(fix.userId)) ||
      (fix.code && byCode.get(String(fix.code))) ||
      (fix.email && byEmail.get(email(fix.email))) ||
      people.find((candidate) => (fix.aliases ?? []).some((alias) => [candidate.hrAr, candidate.hrEn, candidate.accountName, candidate.biboName, candidate.biboAr].some((name) => name && key(name) === key(alias))));
    if (!person) continue;
    if (fix.ar) {
      person.ar = fix.ar;
      person.arSource = 'corrected';
    }
    if (fix.en) person.en = fix.en;
    person.aliases = [...new Set([...(person.aliases ?? []), ...(fix.aliases ?? [])])];
  }

  const index = new Map();
  for (const person of people) {
    person.names = [...new Set([person.ar, person.en, person.hrAr, person.hrEn, person.accountName, person.biboName, person.biboAr, ...(person.aliases ?? [])].filter(Boolean))];
    for (const name of person.names) {
      const k = key(name);
      if (!k) continue;
      if (!index.has(k)) index.set(k, new Set());
      index.get(k).add(person);
    }
  }
  return { people, byUser, byEmail, byCode, index, byBibo: new Map(people.flatMap((person) => person.biboIds.map((id) => [id, person]))) };
}

/** The directory for the viewer's organisation, cached ten minutes. */
export async function nameDirectory(viewer, { deps = {} } = {}) {
  const organizationId = organizationOf(viewer);
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.directory;
  const [state, users, overrides, bibo] = await Promise.all([
    (deps.organizationState ?? organizationState)(organizationId).catch(() => null),
    (deps.users ?? (() => find('users', (user) => organizationOf(user) === organizationId && isActiveUser(user))))().catch(() => []),
    (deps.overrides ?? (() => find(NAMES, (doc) => doc.organizationId === organizationId)))().catch(() => []),
    // BiBo is the owner's: its names join the directory, they never widen who sees whom.
    (deps.bibo ?? (() => (biboAiConfig().enabled ? biboTeam() : [])))().catch(() => []),
  ]);
  const directory = buildNameDirectory({ profiles: [...(state?.profiles?.values?.() ?? [])], users, bibo, overrides });
  cache.set(organizationId, { at: Date.now(), directory });
  return directory;
}

/**
 * The person a name, e-mail or id belongs to, or null. An exact name (any
 * script, any source) first; then the name matched by sound, only when it
 * fits exactly one person.
 */
export function personByName(directory, { name, email: address, userId, biboId, code } = {}) {
  if (!directory) return null;
  if (userId && directory.byUser.get(userId)) return directory.byUser.get(userId);
  if (biboId && directory.byBibo.get(biboId)) return directory.byBibo.get(biboId);
  if (code && directory.byCode.get(String(code))) return directory.byCode.get(String(code));
  if (address && directory.byEmail.get(email(address))) return directory.byEmail.get(email(address));
  if (!name) return null;
  const exact = directory.index.get(key(name));
  if (exact?.size === 1) return [...exact][0];
  if (exact?.size > 1) return null;
  const { matches, ambiguous } = matchPeople(name, directory.people.map((person) => ({ id: person, names: person.names, person })));
  const strong = matches.filter((match) => match.strong);
  return !ambiguous && strong.length === 1 ? strong[0].person : null;
}

/** «الاسم بالعربي» for display: the right Arabic spelling when known, else the name as given. */
export function arabicNameOf(directory, query, fallback = '') {
  const person = personByName(directory, query);
  return person?.ar || fallback || person?.en || '';
}

/**
 * Every `{ name }` in a tool's answer (BiBo's rows, a list of people) gets
 * the person's right Arabic (`name_ar`) and English (`name_en`) names beside
 * it — BiBo's own `name_ar` is replaced when the directory knows better.
 */
export function withPersonNames(value, directory, depth = 0) {
  if (!directory || depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => withPersonNames(item, directory, depth + 1));
  const out = {};
  for (const [field, item] of Object.entries(value)) out[field] = withPersonNames(item, directory, depth + 1);
  const name = typeof value.name === 'string' ? value.name : typeof value.employee_name === 'string' ? value.employee_name : null;
  if (name || value.user_id) {
    const person = personByName(directory, { biboId: value.user_id, email: value.email, name });
    if (person) {
      if (person.ar) out.name_ar = person.ar;
      if (person.en) out.name_en = person.en;
    }
  }
  return out;
}

/** A tool's answer (text or JSON) with the right names added; anything else returned as it came. */
export function annotateToolOutput(output, directory) {
  if (!directory) return output;
  if (typeof output === 'string') {
    const text = output.trim();
    if (!text.startsWith('{') && !text.startsWith('[')) return output;
    try {
      return withPersonNames(JSON.parse(text), directory);
    } catch {
      return output;
    }
  }
  return withPersonNames(output, directory);
}

/** Who may correct a spelling: the owner and HR. */
export const canFixNames = (user) => user?.role === 'admin' || can(user, PERMISSIONS.HR_MANAGE) || can(user, PERMISSIONS.USERS_MANAGE);

/** Save a correction («اسم Shahenda بالعربي شاهندة»). */
export async function setNameSpelling(viewer, { name, arabic, english } = {}, { deps = {} } = {}) {
  if (!canFixNames(viewer)) return { saved: false, error: 'Only the owner or HR can correct how a name is spelled.' };
  const ar = String(arabic || '').trim().slice(0, 120);
  const en = String(english || '').trim().slice(0, 120);
  if (!ar && !en) return { saved: false, error: 'Give the Arabic or the English spelling.' };
  if (ar && !ARABIC.test(ar)) return { saved: false, error: '"arabic" must be written in Arabic letters.' };
  if (en && !LATIN.test(en)) return { saved: false, error: '"english" must be written in Latin letters.' };
  const directory = await nameDirectory(viewer, { deps });
  const exact = directory.index.get(key(name));
  if (exact && exact.size > 1) return { saved: false, ambiguous: true, matches: [...exact].map((person) => person.ar || person.en), error: 'That name fits more than one person: ask which one.' };
  const person = personByName(directory, { name });
  if (!person) return { saved: false, error: `Nobody goes by «${name}» in HR, Qodo or BiBo.` };
  const doc = {
    id: crypto.randomUUID(),
    organizationId: organizationOf(viewer),
    ...(person.userId ? { userId: person.userId } : {}),
    ...(person.code ? { code: person.code } : {}),
    ...(person.emails[0] ? { email: person.emails[0] } : {}),
    aliases: [...new Set([String(name || '').trim(), ...person.names])].filter(Boolean).slice(0, 12),
    ...(ar ? { ar } : {}),
    ...(en ? { en } : {}),
    by: viewer.id,
    at: new Date().toISOString(),
    cancelledAt: null,
  };
  // One correction per person: the newest wins, older ones are retired.
  const older = await (deps.find ?? find)(NAMES, (item) => item.organizationId === doc.organizationId && !item.cancelledAt && ((doc.userId && item.userId === doc.userId) || (doc.code && item.code === doc.code)));
  const store = deps.store ?? (await getStore());
  for (const item of older) await store.update(NAMES, item.id, { cancelledAt: doc.at });
  await (deps.create ?? create)(NAMES, doc);
  cache.delete(doc.organizationId);
  return { saved: true, arabic: ar || person.ar, english: en || person.en, before: { arabic: person.ar, english: person.en } };
}

/** People whose Arabic name is missing or only BiBo's guess — what the owner may want to check. */
export function nameGaps(directory) {
  return directory.people
    .filter((person) => person.en && (!person.ar || person.arSource === 'bibo'))
    .map((person) => ({ english: person.en, arabic: person.ar || null, arabicFrom: person.arSource ?? 'none' }))
    .sort((a, b) => a.english.localeCompare(b.english));
}

export function nameTools() {
  return [
    {
      name: 'set_name_spelling',
      write: true,
      title: 'Correct how a name is spelled',
      description:
        'Saves how a person\'s name is written in Arabic and/or English — when the owner (or HR) says a name is spelled wrong ' +
        '(«اسم Shahenda بالعربي شاهندة», «اكتب اسم سلاف بالإنجليزي Sulaf»). Every answer after this uses that spelling. ' +
        'name = the name as it appears now (any script); arabic / english = the right spelling.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The person, as they are known now (Arabic or English, or e-mail).' },
          arabic: { type: 'string', description: 'The right Arabic spelling.' },
          english: { type: 'string', description: 'The right English spelling.' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      async run(args, { user }) {
        return setNameSpelling(user, args);
      },
    },
    {
      name: 'name_spellings',
      title: 'Names in Arabic and English',
      description:
        'The name directory: each person\'s Arabic and English name (HR file, Qodo account, BiBo, and the owner\'s corrections). ' +
        'With "name": that one person. Without: the people whose Arabic name is missing or only guessed — to check and correct with set_name_spelling.',
      inputSchema: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false },
      async run(args, { user }) {
        if (!canFixNames(user)) return { error: 'Only the owner or HR can read the name directory.' };
        const directory = await nameDirectory(user);
        if (args?.name) {
          const person = personByName(directory, { name: args.name });
          return person ? { arabic: person.ar || null, english: person.en || null, arabicFrom: person.arSource, otherNames: person.names } : { found: false };
        }
        const gaps = nameGaps(directory);
        return { people: directory.people.length, missingOrGuessedArabic: gaps.length, gaps: gaps.slice(0, 80) };
      },
    },
  ];
}
