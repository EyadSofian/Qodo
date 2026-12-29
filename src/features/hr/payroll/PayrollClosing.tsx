import { Modal } from "../../../components/ui";
import { useState, useEffect } from "react";
import { api, errorMessage } from "../../../lib/api";
import { useHRText } from "../format";
import { useHRQuery } from "../api";
import { Card, SectionTitle } from "../ui/primitives";
import type { EmployeePayrollSettings, Run, Row } from "./payrollTypes";
import { PayrollStatement } from "./PayrollStatement";
import { payrollMoney, payrollMonth } from "./payrollPresentation";
import {
  payrollCycle,
  PAYROLL_POLICY_VERSION,
} from "@shared/payrollClosing";
import { DayTable, OvertimeDecision, PayrollDefaultsForm } from "./PayrollAdjustments";

/** The last cycle that has ended: this month's from the 20th, else last month's. */
function lastClosedPeriod(now = new Date()) {
  const cairo = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(now);
  if (Number(cairo.slice(8, 10)) >= 20) return cairo.slice(0, 7);
  return new Date(Date.UTC(Number(cairo.slice(0, 4)), Number(cairo.slice(5, 7)) - 2, 1))
    .toISOString()
    .slice(0, 7);
}
const deductions = (a: Run["totals"]) =>
  (a.absence ?? 0) +
  (a.lateness ?? 0) +
  (a.missingPunch ?? 0) +
  (a.shortHours ?? 0) +
  a.administrative +
  (a.advance ?? 0);
const extras = (a: Run["totals"]) =>
  (a.overtime ?? 0) + (a.restWork ?? 0) + a.addition;

