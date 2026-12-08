/** The KPI rating ladder, on its own so the browser can grade a number without the whole KPI catalogue. */

/**
 * The shared rating ladder. Every workbook prints these same five bands.
 *
 * The colours run green to red in one direction and never double back. A grade
 * scale is the one place in this app where colour carries the meaning rather
 * than decorating it, so it deliberately does not follow the brand ramp: two
 * adjacent bands that read as "blue then orange" would leave the reader
 * working out which of them is better.
 */
export const KPI_RATINGS = [
  { id: 'excellent', min: 90, ar: 'ممتاز', en: 'Excellent', color: '#27975C' },
  { id: 'very_good', min: 80, ar: 'جيد جداً', en: 'Very good', color: '#32B771' },
  { id: 'good', min: 70, ar: 'جيد', en: 'Good', color: '#FF9A32' },
  { id: 'fair', min: 60, ar: 'مقبول', en: 'Fair', color: '#E05500' },
  { id: 'weak', min: -Infinity, ar: 'ضعيف', en: 'Weak', color: '#CF3036' },
];

export function kpiRatingFor(percent) {
  if (!Number.isFinite(percent)) return null;
  return KPI_RATINGS.find((rating) => percent >= rating.min) ?? KPI_RATINGS.at(-1);
}
