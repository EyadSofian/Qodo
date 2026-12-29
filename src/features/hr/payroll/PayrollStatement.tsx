import type { Row, Run } from "./payrollTypes";
import { payrollMoney, payrollMonth } from "./payrollPresentation";
export function PayrollStatement({
  row,
  run,
  lang,
}: {
  row: Row;
  run: Run;
  lang: "ar" | "en";
}) {
  const t = (ar: string, en: string) => (lang === "ar" ? ar : en);
  const n = (value: number, digits = 2) =>
    new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-GB", {
      maximumFractionDigits: digits,
    }).format(value);
  const cash = (value: number | null) => payrollMoney(value, lang);
  const divisor = run.range.divisor;
  const rate = row.baseSalary === null ? null : row.baseSalary / divisor;
  const hourRate = rate === null ? null : rate / 8;
  const adjustments = row.dayAdjustments ?? {};
  const absenceDates = row.attendance.days.filter(
    (d) => d.status === "absent" && !adjustments[d.date]?.waive,
  );
  const lateDates = row.attendance.days.filter((d) => d.status === "late");
  const known = rate !== null;
  const minutesFormula = (
    minutes: number,
    result: number | null,
    factor = 1,
  ) =>
    known
      ? `${n(row.baseSalary!)} ÷ ${n(divisor)} ÷ ${n(8)} × ${n(minutes / 60)} ${t("ساعة", "h")}${factor !== 1 ? ` × ${n(factor)}` : ""} = ${cash(result)}`
      : t("الأساسي غير محدد.", "Basic salary is missing.");
  const missingPunches = row.missingPunches ?? 0;
  const overtimeMinutes = row.overtimeMinutes ?? 0;
  const suggested = row.overtimeSuggestedMinutes ?? 0;
  const cycleShort = row.cycleShortMinutes ?? row.shortMinutes ?? 0;
  const cycleExtra = row.cycleExtraMinutes ?? 0;
  const restDays = row.restWorkDays ?? 0;
  const restSuggested = row.restWorkSuggestedDays ?? 0;
  const balance = t(
    `نقص ${n(cycleShort)} دقيقة وزيادة ${n(cycleExtra)} دقيقة في الدورة. `,
    `${n(cycleShort)} minutes short and ${n(cycleExtra)} extra over the cycle. `,
  );
  const cap = row.overtimeCap ?? 1000;
  const formula = (days: number, result: number | null) =>
    known
      ? `${n(row.baseSalary!)} ÷ ${n(divisor)} × ${n(days)} = ${cash(result)}`
      : t(
          "الأساسي غير محدد؛ الحساب يحتاج مراجعة.",
          "Basic salary is missing; review required.",
        );
  const items: Array<{
    label: string;
    value: number | null;
    formula: string;
    sign: string;
    ltr?: boolean;
    always?: boolean;
  }> = [
    {
      ltr: true,
      always: true,
      label: t("استحقاق الأساسي", "Basic entitlement"),
      value: row.amounts.gross,
      formula: formula(row.payableDays, row.amounts.gross),
      sign: "+",
    },
    {
      ltr: true,
      always: true,
      label: t("خصم الغياب", "Absence deduction"),
      value: row.amounts.absence,
      formula: formula(row.absenceDays, row.amounts.absence),
      sign: "−",
    },
    {
      ltr: true,
      always: true,
      label: t("خصم التأخير", "Lateness deduction"),
      value: row.amounts.lateness,
      formula: formula(row.latePenaltyDays, row.amounts.lateness),
      sign: "−",
    },
    {
      label: t("خصم نسيان البصمة", "Forgotten punch deduction"),
      value: row.amounts.missingPunch ?? 0,
      formula:
        missingPunches === 0
          ? t("لا توجد بصمة ناقصة.", "No forgotten punch.")
          : t(
              `نسيان البصمة ${n(missingPunches)} ${missingPunches === 1 ? "مرة" : "مرات"}؛ الأولى سماح والباقي نص يوم لكل مرة = ${n(row.missingPunchDays ?? 0)} يوم. `,
              `${n(missingPunches)} forgotten punches; the first is free, each other is half a day = ${n(row.missingPunchDays ?? 0)} days. `,
            ) + (known ? formula(row.missingPunchDays ?? 0, row.amounts.missingPunch ?? 0) : ""),
      sign: "−",
    },
    {
      label: t("خصم عدم اكتمال الساعات", "Short hours deduction"),
      value: row.amounts.shortHours ?? 0,
      formula:
        (row.shortMinutes ?? 0) === 0
          ? t("الساعات مكتملة.", "Hours complete.")
          : `${cycleExtra > 0 ? balance : ""}${t(`الصافي ${n(row.shortMinutes ?? 0)} دقيقة ناقصة: `, `Balance ${n(row.shortMinutes ?? 0)} minutes short: `)}${minutesFormula(row.shortMinutes ?? 0, row.amounts.shortHours ?? 0)}`,
      sign: "−",
    },
    {
      always: suggested > 0,
      label: t("الإضافي", "Overtime"),
      value: row.amounts.overtime ?? 0,
      formula: row.overtimeApproved
        ? `${minutesFormula(overtimeMinutes, row.amounts.overtime ?? 0, 1.5)}${row.amounts.overtimeCapped ? t(` — الحد الأقصى ${n(cap)} ج.م`, ` — capped at ${n(cap)} EGP`) : ""}`
        : suggested > 0
          ? row.overtimeApproved === false
            ? t(
                `مقترح ${n(suggested / 60)} ساعة — مرفوض.`,
                `${n(suggested / 60)} h suggested — rejected.`,
              )
            : t(
                `مقترح ${n(suggested / 60)} ساعة — بانتظار موافقة HR، ولا يدخل الصافي قبلها.`,
                `${n(suggested / 60)} h suggested — waiting for HR approval; not in the net until approved.`,
              )
          : t("لا يوجد إضافي.", "No overtime."),
      sign: "+",
    },
    {
      always: restSuggested > 0,
      label: t("شغل أيام الراحة", "Work on rest days"),
      value: row.amounts.restWork ?? 0,
      formula: row.overtimeApproved
        ? `${formula(restDays, row.amounts.restWork ?? 0)}${(row.restDaysWorked ?? 0) > restSuggested ? t(` — اشتغل ${n(row.restDaysWorked ?? 0)} أيام والمقترح بحد أقصى ${n(restSuggested)}`, ` — worked ${n(row.restDaysWorked ?? 0)}; at most ${n(restSuggested)} suggested`) : ""}`
        : row.overtimeApproved === false
          ? t(`${n(restSuggested)} يوم — مرفوض.`, `${n(restSuggested)} days — rejected.`)
          : t(
              `${n(restSuggested)} يوم بقيمة اليوم العادي — بانتظار موافقة HR، ولا يدخل الصافي قبلها.`,
              `${n(restSuggested)} days at the daily rate — waiting for HR approval; not in the net until approved.`,
            ),
      sign: "+",
    },
    {
      label: t("التأمين الطبي", "Medical insurance"),
      value: row.amounts.medical ?? 0,
      formula:
        (row.medicalInsurance ?? 0) > 0
          ? t("حسب إعدادات الموظف.", "From the employee's settings.")
          : t("غير مشترك.", "Not enrolled."),
      sign: "−",
    },
    {
      label: t("التأمين الاجتماعي", "Social insurance"),
      value: row.amounts.social ?? 0,
      formula:
        (row.socialInsurance ?? 0) > 0
          ? t("حسب إعدادات الموظف.", "From the employee's settings.")
          : t("غير مشترك.", "Not enrolled."),
      sign: "−",
    },
    {
      label: t("الزيادات المسجلة", "Recorded additions"),
      value: row.amounts.addition,
      formula:
        row.amounts.addition === 0
          ? t("لا توجد زيادة مسجلة.", "No addition recorded.")
          : t(
              "تسوية يدوية موثقة بسبب المراجعة أدناه.",
              "Manual adjustment documented in the review note below.",
            ),
      sign: "+",
    },
    {
      label: t("الخصم الإداري", "Administrative deduction"),
      value: row.amounts.administrative,
      formula:
        row.amounts.administrative === 0
          ? t(
              "لا يوجد خصم إداري مسجل.",
              "No administrative deduction recorded.",
            )
          : t(
              "خصم يدوي موثق بسبب المراجعة أدناه.",
              "Manual deduction documented in the review note below.",
            ),
      sign: "−",
    },
    {
      label: t("السلف", "Advances"),
      value: row.amounts.advance ?? 0,
      formula: t("سلفة مسجلة على الشهر.", "Advance recorded for this month."),
      sign: "−",
    },
  ];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-ink-muted">
            {payrollMonth(run.period, lang)} · #{row.employeeCode} ·{" "}
            {row.department}
          </p>
          <h3 className="mt-1 text-xl font-bold text-ink">{row.name}</h3>
        </div>
        <span
          className={
            "rounded-full px-3 py-1 text-xs font-semibold " +
            (row.excluded
              ? "bg-neutral-100 text-neutral-600"
              : run.status === "approved"
                ? "bg-success-50 text-success-700"
                : "bg-warning-50 text-warning-800")
          }
        >
          {row.excluded
            ? t("مستبعد من الكشف", "Excluded")
            : run.status === "approved"
              ? t("كشف معتمد", "Approved statement")
              : t("حساب مبدئي للمراجعة", "Provisional calculation")}
        </span>
      </div>
      <div className="rounded-2xl bg-[#00168F] p-5 text-white">
        <p className="text-sm text-white/80">
          {t("صافي المستحق لهذا الشهر", "Net entitlement this month")}
        </p>
        <p className="my-2 text-3xl font-bold tabular-nums">
          {row.excluded ? "—" : cash(row.amounts.net)}
        </p>
        <p className="text-xs leading-6 text-white/80">
          {row.excluded
            ? t(
                "هذا الموظف خارج إجمالي المسير، وفق سبب الاستبعاد المسجل.",
                "Excluded from payroll totals according to the recorded reason.",
              )
            : t(
                "المبلغ محسوب من الكشف؛ لا يوجد تسجيل صرف فعلي لهذا الراتب.",
                "Calculated entitlement. No actual payment is recorded for this salary.",
              )}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          [t("الأساسي الشهري", "Monthly base"), cash(row.baseSalary)],
          [
            t("قيمة اليوم", "Daily rate"),
            known ? `${n(rate!, 4)} ${t("ج.م", "EGP")}` : "—",
          ],
          [
            t("قيمة الساعة", "Hourly rate"),
            hourRate !== null ? `${n(hourRate, 4)} ${t("ج.م", "EGP")}` : "—",
          ],
          [
            t("أيام الاستحقاق", "Payable days"),
            `${n(row.payableDays)} / ${n(divisor)}`,
          ],
          [
            t("فترة الحضور", "Attendance period"),
            `${run.range.from} → ${run.range.to}`,
          ],
        ].map(([label, value]) => (
          <div
            key={label}
            className="rounded-xl border border-surface-line p-3"
          >
            <dt className="text-xs text-ink-muted">{label}</dt>
            <dd className="mt-1 font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {!row.excluded && (
        <>
          <section>
            <h4 className="mb-2 font-bold text-ink">
              {t("إزاي اتحسب الراتب؟", "How was this amount calculated?")}
            </h4>
            <div className="divide-y divide-surface-line rounded-xl border border-surface-line">
              {items.filter((item) => item.always || item.value !== 0).map((item) => (
                <div
                  key={item.label}
                  className="flex flex-wrap items-start justify-between gap-3 p-3"
                >
                  <div>
                    <p className="font-semibold">{item.label}</p>
                    <p
                      className="mt-1 text-xs leading-6 text-ink-muted"
                      dir={known && item.ltr ? "ltr" : undefined}
                    >
                      {item.formula}
                    </p>
                  </div>
                  <b
                    className={
                      "shrink-0 tabular-nums " +
                      (item.sign === "−" && Number(item.value) > 0
                        ? "text-danger-700"
                        : "text-ink")
                    }
                  >
                    <span dir="ltr">{item.sign}</span> {cash(item.value)}
                  </b>
                </div>
              ))}
              <div className="bg-neutral-50 p-4">
                <p className="text-xs text-ink-muted">
                  {t(
                    "الاستحقاق + الإضافي وأيام الراحة + الزيادات − الغياب − التأخير − البصمة − نقص الساعات − التأمينات − الخصم الإداري والسلف",
                    "Entitlement + overtime and rest days + additions − absence − lateness − punches − short hours − insurance − administrative and advances",
                  )}
                </p>
                <p dir="ltr" className="mt-2 text-sm font-bold tabular-nums">
                  {cash(row.amounts.gross)} +{" "}
                  {cash((row.amounts.overtime ?? 0) + (row.amounts.restWork ?? 0))} +{" "}
                  {cash(row.amounts.addition)} − {cash(row.amounts.absence)} −{" "}
                  {cash(row.amounts.lateness)} −{" "}
                  {cash(row.amounts.missingPunch ?? 0)} −{" "}
                  {cash(row.amounts.shortHours ?? 0)} −{" "}
                  {cash((row.amounts.medical ?? 0) + (row.amounts.social ?? 0))}{" "}
                  − {cash(row.amounts.administrative + (row.amounts.advance ?? 0))} ={" "}
                  {cash(row.amounts.net)}
                </p>
              </div>
            </div>
            <p className="mt-2 text-xs text-ink-muted">
              {t(
                "كل بند نقدي يُقرّب لأقرب قرش بعد حسابه.",
                "Each monetary line is rounded to the nearest piastre after calculation.",
              )}
            </p>
          </section>
          <section className="space-y-2">
            <h4 className="font-bold text-ink">
              {t(
                "الغياب الذي ظهر في سجل الحضور",
                "Absence dates in the attendance record",
              )}
            </h4>
            <p className="text-sm text-ink-muted">
              {t(
                `المطبق في الحساب: ${n(row.absenceDays)} يوم. تواريخ السجل: ${n(absenceDates.length)}.`,
                `Applied in calculation: ${n(row.absenceDays)} days. Recorded dates: ${n(absenceDates.length)}.`,
              )}
            </p>
            {absenceDates.length ? (
              <div className="flex flex-wrap gap-2">
                {absenceDates.map((d) => (
                  <span
                    key={d.date}
                    className="rounded-lg bg-danger-50 px-3 py-2 text-xs font-semibold text-danger-800"
                  >
                    {d.date}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-ink-muted">
                {t(
                  "لا توجد تواريخ غياب مصنفة في البيانات المحفوظة؛ راجع تنبيهات اكتمال البيانات.",
                  "No classified absence dates in the saved data; check data-completeness warnings.",
                )}
              </p>
            )}
          </section>
          <section className="space-y-2">
            <h4 className="font-bold text-ink">
              {t("تفاصيل التأخير", "Lateness details")}
            </h4>
            <p className="text-sm text-ink-muted">
              {t(
                `جزاء التأخير المطبق: ${n(row.latePenaltyDays)} يوم.`,
                `Applied late penalty: ${n(row.latePenaltyDays)} days.`,
              )}
            </p>
            {lateDates.length ? (
              <div className="overflow-x-auto rounded-xl border border-surface-line">
                <table className="w-full text-start text-sm">
                  <thead className="bg-neutral-50">
                    <tr>
                      {[
                        t("التاريخ", "Date"),
                        t("الدخول", "Clock-in"),
                        t("دقائق التأخير", "Late minutes"),
                        t("جزاء السجل بالأيام", "Recorded penalty days"),
                      ].map((h) => (
                        <th key={h} className="p-3 text-start">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {lateDates.map((d) => (
                      <tr key={d.date} className="border-t border-surface-line">
                        <td className="p-3">{d.date}</td>
                        <td className="p-3">{d.first ?? "—"}</td>
                        <td className="p-3">
                          {d.lateMinutes === null ? "—" : n(d.lateMinutes)}
                        </td>
                        <td className="p-3">
                          {d.deductionDays === null ? "—" : n(d.deductionDays)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-ink-muted">
                {t(
                  "لا توجد أيام مصنفة تأخيرًا في البيانات المحفوظة.",
                  "No classified late days in the saved data.",
                )}
              </p>
            )}
            <p className="text-xs leading-6 text-ink-muted">
              {t(
                "سماح ١٥ دقيقة. من ١٦ إلى ٣٠ دقيقة: ربع يوم. من ٣١ دقيقة: نصف يوم. السجل دليل للمراجعة؛ أي تعديل يدوي على الأيام يظهر في الحساب أعلاه وسببه أدناه.",
                "15-minute grace. 16–30 minutes: quarter day. 31+ minutes: half day. Manual day adjustments are reflected in the calculation above and explained below.",
              )}
            </p>
          </section>
        </>
      )}
      {row.reason && (
        <div className="rounded-xl border border-surface-line bg-neutral-50 p-4">
          <h4 className="mb-1 text-sm font-bold">
            {row.excluded
              ? t("سبب الاستبعاد", "Exclusion reason")
              : t("ملاحظة المراجعة أو التسوية", "Review or adjustment note")}
          </h4>
          <p className="whitespace-pre-wrap text-sm leading-7">{row.reason}</p>
        </div>
      )}
    </div>
  );
}
