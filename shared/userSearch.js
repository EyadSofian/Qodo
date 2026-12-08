// Search on the admin Users screen. The caller hands over every text a person
// can be found by — name, email, job title, department, sub-team, role, in
// both languages — and the query matches when each of its words appears in one
// of them, so «sales manager» finds a Sales manager and «احمد» finds «أحمد».

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function comparableText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/ـ/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (digit) => String(ARABIC_DIGITS.indexOf(digit)))
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function matchesUserSearch(fields, query) {
  const terms = comparableText(query).split(' ').filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = ` ${fields.map(comparableText).filter(Boolean).join(' ')} `;
  return terms.every((term) => haystack.includes(term));
}
