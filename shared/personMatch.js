/**
 * Finding a person by name, whichever script the name is written in.
 *
 * People say «مي» and the account says "Mai Ahmed"; they write "Mohamed" and
 * HR has «محمد». Each name is reduced to a consonant skeleton that Arabic and
 * Latin spellings share — vowels, long vowels and the letters that are vowels
 * in transliteration dropped, doubled letters collapsed, common digraphs
 * folded (sh, kh, th, gh, dh) — so «مي», "Mai", "May" and "Mai" all become
 * "m", «محمد» / "Mohamed" / "Mohammed" become "mhmd", «إياد» / "Eyad" "d".
 *
 * Matching is per word: every word of the query must match a word of one of
 * the person's names (account name, HR Arabic and English names, e-mail).
 * Exact words score above skeleton matches, which score above prefixes, so a
 * full name beats a first name. More than one person whose every word matches
 * is an ambiguity the caller must resolve by asking; prefix-only matches are
 * offered as suggestions, never taken as certain.
 */

const ARABIC = {
  ب: 'b', ت: 't', ث: 't', ج: 'j', ح: 'h', خ: 'k', د: 'd', ذ: 'd', ر: 'r', ز: 'z', س: 's', ش: 's', ص: 's', ض: 'd', ط: 't', ظ: 'z',
  غ: 'j', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', پ: 'b', چ: 'j', گ: 'j', ڤ: 'f',
};
const ARABIC_VOWELS = new Set(['ا', 'أ', 'إ', 'آ', 'ٱ', 'ى', 'ء', 'ئ', 'ؤ', 'ع', 'ة']);

/** Lower case, no diacritics or tatweel, Arabic letter forms unified. */
export function normalizeName(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[ؐ-ًؚ-ٰٟـ]/g, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function arabicSkeleton(word) {
  let out = '';
  const letters = [...String(word).normalize('NFKC').replace(/[ؐ-ًؚ-ٰٟـ]/g, '')];
  letters.forEach((letter, index) => {
    if (letter === 'و') out += index === 0 ? 'w' : '';
    else if (letter === 'ي') out += index === 0 ? 'y' : '';
    else if (ARABIC_VOWELS.has(letter)) out += '';
    else if (letter === 'ه' && index === letters.length - 1 && index > 0) out += '';
    else out += ARABIC[letter] ?? '';
  });
  return out;
}

function latinSkeleton(word) {
  let text = String(word).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
  text = text.replace(/sh|ch/g, 's').replace(/kh/g, 'k').replace(/th/g, 't').replace(/gh/g, 'j').replace(/dh/g, 'd').replace(/ph/g, 'f');
  text = text.replace(/q|c/g, 'k').replace(/g/g, 'j').replace(/x/g, 'ks').replace(/v/g, 'f').replace(/p/g, 'b');
  if (text.length > 1 && /[aeiou]h$/.test(text)) text = text.slice(0, -1); // Sarah, Hamzah
  let out = '';
  [...text].forEach((letter, index) => {
    if ('aeiou'.includes(letter)) return;
    if (letter === 'y' || letter === 'w') {
      if (index === 0) out += letter;
      return;
    }
    out += letter;
  });
  return out;
}

/** The shared consonant skeleton of one word, doubled letters collapsed. */
export function nameSkeleton(word) {
  const raw = /[؀-ۿ]/.test(word) ? arabicSkeleton(word) : latinSkeleton(word);
  return raw.replace(/(.)\1+/g, '$1');
}

const words = (value) => normalizeName(value).split(' ').filter(Boolean);
// Arabic name particles that are not names on their own.
const PARTICLES = new Set(['ال', 'عبد', 'abd', 'abdel', 'el', 'al', 'bin', 'ben', 'بن']);

// "th" may be ث or ت+ح, "Fathy" is «فتحي»: a second, looser key without h.
const loose = (skeleton) => skeleton.replace(/h/g, '');

function wordScore(queryWord, nameWords) {
  const skeleton = nameSkeleton(queryWord);
  let best = 0;
  for (const word of nameWords) {
    if (word === queryWord) return 3;
    const other = nameSkeleton(word);
    if (skeleton && (skeleton === other || (loose(skeleton) && loose(skeleton) === loose(other)))) best = Math.max(best, 2);
    else if (queryWord.length >= 3 && word.startsWith(queryWord)) best = Math.max(best, 1);
  }
  return best;
}

/**
 * Rank `people` ({ id, names: string[] , ... }) against a typed name.
 * Returns { matches: [...people with score], ambiguous }.
 */
export function matchPeople(query, people) {
  const asked = normalizeName(query);
  if (!asked) return { matches: [], ambiguous: false };
  const raw = String(query ?? '').trim().toLowerCase();
  const email = /^[^\s@]+@[^\s@]+$/.test(raw) ? raw : null;
  const queryWords = words(query).filter((word) => !PARTICLES.has(word));
  const scored = [];
  for (const person of people) {
    if (email) {
      if (person.names.some((name) => String(name).trim().toLowerCase() === email)) scored.push({ ...person, score: 100, strong: true });
      continue;
    }
    const nameWords = [...new Set(person.names.flatMap((name) => words(String(name).replace(/@.*$/, '').replace(/[._-]+/g, ' '))))];
    let total = 0;
    let strong = true;
    let all = true;
    for (const word of queryWords) {
      const score = wordScore(word, nameWords);
      if (!score) {
        all = false;
        break;
      }
      if (score < 2) strong = false;
      total += score;
    }
    // Did the first word typed match someone's first name? «أحمد» means Ahmed, not Mai Ahmed.
    const firstNames = person.names.map((name) => words(String(name).replace(/@.*$/, '').replace(/[._-]+/g, ' ')).find((word) => !PARTICLES.has(word))).filter(Boolean);
    const firstNameHit = all && queryWords.length > 0 && wordScore(queryWords[0], firstNames) >= 2;
    if (all && queryWords.length) scored.push({ ...person, score: total + (firstNameHit ? 0.5 : 0), strong, firstNameHit });
  }
  scored.sort((a, b) => b.score - a.score);
  // Everyone whose every word matches (exactly or by sound) is a real candidate:
  // «مي» with three Mais is a question, whichever spelling ranks first.
  let strongMatches = scored.filter((person) => person.strong || person.score >= 100);
  if (strongMatches.some((person) => person.firstNameHit)) strongMatches = strongMatches.filter((person) => person.firstNameHit || person.score >= 100);
  const ambiguous = strongMatches.length > 1 || (strongMatches.length === 0 && scored.length > 0);
  return { matches: (strongMatches.length ? strongMatches : scored).slice(0, 10), ambiguous };
}
