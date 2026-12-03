const comparableName = (value) => String(value ?? '').normalize('NFKD')
  .replace(/\p{M}/gu, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي')
  .toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function matchesKpiSearch(card, period, query) {
  if (period !== 'all' && card.period !== period) return false;
  const terms = comparableName(query).split(' ').filter(Boolean);
  const names = [card.subjectName, ...(card.subjectAliases ?? [])].map(comparableName);
  return names.some(name => terms.every(term => name.includes(term)));
}
