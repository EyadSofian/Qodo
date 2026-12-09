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

// Half a name that belongs with the next word: «عبد الله» is «عبدالله», "Abd El
// Rahman" is "Abdelrahman", "El Sayed" is "Elsayed". Dropping «عبد» instead
// left «الله», which matched nobody called «عبدالله».
const JOIN_ARABIC = new Set(['عبد', 'عبدال', 'ابو', 'ال', 'بو']);
const JOIN_LATIN = new Set(['abd', 'abdel', 'abdul', 'abdal', 'abdil', 'abdol', 'abu', 'abou', 'abo', 'el', 'al']);
const ARABIC_SCRIPT = /[\u0600-\u06ff]/;
// Words that are no name at all, and titles.
const PARTICLES = new Set(['bin', 'ben', 'بن', 'eng', 'mr', 'mrs', 'miss', 'ms', 'dr', 'م', 'د', 'مهندس', 'المهندس', 'دكتور', 'الدكتور']);

function words(value) {
  const out = [];
  let pending = '';
  for (const word of normalizeName(value).split(' ').filter(Boolean)) {
    const joined = pending + word;
    if ((ARABIC_SCRIPT.test(joined) ? JOIN_ARABIC : JOIN_LATIN).has(joined)) {
      pending = joined;
      continue;
    }
    out.push(joined);
    pending = '';
  }
  if (pending) out.push(pending);
  return out;
}

/** The normalised name with compound names joined, for exact-name keys. */
export function normalizePersonName(value) {
  return words(value).join(' ');
}

// "th" may be ث or ت+ح, "Fathy" is «فتحي»: a second, looser key without h.
const loose = (skeleton) => skeleton.replace(/h/g, '');

/** The word, and the word without a leading article: «السيد» is also «سيد», "Elsayed" "sayed". */
const withoutArticle = (word) => {
  const bare = word.replace(/^(ال|el|al)(?=.{2,})/, '');
  return bare === word ? [word] : [word, bare];
};

/**
 * Latin vowels kept as places: "Mohamed", "Mohammed", "Muhammad" → "mVhVmVd",
 * but "Mahmoud" → "mVhmVd". Two spellings of one name differ in which vowels
 * they use, not in where the vowels fall.
 */
function latinShape(word) {
  let out = String(word).replace(/[^a-z]/g, '').replace(/[aeiouyw]+/g, 'V').replace(/(.)\1+/g, '$1');
  if (out.length > 2) out = out.replace(/hV?$/, '').replace(/V$/, '');
  return out;
}

/**
 * Same sound, and within one script not two different names: «محمد» and
 * «محمود» share their consonants but are written differently, so are
 * "Mohamed" and "Mahmoud". Across scripts the consonants are all there is.
 */
function sameName(a, b) {
  const one = nameSkeleton(a);
  const other = nameSkeleton(b);
  if (!one || !(one === other || (loose(one) && loose(one) === loose(other)))) return false;
  const arabicA = ARABIC_SCRIPT.test(a);
  if (arabicA !== ARABIC_SCRIPT.test(b)) return true;
  return arabicA ? [...a].length === [...b].length : latinShape(a) === latinShape(b);
}

function wordScore(queryWord, nameWords) {
  let best = 0;
  for (const word of nameWords) {
    if (word === queryWord) return 3;
    for (const asked of withoutArticle(queryWord)) {
      for (const known of withoutArticle(word)) {
        if (asked === known) best = Math.max(best, 3);
        else if (sameName(asked, known)) best = Math.max(best, 2);
        else if (asked.length >= 3 && known.startsWith(asked)) best = Math.max(best, 1);
      }
    }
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
  const queryArabic = ARABIC_SCRIPT.test(queryWords.join(''));
  const scored = [];
  for (const person of people) {
    if (email) {
      if (person.names.some((name) => String(name).trim().toLowerCase() === email)) scored.push({ ...person, score: 100, strong: true });
      continue;
    }
    const allWords = [...new Set(person.names.flatMap((name) => words(String(name).replace(/@.*$/, '').replace(/[._-]+/g, ' '))))];
    // Across scripts only for someone with no name in the script typed: an
    // Arabic «محمد» is compared with «محمود», not with the sound of "Mahmoud".
    const sameScript = allWords.filter((word) => ARABIC_SCRIPT.test(word) === queryArabic);
    const nameWords = sameScript.length ? sameScript : allWords;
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
    // Did the words typed open one of their names, in order? «محمد عطية» is
    // Mohamed son of Atia («محمد عطية محمد عثمان»), not «محمد الشبراوي عطيه».
    const leadingHit = all && firstNameHit && queryWords.length > 1 && person.names.some((name) => {
      const nameWords = words(String(name).replace(/@.*$/, '').replace(/[._-]+/g, ' ')).filter((word) => !PARTICLES.has(word));
      return queryWords.every((word, index) => nameWords[index] && wordScore(word, [nameWords[index]]) >= 2);
    });
    if (all && queryWords.length) scored.push({ ...person, score: total + (firstNameHit ? 0.5 : 0) + (leadingHit ? 0.25 : 0), strong, firstNameHit, leadingHit });
  }
  scored.sort((a, b) => b.score - a.score);
  // Everyone whose every word matches (exactly or by sound) is a real candidate:
  // «مي» with three Mais is a question, whichever spelling ranks first.
  let strongMatches = scored.filter((person) => person.strong || person.score >= 100);
  if (strongMatches.some((person) => person.firstNameHit)) strongMatches = strongMatches.filter((person) => person.firstNameHit || person.score >= 100);
  if (strongMatches.some((person) => person.leadingHit)) strongMatches = strongMatches.filter((person) => person.leadingHit || person.score >= 100);
  const ambiguous = strongMatches.length > 1 || (strongMatches.length === 0 && scored.length > 0);
  return { matches: (strongMatches.length ? strongMatches : scored).slice(0, 10), ambiguous };
}
