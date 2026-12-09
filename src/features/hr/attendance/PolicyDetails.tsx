import type { ReactNode } from 'react';
import { num, useHRText } from '../format';
import type { Localised } from '../types';
import { Card, SectionTitle } from '../ui/primitives';
import { Fact } from './components';
import { clock, clockText, minutesText, POLICY_STATUS, WEEKDAY, type AttendancePolicy, type PolicyCounts, type PolicyDay } from './model';

const REASON: Record<string, Localised> = {
  unknown_department: { ar: 'القسم غير محدد في اللائحة المرفقة.', en: 'This department has no plan in the draft policy.' },
  shift_required: { ar: 'حدّد وردية الموظف في البيانات الوظيفية.', en: 'Set the employee’s assigned shift in their employment record.' },
  rest_days_required: { ar: 'حدّد يومَي الراحة في البيانات الوظيفية.', en: 'Set both rest days in the employee’s employment record.' },
  before_hire: { ar: 'قبل التعيين', en: 'Before hiring' },
  departed: { ar: 'من تاريخ الاستقالة أو انتهاء الخدمة', en: 'On or after departure' },
  exempt: { ar: 'معفى من تسجيل البصمة', en: 'Exempt from fingerprint tracking' },
  employment_dates: { ar: 'تحتاج فترة خدمة الموظف للمراجعة.', en: 'Review the employee’s employment dates.' },
  weekly_rest: { ar: 'راحة أسبوعية مسجلة', en: 'Scheduled weekly rest' },
  annual: { ar: 'إجازة سنوية معتمدة في Odoo', en: 'Annual leave approved in Odoo' },
  sick: { ar: 'إجازة مرضية معتمدة في Odoo', en: 'Sick leave approved in Odoo' },
  holiday: { ar: 'إجازة رسمية معتمدة في Odoo', en: 'Public holiday approved in Odoo' },
  leave: { ar: 'إجازة معتمدة في Odoo', en: 'Leave approved in Odoo' },
  approved_remote: { ar: 'طلب معتمد في Odoo', en: 'Approved request in Odoo' },
  detected_holiday: { ar: 'جهاز البصمة قدّر وجود عطلة. راجع اعتمادها.', en: 'The fingerprint service inferred a holiday. Verify it.' },
  partial_leave: { ar: 'راجع مدة الإجازة الجزئية وساعات الوردية المطلوبة.', en: 'Review partial leave duration and required shift hours.' },
  partial_leave_no_punch: { ar: 'إذن أو نصف يوم إجازة معتمد، وساعات العمل المتبقية بلا بصمة.', en: 'Approved permission or half-day leave, with no punch for the remaining hours.' },
  manual_exception: { ar: 'راجع تفاصيل المأمورية أو التدريب أو تبديل الراحة في الطلب المعتمد.', en: 'Review the approved mission, training or rest-day swap.' },
  punch_correction: { ar: 'يوجد طلب تصحيح معتمد. راجع بصمة الدخول أو الخروج الناقصة.', en: 'A correction was approved. Review the missing entry or exit punch.' },
  permission_duration: { ar: 'مدة الإذن المسجلة غير كافية للاحتساب.', en: 'The recorded permission duration needs verification.' },
  permission_units: { ar: 'راجع مدة طلب الإذن. الخطة تسجّل الإذن ساعة أو ساعتين.', en: 'Review the permission duration. The plan uses one- or two-hour requests.' },
  permission_limit: { ar: 'الأذونات تتجاوز ساعتين في اليوم أو 4 ساعات في دورة الإقفال.', en: 'Permissions exceed two hours per day or four hours per closing cycle.' },
  time_off_unavailable: { ar: 'تعذّر التحقق من طلبات Odoo لهذه الفترة.', en: 'Odoo requests could not be verified for this period.' },
  day_open: { ar: 'بانتظار إقفال يوم العمل ومزامنة البصمات.', en: 'Awaiting the end of the workday and punch sync.' },
  unsynced: { ar: 'سجل البصمات لهذا اليوم غير مكتمل.', en: 'Punch data for this workday is incomplete.' },
};