const labels: Record<string, string> = {
  unpaid_leave_review: "إجازة بدون راتب تحتاج تسوية",
  attendance_missing: "سجل الحضور غير موجود",
  attendance_incomplete: "أيام أو تغطية ناقصة",
  leave_unavailable: "تعذر مطابقة الإجازات",
  pending_leave: "طلب إجازة معلق",
  attendance_review: "حضور يحتاج مراجعة",
  employment_proration: "تعيين أو مغادرة داخل الدورة",
  employment_status: "الحالة الوظيفية تحتاج مراجعة",
  salary_missing: "الأساسي غير متاح",
  attendance_unavailable: "تعذر جلب الحضور",
  salary_missing_review: "راجع الراتب",
  not_reviewed: "لم تتم المراجعة",
  review_reason: "سبب المراجعة مطلوب",
  exclusion_reason: "سبب الاستبعاد مطلوب",
  negative_net: "الصافي سالب",
  days_exceed_payable: "أيام الخصم تتجاوز الاستحقاق",
  invalid_numbers: "قيم غير صحيحة",
};
const englishLabels: Record<string, string> = {
  attendance_missing: "No attendance record",
  attendance_incomplete: "Incomplete attendance coverage",
  leave_unavailable: "Leave data unavailable",
  pending_leave: "Pending leave request",
  attendance_review: "Attendance needs review",
  employment_proration: "Employment dates need proration",
  employment_status: "Employment status needs review",
  salary_missing: "Basic salary missing",
  attendance_unavailable: "Attendance unavailable",
  not_reviewed: "Not reviewed",
  review_reason: "Review reason required",
  exclusion_reason: "Exclusion reason required",
  negative_net: "Negative net amount",
  days_exceed_payable: "Deductions exceed payable days",
  invalid_numbers: "Invalid values",
  unpaid_leave_review: "Unpaid leave needs review",
};
const attendanceLabels: Record<string, string> = {
  compliant: "منتظم",
  late: "تأخير",
  absent: "غياب",
  leave: "إجازة معتمدة",
  off: "راحة أسبوعية",
  remote: "عمل من المنزل",
  early: "انصراف مبكر",
  short_hours: "ساعات ناقصة",
  missing_punch: "بصمة ناقصة",
  rest_day_work: "شغل في يوم راحة",
  review: "يحتاج مراجعة",
  pending: "بيانات غير مكتملة",
  out_of_scope: "خارج الفترة",
  shift_required: "الوردية غير محددة",
  rest_days_required: "الراحة الأسبوعية غير محددة",
  department_plan_conflict: "تعارض خطة القسم مع القطاع",
  unknown_department: "خطة القسم غير محددة",
  time_off_unavailable: "الإجازات غير متاحة",
  unsynced: "بيانات غير متزامنة",
  employment_dates: "تواريخ الخدمة تحتاج مراجعة",
  manual_exception: "استثناء يدوي",
  partial_leave: "إجازة جزئية",
  partial_leave_no_punch: "إجازة جزئية بدون بصمة",
  punch_correction: "تصحيح بصمة",
  permission_duration: "مدة الإذن تحتاج مراجعة",
  permission_units: "وحدة الإذن تحتاج مراجعة",
  permission_limit: "تجاوز حد الأذونات",
  detected_holiday: "عطلة مكتشفة تحتاج تأكيد",
  day_open: "يوم لم ينته",
  before_hire: "قبل التعيين",
  departed: "بعد المغادرة",
  exempt: "معفى",
  weekly_rest: "راحة أسبوعية",
  approved_remote: "عمل عن بعد معتمد",
  annual: "سنوية",
  sick: "مرضية",
  holiday: "رسمية",
};
const friendly: Record<string, string> = {
  payroll_closing_exists: "يوجد كشف لهذا الشهر بالفعل.",
  payroll_review_required: "راجع كل الصفوف والملاحظات قبل الاعتماد.",
  payroll_closing_conflict: "الكشف اتغير؛ افتحه من جديد قبل الحفظ.",
  payroll_reason_required: "اكتب سبب التعديل.",
  payroll_value_invalid: "راجع القيم المدخلة.",
  payroll_period_open: "دورة الحضور لم تنته بعد.",
  payroll_refresh_has_reviews:
    "توجد مراجعات محفوظة؛ لا يمكن استبدالها بإعادة السحب.",
  payroll_source_changed: "ملف الرواتب اتغير؛ حدّث الصفحة وراجع المصدر الجديد.",
  payroll_source_missing: "ارفع بيانات الرواتب أولًا.",
  payroll_confirmation_required: "أكد مصدر الأساسي ولائحة الحضور.",
  payroll_punch_invalid: "اكتب وقت دخول وخروج صحيح (الخروج بعد الدخول).",
  payroll_day_not_editable: "اليوم ده إجازة أو خارج فترة الخدمة؛ استخدم إلغاء الخصم أو مراجعة الصف.",
};
export function PayrollClosing({
  canManage,
  sourceName,
  sourceStamp,
}: {
  canManage: boolean;
  sourceName?: string;
  sourceStamp?: string;
}) {
  const { t, lang } = useHRText();
  const label = (key: string) =>
    lang === "ar" ? (labels[key] ?? key) : (englishLabels[key] ?? key);
  const {
    data,
    reload,
    error: listError,
    loading: listLoading,
  } = useHRQuery<{ runs: Run[] }>("/hr/payroll/closings");
  const [period, setPeriod] = useState(lastClosedPeriod),
    [confirmed, setConfirmed] = useState(false),
    [run, setRun] = useState<Run | null>(null),
    [edit, setEdit] = useState<Row | null>(null),
    [q, setQ] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [approving, setApproving] = useState(false);
  useEffect(() => {
    setConfirmed(false);
  }, [sourceName, sourceStamp]);
  const call = async (action: () => Promise<Run>, keepOpen?: string) => {
    setBusy(true);
    setError("");
    try {
      const next = await action();
      setRun(next);
      setEdit(
        keepOpen
          ? (next.rows.find((r) => r.employeeCode === keepOpen) ?? null)
          : null,
      );
      setApproving(false);
      await reload();
    } catch (e) {
      const code = (e as { code?: string }).code;
      setError((code && friendly[code]) || errorMessage(e, lang));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (run || !data?.runs.length) return;
    let active = true;
    setBusy(true);
    api
      .get<Run>("/hr/payroll/closings/" + encodeURIComponent(data.runs[0].id))
      .then((next) => {
        if (active) {
          setRun(next);
          setPeriod(next.period);
        }
      })
      .catch((e) => {
        if (active) setError(errorMessage(e, lang));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [data, lang]);
  // The tick in the table is the person's own setting, so it stays for the
  // coming months; the server carries it into this draft.
  const setMedical = (row: Row, enabled: boolean) =>
    call(async () => {
      const path = "/hr/payroll/settings/employees/" + encodeURIComponent(row.employeeCode);
      const current = await api.get<EmployeePayrollSettings>(path);
      const saved = await api.put<EmployeePayrollSettings>(path, {
        revision: current.revision,
        medical: { ...(current.stored.medical ?? {}), enabled },
      });
      const failed = saved.drafts?.find((d) => d.id === run!.id && !d.updated);
      if (failed) throw Object.assign(new Error(failed.error), { code: failed.error });
      return api.get<Run>("/hr/payroll/closings/" + encodeURIComponent(run!.id));
    });
  const cycle = /^\d{4}-(0[1-9]|1[0-2])$/.test(period)
    ? payrollCycle(period)
    : null;
  const download = () => {
    if (!run) return;
    const cell = (v: unknown) =>
      '"' +
      String(v ?? "")
        .replace(/^[=+@-]/, "'$&")
        .replaceAll('"', '""') +
      '"';
    const headers = [
      "الكود",
      "الموظف",
      "القسم",
      "الأساسي",
      "أيام الاستحقاق",
      "أيام الغياب",
      "جزاء التأخير بالأيام",
      "مرات نسيان البصمة",
      "أيام خصم البصمة",
      "دقائق نقص الساعات",
      "الإضافي المقترح بالدقائق",
      "الإضافي المعتمد بالدقائق",
      "خصم الغياب",
      "خصم التأخير",
      "خصم البصمة",
      "خصم نقص الساعات",
      "قيمة الإضافي",
      "أيام راحة معتمدة",
      "قيمة أيام الراحة",
      "التأمين الطبي",
      "التأمين الاجتماعي",
      "زيادة",
      "خصم إداري",
      "سلف",
      "الصافي",
      "مستبعد",
      "سبب المراجعة",
      "ملاحظات",
    ];
    const lines = run.rows.map((r) => [
      r.employeeCode,
      r.name,
      r.department,
      r.baseSalary,
      r.payableDays,
      r.absenceDays,
      r.latePenaltyDays,
      r.missingPunches ?? 0,
      r.missingPunchDays ?? 0,
      r.shortMinutes ?? 0,
      r.overtimeSuggestedMinutes ?? 0,
      r.overtimeApproved ? (r.overtimeMinutes ?? 0) : 0,
      r.amounts.absence,
      r.amounts.lateness,
      r.amounts.missingPunch ?? 0,
      r.amounts.shortHours ?? 0,
      r.amounts.overtime ?? 0,
      r.overtimeApproved ? (r.restWorkDays ?? 0) : 0,
      r.amounts.restWork ?? 0,
      r.amounts.medical ?? 0,
      r.amounts.social ?? 0,
      r.addition,
      r.administrativeDeduction,
      r.advance ?? 0,
      r.excluded ? "" : r.amounts.net,
      r.excluded ? "نعم" : "لا",
      r.reason,
      r.issues.map((i) => label(i)).join(" - "),
    ]);
    const blob = new Blob(
      [
        "\uFEFF" +
          [headers, ...lines].map((r) => r.map(cell).join(",")).join("\r\n"),
      ],
      { type: "text/csv;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `payroll-${run.period}-${run.status}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Card>
      <SectionTitle
        title={t("كشوف الرواتب حسب الشهر", "Monthly payroll statements")}
        hint={t(
          "اختار الشهر، ثم اضغط على اسم الموظف لمعرفة تفاصيل مستحقاته.",
          "Choose a month, then select an employee to see their calculation.",
        )}
      />
      <div
        className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
        aria-label={t("شهور الرواتب", "Payroll months")}
      >
        {data?.runs.map((r) => (
          <button
            key={r.id}
            type="button"
            aria-pressed={run?.id === r.id}
            disabled={busy}
            onClick={() => {
              setPeriod(r.period);
              setConfirmed(false);
              setQ("");
              void call(() =>
                api.get<Run>(
                  "/hr/payroll/closings/" + encodeURIComponent(r.id),
                ),
              );
            }}
            className={
              "rounded-2xl border p-4 text-start transition-colors " +
              (run?.id === r.id
                ? "border-[#00168F] bg-info-50 ring-1 ring-[#00168F]"
                : "border-surface-line hover:bg-neutral-50")
            }
          >
            <span className="flex items-center justify-between gap-2">
              <b className="text-lg text-ink">
                {payrollMonth(r.period, lang)}
              </b>
              <span
                className={
                  "rounded-full px-2 py-1 text-xs " +
                  (r.status === "approved"
                    ? "bg-success-50 text-success-800"
                    : "bg-warning-50 text-warning-800")
                }
              >
                {r.status === "approved"
                  ? t("معتمد", "Approved")
                  : t("قيد المراجعة", "In review")}
              </span>
            </span>
            <span className="mt-3 block text-xs text-ink-muted">
              {r.status === "approved"
                ? t("صافي المستحق المعتمد", "Approved net entitlement")
                : t("صافي المستحق المبدئي", "Provisional net entitlement")}
            </span>
            <strong className="mt-1 block text-xl tabular-nums text-ink">
              {payrollMoney(r.totals.net, lang)}
            </strong>
            <span className="mt-2 block text-xs text-ink-muted">
              {r.employees} {t("موظف", "employees")} · {r.range.from} →{" "}
              {r.range.to}
            </span>
          </button>
        ))}
      </div>
      {listLoading && !data && (
        <p role="status" className="mb-4 text-sm text-ink-muted">
          {t("جاري تحميل كشوف الشهور…", "Loading monthly statements…")}
        </p>
      )}
      {Boolean(listError) && (
        <div
          role="alert"
          className="mb-4 rounded-xl bg-danger-50 p-3 text-sm text-danger-800"
        >
          {t("تعذر تحميل كشوف الشهور.", "Could not load monthly statements.")}{" "}
          <button className="underline" onClick={() => void reload()}>
            {t("إعادة المحاولة", "Retry")}
          </button>
        </div>
      )}
      {data?.runs.length === 0 && !busy && (
        <p className="mb-4 text-sm text-ink-muted">
          {t(
            "لا توجد كشوف شهرية محفوظة بعد. ابدأ شهرًا جديدًا من الإعدادات أدناه.",
            "No saved monthly statements yet. Start a new month below.",
          )}
        </p>
      )}
      {canManage && (
        <details className="mb-5 rounded-xl border border-surface-line p-4">
          <summary className="cursor-pointer text-sm font-semibold text-ink">
            {t(
              "بدء شهر جديد أو إعداد إعادة السحب",
              "Start a new month or configure refresh",
            )}
          </summary>
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <label>
                {t("شهر الراتب", "Payroll month")}{" "}
                <input
                  aria-label={t("شهر التقفيل", "Closing month")}
                  className="field w-auto"
                  type="month"
                  value={period}
                  onInput={(e) => {
                    setPeriod(e.currentTarget.value);
                    setConfirmed(false);
                  }}
                  onChange={(e) => {
                    setPeriod(e.target.value);
                    setConfirmed(false);
                  }}
                />
              </label>
              <span className="text-sm">
                {cycle?.from} → {cycle?.to}
              </span>
              <button
                className="btn-primary"
                disabled={busy || !confirmed || !cycle}
                onClick={() =>
                  void call(() =>
                    api.post<Run>("/hr/payroll/closings", {
                      period,
                      sourceConfirmed: true,
                      policyConfirmed: true,
                      sourceFileName: sourceName,
                      sourceImportedAt: sourceStamp,
                    }),
                  )
                }
              >
                {busy
                  ? t("جاري التحميل…", "Loading…")
                  : t("إنشاء مسودة التقفيل", "Create closing draft")}
              </button>
            </div>
            <p className="text-xs leading-6 text-ink-muted">
              {t(
                "دورة ٢٠–١٩ على أساس ٣٠ يومًا، والساعة = الأساسي ÷ ٣٠ ÷ ٨. التأخير: سماح ١٥ دقيقة؛ ١٦–٣٠ ربع يوم، ٣١+ نصف يوم. نسيان البصمة: الأولى سماح وبعدها نص يوم لكل مرة. الزيادة في الساعات بتغطي النقص على مستوى الدورة، والباقي بس هو اللي يتخصم بالدقيقة. الإضافي للمستحقين بساعة ونص وبحد أقصى، ويوم الراحة اللي اتشغل بقيمة يوم عادي (بحد أقصى ٤)، والاتنين بعد الموافقة. اللي اتعين أو ساب الشغل جوه الدورة بيتحسب بأيامه ومن غير خصم بصمة أو ساعات.",
                "20–19 cycle, 30-day basis; an hour is base ÷ 30 ÷ 8. Lateness: 15-minute grace; 16–30 quarter day, 31+ half day. Forgotten punch: first free, then half a day each. Extra time settles missing time over the cycle; only the balance is deducted, by the minute. Overtime at 1.5× (entitled people, capped) and worked rest days at the daily rate (up to 4) need approval. Starters and leavers are paid their days, with no punch or hours deductions.",
              )}
            </p>
            <PayrollDefaultsForm lang={lang} />
            <label className="flex gap-2 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {t(
                `أؤكد أن الأساسي من «${sourceName ?? "ملف الرواتب الحالي"}» صالح للشهر المختار، وأن دورة الحضور ولائحة الخصم معتمدتان لهذه المسودة.`,
                "Confirm the current salary source and attendance policy apply to this month.",
              )}
            </label>
          </div>
        </details>
      )}
      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-danger-50 p-3 text-danger-700">
          {error}
        </p>
      )}
      {run && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-bold">
              {payrollMonth(run.period, lang)} ·{" "}
              {run.status === "approved"
                ? t("معتمد ومقفل", "Approved and locked")
                : t("مسودة للمراجعة", "Draft for review")}
            </h3>
            <div className="flex gap-2">
              {canManage && run.status === "draft" && (
                  <button
                    className="btn-ghost btn-sm"
                    disabled={busy || !confirmed || period !== run.period}
                    onClick={() =>
                      void call(() =>
                        api.post<Run>("/hr/payroll/closings", {
                          period: run.period,
                          sourceConfirmed: true,
                          policyConfirmed: true,
                          sourceFileName: sourceName,
                          sourceImportedAt: sourceStamp,
                          refresh: true,
                          revision: run.revision,
                        }),
                      )
                    }
                  >
                    {t("إعادة سحب البيانات", "Refresh draft data")}
                  </button>
              )}
              <button className="btn-ghost btn-sm" onClick={download}>
                {t("تصدير CSV", "Export CSV")}
              </button>
              {canManage && run.status === "draft" && (
                <button
                  className="btn-primary btn-sm"
                  disabled={busy || run.unresolved > 0 || run.employees === 0}
                  onClick={() => setApproving(true)}
                >
                  {t("اعتماد وإقفال", "Approve and close")}
                </button>
              )}
            </div>
          </div>
          {run.status === "draft" &&
            run.policyVersion !== PAYROLL_POLICY_VERSION && (
              <div
                role="status"
                className="rounded-xl border border-warning-300 bg-warning-50 p-3 text-sm leading-7 text-warning-900"
              >
                {t(
                  "الكشف ده اتحسب بقواعد قديمة. علّم تأكيد المصدر في «بدء شهر جديد» واضغط «إعادة سحب البيانات» — تعديلاتك ومراجعاتك بتفضل زي ما هي.",
                  "This draft was calculated with the old rules. Confirm the source under “Start a new month”, then press “Refresh draft data” — your edits and reviews are kept.",
                )}
              </div>
            )}
          {run.status === "draft" && run.automatic && (
            <div role="status" className="rounded-xl border border-info-200 bg-info-50 p-3 text-sm leading-7 text-ink">
              {t(
                "الكشف ده اتحسب تلقائيًا بعد نهاية الدورة. راجع كل موظف، ولو فيه ملف مرتبات أحدث ارفعه واضغط «إعادة سحب البيانات».",
                "This draft was calculated automatically when the cycle ended. Review each person; if there is a newer salary file, upload it and press “Refresh draft data”.",
              )}
            </div>
          )}
          <p className="text-xs text-ink-muted">
            {t("المصدر المحفوظ", "Saved source")}: {run.source.fileName} ·{" "}
            {run.range.from} → {run.range.to} · EGP
          </p>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              [
                t("استحقاق الأساسي", "Basic entitlement"),
                payrollMoney(run.totals.gross, lang),
              ],
              [
                t("الإضافي والزيادات", "Overtime & additions"),
                payrollMoney(extras(run.totals), lang),
              ],
              [
                t("الخصومات", "Deductions"),
                payrollMoney(deductions(run.totals), lang),
              ],
              [
                t("التأمينات", "Insurance"),
                payrollMoney(
                  (run.totals.medical ?? 0) + (run.totals.social ?? 0),
                  lang,
                ),
              ],
              [
                run.status === "draft"
                  ? t("صافي المستحق المبدئي", "Provisional net entitlement")
                  : t("صافي المستحق المعتمد", "Approved net entitlement"),
                payrollMoney(run.totals.net, lang),
              ],
            ].map(([name, value], i) => (
              <div
                key={name}
                className={
                  "rounded-xl p-4 " +
                  (i === 4
                    ? "col-span-2 bg-[#00168F] text-white md:col-span-1"
                    : "bg-neutral-50 text-ink")
                }
              >
                <span
                  className={
                    "block text-xs " +
                    (i === 4 ? "text-white/80" : "text-ink-muted")
                  }
                >
                  {name}
                </span>
                <strong className="mt-2 block text-xl tabular-nums">
                  {value}
                </strong>
              </div>
            ))}
          </div>
          <p className="text-sm text-ink-muted">
            {run.employees} {t("موظفًا داخل المسير", "included employees")} ·{" "}
            {run.excluded} {t("مستبعدين", "excluded")} · {run.unresolved}{" "}
            {t("صفوف تحتاج مراجعة", "rows to review")}
            {run.overtimePending ? (
              <>
                {" · "}
                <b className="text-warning-800">
                  {run.overtimePending}{" "}
                  {t("إضافي مقترح بانتظار الموافقة", "overtime awaiting approval")}
                </b>
              </>
            ) : null}
          </p>
          {approving && (
            <div className="space-y-2 rounded-xl border border-warning-300 bg-warning-50 p-4">
              <p>
                {t(
                  "تأكيد اعتماد نسخة الحساب الحالية وقفل تعديلها. هذا اعتماد كشف فقط، ولا ينفذ صرفًا بنكيًا.",
                  "Confirm locking this payroll statement. This does not execute a bank payment.",
                )}
              </p>
              <button
                className="btn-primary btn-sm"
                disabled={busy}
                onClick={() =>
                  void call(() =>
                    api.post<Run>(
                      "/hr/payroll/closings/" +
                        encodeURIComponent(run.id) +
                        "/approve",
                      { revision: run.revision },
                    ),
                  )
                }
              >
                {t("تأكيد الإقفال", "Confirm closing")}
              </button>
              <button
                className="btn-ghost btn-sm"
                onClick={() => setApproving(false)}
              >
                {t("إلغاء", "Cancel")}
              </button>
            </div>
          )}
          <input
            className="field"
            aria-label={t(
              "بحث بكود الموظف أو اسمه",
              "Search employee code or name",
            )}
            placeholder={t(
              "بحث بكود الموظف أو اسمه",
              "Search employee code or name",
            )}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] text-sm">
              <caption className="sr-only">
                {t("كشف رواتب", "Payroll statement")}{" "}
                {payrollMonth(run.period, lang)}
              </caption>
              <thead className="bg-neutral-50">
                <tr>
                  {[
                    t("الموظف", "Employee"),
                    t("استحقاق الأساسي", "Basic entitlement"),
                    t("الإضافي والزيادات", "Overtime & additions"),
                    t("الخصومات", "Deductions"),
                    t("التأمين الطبي", "Medical insurance"),
                    t("التأمين الاجتماعي", "Social insurance"),
                    t("صافي المستحق", "Net entitlement"),
                    t("حالة المراجعة", "Review status"),
                  ].map((h) => (
                    <th key={h} className="p-3 text-start">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {run.rows
                  .filter((r) =>
                    (r.name + " " + r.employeeCode + " " + r.department)
                      .toLowerCase()
                      .includes(q.toLowerCase()),
                  )
                  .map((r) => (
                    <tr
                      key={r.employeeCode}
                      className={
                        "border-t border-surface-line " +
                        (r.excluded ? "opacity-60" : "hover:bg-info-50/50")
                      }
                    >
                      <td className="p-3">
                        <button
                          type="button"
                          className="text-start font-bold text-[#0039D9] underline-offset-4 hover:underline"
                          aria-label={
                            t("تفاصيل راتب ", "Salary details for ") + r.name
                          }
                          onClick={() => setEdit({ ...r })}
                        >
                          {r.name}
                        </button>
                        <small className="mt-1 block text-ink-muted">
                          #{r.employeeCode} · {r.department}
                        </small>
                      </td>
                      <td className="p-3 tabular-nums">
                        {r.excluded ? "—" : payrollMoney(r.amounts.gross, lang)}
                      </td>
                      <td className="p-3 tabular-nums">
                        {r.excluded
                          ? "—"
                          : payrollMoney(extras(r.amounts), lang)}
                        {!r.excluded && r.overtimePending && (
                          <small className="mt-1 block font-semibold text-warning-800">
                            {t("مقترح", "Suggested")}{" "}
                            {[
                              (r.overtimeSuggestedMinutes ?? 0) > 0
                                ? `${Math.round(((r.overtimeSuggestedMinutes ?? 0) / 60) * 10) / 10} ${t("س إضافي", "h overtime")}`
                                : null,
                              (r.restWorkSuggestedDays ?? 0) > 0
                                ? `${r.restWorkSuggestedDays} ${t("يوم راحة", "rest days")}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(" + ")}
                          </small>
                        )}
                      </td>
                      <td className="p-3 tabular-nums">
                        {r.excluded
                          ? "—"
                          : payrollMoney(deductions(r.amounts), lang)}
                      </td>
                      <td className="p-3 tabular-nums">
                        {r.excluded ? (
                          "—"
                        ) : (
                          <label className="inline-flex items-center gap-2">
                            <input
                              type="checkbox"
                              aria-label={t("تأمين طبي لـ ", "Medical insurance for ") + r.name}
                              checked={(r.medicalInsurance ?? 0) > 0}
                              disabled={!canManage || run.status !== "draft" || busy}
                              onChange={(e) => void setMedical(r, e.target.checked)}
                            />
                            {payrollMoney(r.amounts.medical ?? 0, lang)}
                          </label>
                        )}
                      </td>
                      <td className="p-3 tabular-nums">
                        {r.excluded ? "—" : payrollMoney(r.amounts.social ?? 0, lang)}
                      </td>
                      <td className="p-3 font-bold tabular-nums text-ink">
                        {r.excluded ? "—" : payrollMoney(r.amounts.net, lang)}
                      </td>
                      <td className="p-3">
                        <span
                          className={
                            "rounded-full px-2 py-1 text-xs font-semibold " +
                            (r.excluded
                              ? "bg-neutral-100 text-neutral-600"
                              : r.problems.length
                                ? "bg-warning-50 text-warning-800"
                                : "bg-success-50 text-success-800")
                          }
                        >
                          {r.excluded
                            ? t("مستبعد", "Excluded")
                            : r.problems.length
                              ? t("يحتاج مراجعة", "Needs review")
                              : t("تمت المراجعة", "Reviewed")}
                        </span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {edit && (
            <Modal
              open
              width="xl"
              onClose={() => setEdit(null)}
              title={t("تفاصيل راتب الموظف", "Employee salary statement")}
            >
              <section className="space-y-3 p-2">
                <PayrollStatement
                  row={
                    run.rows.find((r) => r.employeeCode === edit.employeeCode)!
                  }
                  run={run}
                  lang={lang}
                />
                {error && (
                  <p role="alert" className="rounded-lg bg-danger-50 p-3 text-sm text-danger-700">
                    {error}
                  </p>
                )}
                {edit.problems.length > 0 && (
                  <div className="rounded-xl bg-warning-50 p-3 text-sm text-warning-900">
                    <b>{t("مطلوب قبل اعتماد المبلغ:", "Before approval:")}</b>{" "}
                    {edit.problems.map((p) => label(p)).join(" · ")}
                  </div>
                )}
                <p className="text-sm text-warning-700">
                  {edit.issues.map((i) => label(i)).join(" · ")}
                </p>
                <OvertimeDecision
                  key={"ot-" + run.revision}
                  row={run.rows.find((r) => r.employeeCode === edit.employeeCode)!}
                  canEdit={canManage && run.status === "draft"}
                  busy={busy}
                  lang={lang}
                  onSave={(body) =>
                    void call(
                      () =>
                        api.patch<Run>(
                          "/hr/payroll/closings/" + encodeURIComponent(run.id),
                          { revision: run.revision, employeeCode: edit.employeeCode, ...body },
                        ),
                      edit.employeeCode,
                    )
                  }
                />
                {canManage && run.status === "draft" && (
                  <details className="rounded-xl border border-surface-line p-4">
                    <summary className="cursor-pointer font-semibold text-ink">
                      {t(
                        "مراجعة أو تعديل الحساب",
                        "Review or adjust calculation",
                      )}
                    </summary>
                    <div className="mt-4 space-y-3">
                      <div className="grid gap-3 sm:grid-cols-3">
                        {[
                          ["baseSalary", t("الأساسي EGP", "Base EGP")],
                          [
                            "payableDays",
                            t("أيام الاستحقاق من ٣٠", "Payable days out of 30"),
                          ],
                          [
                            "absenceDays",
                            t(
                              "أيام الغياب غير المبرر",
                              "Unexcused absence days",
                            ),
                          ],
                          [
                            "latePenaltyDays",
                            t("جزاء التأخير بالأيام", "Late penalty days"),
                          ],
                          [
                            "missingPunchDays",
                            t("أيام خصم البصمة", "Forgotten punch days"),
                          ],
                          [
                            "shortMinutes",
                            t("دقائق نقص الساعات", "Short minutes"),
                          ],
                          [
                            "medicalInsurance",
                            t("التأمين الطبي EGP", "Medical insurance EGP"),
                          ],
                          [
                            "socialInsurance",
                            t("التأمين الاجتماعي EGP", "Social insurance EGP"),
                          ],
                          [
                            "addition",
                            t("زيادة يدوية EGP", "Manual addition EGP"),
                          ],
                          [
                            "administrativeDeduction",
                            t("خصم إداري EGP", "Administrative deduction EGP"),
                          ],
                          ["advance", t("سلف EGP", "Advances EGP")],
                        ].map(([key, label]) => (
                          <label key={key} className="text-sm">
                            {label}
                            <input
                              aria-label={label}
                              className="field mt-1"
                              type="number"
                              min="0"
                              step="0.01"
                              value={
                                edit[key as keyof Row] === null
                                  ? ""
                                  : String(edit[key as keyof Row] ?? 0)
                              }
                              disabled={
                                !canManage || run.status !== "draft" || busy
                              }
                              onChange={(e) =>
                                setEdit({
                                  ...edit,
                                  [key]:
                                    e.target.value === ""
                                      ? null
                                      : Number(e.target.value),
                                })
                              }
                            />
                          </label>
                        ))}
                      </div>
                      <label className="block text-sm">
                        {t(
                          "سبب المراجعة أو التعديل",
                          "Review or adjustment reason",
                        )}
                        <textarea
                          className="field mt-1"
                          value={edit.reason}
                          disabled={
                            !canManage || run.status !== "draft" || busy
                          }
                          onChange={(e) =>
                            setEdit({ ...edit, reason: e.target.value })
                          }
                        />
                      </label>
                      <label className="me-4 inline-flex gap-2">
                        <input
                          type="checkbox"
                          checked={edit.reviewed}
                          disabled={
                            !canManage || run.status !== "draft" || busy
                          }
                          onChange={(e) =>
                            setEdit({ ...edit, reviewed: e.target.checked })
                          }
                        />
                        {t(
                          "راجعت الراتب والحضور والاستثناءات",
                          "Reviewed salary, attendance and exceptions",
                        )}
                      </label>
                      <label className="inline-flex gap-2">
                        <input
                          type="checkbox"
                          checked={edit.excluded}
                          disabled={
                            !canManage || run.status !== "draft" || busy
                          }
                          onChange={(e) =>
                            setEdit({ ...edit, excluded: e.target.checked })
                          }
                        />
                        {t("استبعاد من الكشف مع سبب", "Exclude with a reason")}
                      </label>
                      <div className="flex gap-2">
                        {canManage && run.status === "draft" && (
                          <button
                            className="btn-primary btn-sm"
                            disabled={busy}
                            onClick={() =>
                              void call(() =>
                                api.patch<Run>(
                                  "/hr/payroll/closings/" +
                                    encodeURIComponent(run.id),
                                  {
                                    revision: run.revision,
                                    employeeCode: edit.employeeCode,
                                    baseSalary: edit.baseSalary,
                                    payableDays: edit.payableDays,
                                    absenceDays: edit.absenceDays,
                                    latePenaltyDays: edit.latePenaltyDays,
                                    missingPunchDays: edit.missingPunchDays ?? 0,
                                    shortMinutes: edit.shortMinutes ?? 0,
                                    medicalInsurance: edit.medicalInsurance ?? 0,
                                    socialInsurance: edit.socialInsurance ?? 0,
                                    addition: edit.addition,
                                    administrativeDeduction:
                                      edit.administrativeDeduction,
                                    advance: edit.advance ?? 0,
                                    reason: edit.reason,
                                    reviewed: edit.reviewed,
                                    excluded: edit.excluded,
                                  },
                                ),
                              )
                            }
                          >
                            {t("حفظ المراجعة", "Save review")}
                          </button>
                        )}
                        <button
                          className="btn-ghost btn-sm"
                          onClick={() => setEdit(null)}
                        >
                          {t("إغلاق", "Close")}
                        </button>
                      </div>
                    </div>
                  </details>
                )}
                <DayTable
                  key={"days-" + run.revision}
                  row={run.rows.find((r) => r.employeeCode === edit.employeeCode)!}
                  canEdit={canManage && run.status === "draft"}
                  busy={busy}
                  lang={lang}
                  statusLabel={(key) =>
                    lang === "ar" ? (attendanceLabels[key] ?? key) : key
                  }
                  onSaveDay={(day) =>
                    void call(
                      () =>
                        api.patch<Run>(
                          "/hr/payroll/closings/" + encodeURIComponent(run.id),
                          { revision: run.revision, employeeCode: edit.employeeCode, day },
                        ),
                      edit.employeeCode,
                    )
                  }
                  onRecalculate={() =>
                    void call(
                      () =>
                        api.post<Run>(
                          "/hr/payroll/closings/" +
                            encodeURIComponent(run.id) +
                            "/rows/" +
                            encodeURIComponent(edit.employeeCode) +
                            "/recalculate",
                          { revision: run.revision },
                        ),
                      edit.employeeCode,
                    )
                  }
                />
              </section>
            </Modal>
          )}
          <details>
            <summary>
              {t("سجل المراجعة والإقفال", "Review and closing history")}
            </summary>
            <ul className="mt-2 space-y-1 text-xs">
              {run.history.map((h, i) => (
                <li key={i}>
                  {h.at} ·{" "}
                  {lang === "ar"
                    ? ({
                        created: "إنشاء المسودة",
                        refreshed: "إعادة سحب البيانات",
                        row_updated: "مراجعة موظف",
                        day_updated: "تعديل يوم",
                        row_recalculated: "إعادة حساب موظف",
                        settings_applied: "تطبيق إعدادات الموظف",
                        approved: "اعتماد الإقفال",
                      }[h.action] ?? h.action)
                    : h.action}{" "}
                  · {h.employeeCode ?? ""} {h.date ?? ""}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </Card>
  );
}
