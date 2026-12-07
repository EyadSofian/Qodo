import { useId, useState } from 'react';
import { Plus } from 'lucide-react';
import { ACCOUNTING_RATINGS, accountingStatus } from '@shared/accountingWorkbook';
import { cx } from '../../lib/utils';
import { formatPercent, formatPeriod, formatScore, type KPIScorecard, type KPITemplate } from '../../lib/kpi';

const actions = [
  { ar: 'منح مكافأة أداء – تكليف بمهام إضافية', en: 'Performance reward and additional responsibilities' },
  { ar: 'متابعة وتشجيع – وضع خطة تطوير', en: 'Follow-up, encouragement and a development plan' },
  { ar: 'خطة تحسين فورية – تدريب مكثف', en: 'Immediate improvement plan and focused training' },
  { ar: 'خطة تصحيحية – مراجعة مع المدير المباشر', en: 'Corrective plan and a review with the direct manager' },
];

export function AccountingRatingGuide({ lang }: { lang: 'ar' | 'en' }) {
  const l = (ar: string, en: string) => lang === 'ar' ? ar : en;
  return (
    <div className="overflow-x-auto rounded-xl border border-surface-line">
      <table className="w-full min-w-[32rem] text-start text-sm">
        <caption className="p-4 text-start font-bold text-ink">{l('نظام التقييم والدرجات', 'Rating system')}</caption>
        <thead className="border-b border-surface-line bg-surface-bg text-ink-muted">
          <tr>{[l('المستوى', 'Level'), l('النسبة المئوية', 'Percentage'), l('التقدير', 'Grade'), l('الإجراء المقترح', 'Suggested action')].map(x => <th key={x} className="p-3 text-start">{x}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-surface-line">
          {ACCOUNTING_RATINGS.map((rating, index) => (
            <tr key={rating.id}>
              <td className="p-3 font-bold" style={{ color: rating.color }}>{rating[lang]}</td>
              <td className="p-3" dir="ltr">{['≥ 90%', '75% – < 90%', '60% – < 75%', '< 60%'][index]}</td>
              <td className="p-3">{rating.grade}</td><td className="p-3">{actions[index][lang]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AccountingWorkbookTable({ template, card, lang, editable = false, onPatch }: {
  template: KPITemplate;
  card?: KPIScorecard;
  lang: 'ar' | 'en';
  editable?: boolean;
  onPatch?: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const l = (ar: string, en: string) => lang === 'ar' ? ar : en;
  const [invalid, setInvalid] = useState('');
  const errorId = useId();
  const scored = card?.result.groups.flatMap(group => group.kpis) ?? [];
  const rows = template.groups.flatMap(group => group.kpis);
  const setNumber = (id: string, key: 'actual' | 'target', text: string) => {
    const value = text.trim() === '' ? null : Number(text);
    if (value !== null && (!Number.isFinite(value) || value < 0 || (key === 'target' && value === 0))) {
      setInvalid(l('الفعلي لازم يكون صفر أو أكبر، والمستهدف أكبر من صفر.', 'Actual must be zero or more and target greater than zero.'));
      return;
    }
    setInvalid('');
    const existing = card?.values?.[id] ?? { actual: null, target: null, note: '' };
    const current = scored.find(row => row.id === id);
    if (value !== (current?.[key] ?? null)) void onPatch?.({ values: { ...card?.values, [id]: { ...existing, [key]: value } } });
  };
  const total = card?.result.workbook;
  const totalStatus = accountingStatus(card?.result.approved.percent ?? null);
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-xl border border-surface-line">
        <table className="w-full min-w-[64rem] border-collapse text-sm">
          <caption className="sr-only">{l(template.ar, template.en)}</caption>
          <thead className="bg-[#00168F] text-white">
            <tr>{['#', l('اسم المعيار / المؤشر', 'Criterion / indicator'), l('الهدف المستهدف', 'Target'), l('الإنجاز الفعلي', 'Actual achievement'), l('نسبة التحقق %', 'Achievement %'), l('الحالة', 'Status'), l('طريقة التحقق من المعيار', 'Verification method')].map(label => <th key={label} className="border-e border-white/15 p-3 text-start">{label}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-surface-line">
            {rows.map((row, index) => {
              const current = scored.find(item => item.id === row.id);
              const status = accountingStatus(current?.ratio === null || current?.ratio === undefined ? null : current.ratio * 100);
              return (
                <tr key={row.id} className="even:bg-neutral-50">
                  <td className="p-3 tabular-nums">{index + 1}</td>
                  <th scope="row" className="min-w-64 p-3 text-start font-semibold">{l(row.ar, row.en ?? row.ar)}</th>
                  {(['target', 'actual'] as const).map(key => (
                    <td key={key} className={cx('w-28 p-2', key === 'actual' && 'bg-warning-50')}>
                      {card ? (
                        <input
                          key={key + row.id + String(current?.[key])}
                          className={cx('field min-w-24 text-center tabular-nums', key === 'actual' && 'border-warning-200 bg-warning-50')}
                          type="number" step="any" min={key === 'target' ? '0.01' : '0'}
                          aria-label={l(row.ar, row.en ?? row.ar) + ' ' + l(key === 'target' ? 'المستهدف' : 'الفعلي', key === 'target' ? 'Target' : 'Actual')}
                          aria-describedby={invalid ? errorId : undefined}
                          defaultValue={current?.[key] ?? ''} disabled={!editable}
                          onChange={() => setInvalid('')}
                          onBlur={event => setNumber(row.id, key, event.target.value)}
                        />
                      ) : <span className="block text-center">{key === 'target' ? row.target : '—'}</span>}
                    </td>
                  ))}
                  <td className="p-3 text-center font-bold tabular-nums">{formatPercent(current?.ratio === null || current?.ratio === undefined ? null : current.ratio * 100)}</td>
                  <td className="whitespace-nowrap p-3 font-semibold" style={{ color: status?.color }}>{status ? status[lang] : '—'}</td>
                  <td className="min-w-64 p-3 text-[13px] leading-6">{row.source}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="border-t-2 border-[#00168F] bg-info-50 font-bold text-ink">
            <tr>
              <th colSpan={2} className="p-3 text-start">{l('الإجمالي', 'Total')}</th>
              <td className="p-3 text-center">{formatScore(total?.totalTarget ?? rows.reduce((s, row) => s + (row.target ?? 0), 0))}</td>
              <td className="p-3 text-center">{card ? formatScore(total?.totalActual ?? null) : '—'}</td>
              <td className="p-3 text-center">{formatPercent(card?.result.approved.percent ?? null)}</td>
              <td className="p-3" style={{ color: totalStatus?.color }}>{totalStatus ? totalStatus[lang] : '—'}</td><td />
            </tr>
          </tfoot>
        </table>
      </div>
      {invalid && <p id={errorId} role="alert" className="text-sm text-status-bad">{invalid}</p>}
      <p className="text-xs leading-6 text-ink-muted">
        {l('أدخل الإنجاز الفعلي في الخلايا الصفراء. الإجمالي = مجموع الإنجاز الفعلي ÷ مجموع المستهدف. الخانات الفارغة تتحسب صفر في الإجمالي، وتظل البطاقة غير مكتملة لحد تسجيلها.', 'Enter actual achievement in the yellow cells. Total = sum of actual achievement ÷ sum of targets. Empty actuals count as zero in the total and remain incomplete.')}
      </p>
    </div>
  );
}

export function AccountingWorkbookDesk({ templates, scorecards, lang, canCreate, onCreate, onOpen }: {
  templates: KPITemplate[];
  scorecards: KPIScorecard[];
  lang: 'ar' | 'en';
  canCreate: boolean;
  onCreate: (templateId: string) => void;
  onOpen: (id: string) => void;
}) {
  const l = (ar: string, en: string) => lang === 'ar' ? ar : en;
  const [selected, setSelected] = useState('');
  const prefix = useId();
  const tabs = [...templates.map(t => ({ id: t.id, label: l(t.ar, t.en) })), { id: 'ratings', label: l('نظام التقييم', 'Rating system') }];
  const active = tabs.some(t => t.id === selected) ? selected : tabs[0]?.id;
  const template = templates.find(t => t.id === active);
  const cards = scorecards.filter(card => card.templateId === active);
  const retiredCards = scorecards.filter(card => !templates.some(template => template.id === card.templateId));
  return (
    <section className="hr-panel overflow-hidden">
      <div role="tablist" aria-label={l('بطاقات قسم المحاسبة', 'Accounting scorecards')} className="flex gap-1 overflow-x-auto border-b border-surface-line bg-neutral-50 px-3 pt-3">
        {tabs.map((tab, index) => (
          <button
            key={tab.id} id={prefix + tab.id} type="button" role="tab" aria-selected={active === tab.id}
            aria-controls={prefix + '-panel'} tabIndex={active === tab.id ? 0 : -1}
            onClick={() => setSelected(tab.id)}
            onKeyDown={event => {
              const rtl = lang === 'ar';
              let next = index;
              if (event.key === 'ArrowRight') next = (index + (rtl ? -1 : 1) + tabs.length) % tabs.length;
              else if (event.key === 'ArrowLeft') next = (index + (rtl ? 1 : -1) + tabs.length) % tabs.length;
              else if (event.key === 'Home') next = 0;
              else if (event.key === 'End') next = tabs.length - 1;
              else return;
              event.preventDefault(); setSelected(tabs[next].id); document.getElementById(prefix + tabs[next].id)?.focus();
            }}
            className={cx('shrink-0 rounded-t-xl px-4 py-3 text-sm font-bold', active === tab.id ? 'bg-[#00168F] text-white' : 'text-ink-muted hover:bg-white')}
          >{tab.label}</button>
        ))}
      </div>
      <div id={prefix + '-panel'} role="tabpanel" aria-labelledby={prefix + active} className="space-y-4 p-4 sm:p-5">
        {template ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold text-ink">{l('بطاقة مؤشرات الأداء – ', 'KPI scorecard – ') + l(template.ar, template.en)}</h2>
              {canCreate && <button type="button" className="btn-primary btn-sm" onClick={() => onCreate(template.id)}><Plus size={15} />{l('تقييم موظف', 'Evaluate an employee')}</button>}
            </div>
            {cards.length > 0 && <div className="grid gap-2 sm:grid-cols-2">
              {cards.map(card => (
                <button key={card.id} type="button" onClick={() => onOpen(card.id)} className="rounded-xl border border-surface-line p-3 text-start hover:bg-info-50">
                  <span className="block font-bold">{card.subjectName}</span>
                  <span className="mt-1 flex justify-between gap-2 text-sm text-ink-muted"><span>{formatPeriod(card.period, lang)} · {card.status === 'final' ? l('معتمدة', 'Final') : l('مسودة', 'Draft')}</span><b>{formatPercent(card.result.approved.percent)}</b></span>
                </button>
              ))}
            </div>}
            <AccountingWorkbookTable key={template.id} template={template} lang={lang} />
          </>
        ) : <AccountingRatingGuide lang={lang} />}
        {retiredCards.length > 0 && <details className="border-t border-surface-line pt-3"><summary className="cursor-pointer text-sm text-ink-muted">{l('بطاقات محفوظة بالقوالب السابقة', 'Saved cards from previous templates')}</summary>
          {retiredCards.map(card => <button key={card.id} className="btn-ghost mt-2 block" onClick={() => onOpen(card.id)}>{card.subjectName} · {formatPeriod(card.period, lang)}</button>)}
        </details>}
      </div>
    </section>
  );
}