export function PlanLabel({ policy }: { policy: AttendancePolicy }) {
  const { t } = useHRText();
  if (policy.exempt) return t('معفى من البصمة', 'Fingerprint exempt');
  if (policy.plan === 'fixed') return t('خطة الدوام الثابت', 'Fixed-shift plan');
  if (policy.plan === 'rotating') return t('خطة الدوام المتغير', 'Rotating plan');
  if (policy.plan === 'it') return t('خطة تقنية المعلومات', 'IT plan');
  return t('خطة غير محددة', 'No plan mapped');
}

export function PlanRules({ policy, department = false }: { policy: AttendancePolicy; department?: boolean }) {
  const { t, lang, pick } = useHRText();
  if (policy.exempt || !policy.plan) return null;
  const fixed = policy.plan === 'fixed';
  const arrival = fixed
    ? department
      ? t('10 ص–6 م أو 11 ص–7 م', '10 AM–6 PM or 11 AM–7 PM')
      : policy.start === null ? t('الوردية غير محددة', 'Shift unassigned') : `${clock(policy.start, lang)} – ${clock(policy.start + policy.requiredMinutes, lang)}`
    : `${clock(policy.start, lang)} – ${clock(policy.latestStart, lang)}`;
  const rest = policy.restDays?.map((day) => pick(WEEKDAY[(day + 6) % 7])).join(t(' و', ' and ')) ??
    (policy.plan === 'it' ? t('يومان من الخميس والجمعة والسبت', 'Two of Thu, Fri and Sat') : t('يومان حسب جدول الموظف', 'Two days on the employee’s roster'));
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Fact label={fixed ? t('الوردية', 'Shift') : t('نافذة الحضور', 'Arrival window')} value={arrival} />
      <Fact label={t('الراحة الأسبوعية', 'Weekly rest')} value={rest} />
      <Fact label={t('المطلوب يوميًا', 'Required per day')} value={minutesText(policy.requiredMinutes, lang)} />
      <Fact label={t('سماح التأخير', 'Late grace')} value={policy.exemptFromLateness ? t('معفى', 'Exempt') : minutesText(policy.graceMinutes, lang)} />
    </dl>
  );
}

export function PolicySummary({ policy, counts, action }: { policy: AttendancePolicy; counts?: PolicyCounts; action?: ReactNode }) {
  const { t, lang, pick } = useHRText();
  return (
    <Card>
      <SectionTitle title={<PlanLabel policy={policy} />} hint={t('تقييم حسب مسودة لائحة Engosoft لعام 2026. دورة الإقفال من 20 إلى 19، وأساسها 30 يومًا.', 'Assessment against the 2026 Engosoft draft policy. The closing cycle runs from the 20th to the 19th on a 30-day basis.')} action={action} />
      <PlanRules policy={policy} />
      {!policy.exempt && policy.issues.length > 0 && <ul className="mt-3 space-y-1 text-[12px] text-warning-800">{policy.issues.map((issue) => <li key={issue}>{pick(REASON[issue])}</li>)}</ul>}
      {counts && (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-neutral-100 pt-4 sm:grid-cols-4">
            <Fact label={t('أيام ملتزمة', 'Compliant days')} value={num(counts.compliant, lang)} tone="good" />
            <Fact label={t('أيام بها مخالفات', 'Days with exceptions')} value={num(counts.issues, lang)} tone={counts.issues ? 'warn' : undefined} />
            <Fact label={t('أيام تحتاج مراجعة', 'Days to review')} value={num(counts.review, lang)} />
            <Fact label={t('أيام لم تكتمل', 'Days awaiting closure')} value={num(counts.pending, lang)} />
          </dl>
          <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-neutral-100 pt-4 sm:grid-cols-4">
            <Fact label={t('ساعات البصمة', 'Time between punches')} value={minutesText(counts.workedMinutes, lang)} />
            <Fact label={t('الساعات المطلوبة', 'Required time')} value={minutesText(counts.requiredMinutes, lang)} />
            <Fact label={t('إجمالي النقص', 'Total shortfall')} value={minutesText(counts.shortMinutes, lang)} />
            <Fact label={t('إضافي مسجّل', 'Recorded extra time')} value={minutesText(counts.extraMinutes, lang)} />
            <Fact label={t('صافي الساعات', 'Net time')} value={`${counts.extraMinutes < counts.shortMinutes ? '−' : ''}${minutesText(Math.abs(counts.extraMinutes - counts.shortMinutes), lang)}`} />
            <Fact label={t('أذونات محتسبة', 'Credited permissions')} value={minutesText(counts.permissionMinutes, lang)} />
          </dl>
        </>
      )}
    </Card>
  );
}

