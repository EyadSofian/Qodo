const RATINGS = [
  { id: 'excellent', min: 90, ar: 'ممتاز', en: 'Excellent', color: '#27975C', grade: 'A' },
  { id: 'very_good', min: 75, ar: 'جيد جداً', en: 'Very good', color: '#32B771', grade: 'B' },
  { id: 'fair', min: 60, ar: 'مقبول', en: 'Fair', color: '#E05500', grade: 'C' },
  { id: 'weak', min: 0, ar: 'ضعيف', en: 'Weak', color: '#CF3036', grade: 'D' },
];

export const ACCOUNTING_RATINGS = RATINGS;

export function accountingStatus(percent) {
  if (percent === null) return null;
  if (percent >= 90) return { ar: 'محقق', en: 'Achieved', color: '#27975C' };
  if (percent >= 60) return { ar: 'قيد التحسين', en: 'Needs improvement', color: '#B34400' };
  return { ar: 'غير محقق', en: 'Not achieved', color: '#CF3036' };
}

export function scoreAccountingWorkbook(template, entry) {
  const definition = template.groups[0];
  const numeric = (value) => typeof value === 'number' && Number.isFinite(value) ? value : null;
  const kpis = definition.kpis.map((kpi) => {
    const stored = entry.values?.[kpi.id] ?? {};
    const target = numeric(stored.target) ?? kpi.target;
    const actual = numeric(stored.actual);
    const measured = actual !== null && actual >= 0 && target > 0;
    const ratio = measured ? actual / target : null;
    return { ...kpi, target, actual, measured, rawRatio: ratio, ratio, note: stored.note ?? '', score: null };
  });
  const totalTarget = kpis.reduce((sum, kpi) => sum + kpi.target, 0);
  const totalActual = kpis.reduce((sum, kpi) => sum + (kpi.actual ?? 0), 0);
  const measured = kpis.filter((kpi) => kpi.measured).length;
  const percent = measured && totalTarget > 0 ? totalActual / totalTarget * 100 : null;
  const score = percent ?? 0;
  const rating = percent === null ? null : RATINGS.find((item) => percent >= item.min) ?? RATINGS.at(-1);
  for (const kpi of kpis) kpi.score = kpi.measured && totalTarget > 0 ? kpi.actual / totalTarget * 100 : null;
  return {
    templateId: template.id,
    groups: [{
      ...definition, kpis, checklist: { ratio: null, counted: 0, notApplicable: 0, answered: 0, total: 0 },
      incentive: null, rawRatio: percent === null ? null : percent / 100, ratio: percent === null ? null : percent / 100,
      gated: false, performanceScore: percent, score: percent, percent,
      measuredWeight: 100, measuredCount: measured, kpiCount: kpis.length,
    }],
    performance: { score: percent, percent },
    verification: { ratio: null, counted: 0, answered: 0, total: 0 },
    approved: { score, max: 100, totalWeight: 100, percent, rating },
    completeness: { kpis: kpis.length, measured, checks: 0, answered: 0, complete: measured === kpis.length },
    workbook: { totalTarget, totalActual },
  };
}