export function PolicyDayBadge({ day, preview = false }: { day: PolicyDay; preview?: boolean }) {
  const { pick, t } = useHRText();
  const lateArrival = preview && day.state === 'pending' && Boolean(day.lateMinutes);
  const meta = POLICY_STATUS[lateArrival ? 'late' : day.state];
  return <span className="rounded-full px-2.5 py-0.5 text-[11.5px] font-bold" style={{ background: `rgb(${meta.color} / 0.1)`, color: `rgb(${meta.color})` }}>{lateArrival ? t('وصول متأخر مبدئيًا', 'Late arrival · preliminary') : pick(meta.label)}</span>;
}

export function PolicyDayDetail({ day, date }: { day: PolicyDay; date: string }) {
  const { t, lang, pick } = useHRText();
  const minutes = (value: number | null) => value === null ? '—' : minutesText(value, lang);
  const overnight = day.punches.filter((punch) => punch.calendarDate !== date);
  return (
    <Card>
      <SectionTitle title={t('تقييم يوم العمل', 'Workday assessment')} action={<PolicyDayBadge day={day} />} />
      {day.reason && REASON[day.reason] && <p className="mb-3 text-[12px] leading-5 text-neutral-600">{pick(REASON[day.reason])}</p>}
      <dl className="grid grid-cols-2 gap-3">
        <Fact label={t('ساعات البصمة', 'Time between punches')} value={minutes(day.workedMinutes)} />
        <Fact label={t('المطلوب', 'Required')} value={minutes(day.requiredMinutes)} />
        {day.permissionMinutes ? <Fact label={t('إذن معتمد', 'Approved permission')} value={minutes(day.permissionMinutes)} /> : null}
        {day.lateMinutes ? <Fact label={t('التأخير', 'Lateness')} value={minutes(day.lateMinutes)} tone="warn" /> : null}
        {day.earlyMinutes ? <Fact label={t('الخروج المبكر', 'Early departure')} value={minutes(day.earlyMinutes)} tone="warn" /> : null}
        {day.shortMinutes ? <Fact label={t('النقص', 'Shortfall')} value={minutes(day.shortMinutes)} tone="warn" /> : null}
        {day.extraMinutes ? <Fact label={t('إضافي مسجّل', 'Recorded extra time')} value={minutes(day.extraMinutes)} /> : null}
        {day.deductionDays ? <Fact label={t('جزاء تأخير للمراجعة', 'Late deduction for review')} value={day.deductionDays === 0.25 ? t('ربع يوم', 'Quarter day') : t('نصف يوم', 'Half day')} tone="warn" /> : null}
      </dl>
      {overnight.length > 0 && <p className="mt-3 text-[12px] text-neutral-600">{t('بصمات بعد منتصف الليل محسوبة ضمن يوم العمل', 'Punches after midnight credited to this workday')} · {overnight.map((punch) => clockText(punch.at, lang)).join(t('، ', ', '))}</p>}
    </Card>
  );
}
