import { Modal } from "../../../components/ui";
import { useState, useEffect } from "react";
import { api, errorMessage } from "../../../lib/api";
import { useHRText, money } from "../format";
import { useHRQuery } from "../api";
import { Card, SectionTitle } from "../ui/primitives";
import { payrollCycle } from "@shared/payrollClosing";

type Amounts = {
  gross: number | null;
  absence: number | null;
  lateness: number | null;
  addition: number;
  administrative: number;
  net: number | null;
};
type Row = {
  employeeCode: string;
  name: string;
  department: string;
  baseSalary: number | null;
  payableDays: number;
  absenceDays: number;
  latePenaltyDays: number;
  addition: number;
  administrativeDeduction: number;
  reason: string;
  reviewed: boolean;
  excluded: boolean;
  issues: string[];
  problems: string[];
  amounts: Amounts;
  attendance: {
    days: Array<{
      date: string;
      status: string;
      reason: string | null;
      lateMinutes: number | null;
      deductionDays: number | null;
      first: string | null;
      last: string | null;
    }>;
  };
};
type Run = {
  id: string;
  period: string;
  status: string;
  revision: number;
  source: { fileName: string; importedAt: string };
  range: { from: string; to: string; divisor: number };
  rows: Row[];
  totals: Amounts;
  unresolved: number;
  employees: number;
  excluded: number;
  approvedAt?: string;
  history: Array<{
    at: string;
    action: string;
    actorId: string;
    employeeCode?: string;
  }>;
};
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
  const { data, reload } = useHRQuery<{ runs: Run[] }>("/hr/payroll/closings");
  const [period, setPeriod] = useState("2026-11"),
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
  const call = async (action: () => Promise<Run>) => {
    setBusy(true);
    setError("");
    try {
      const next = await action();
      setRun(next);
      setEdit(null);
      setApproving(false);
      await reload();
    } catch (e) {
      const code = (e as { code?: string }).code;
      setError((code && friendly[code]) || errorMessage(e, lang));
    } finally {
      setBusy(false);
    }
  };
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
      "خصم الغياب",
      "خصم التأخير",
      "زيادة",
      "خصم إداري",
      "صافي الأساسي",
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
      r.amounts.absence,
      r.amounts.lateness,
      r.addition,
      r.administrativeDeduction,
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
    a.download = `basic-payroll-${run.period}-${run.status}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Card>
      <SectionTitle
        title={t("تقفيل الرواتب الأساسية", "Basic payroll closing")}
        hint={t(
          "دورة ٢٠–١٩ · الأساسي ÷ ٣٠ · يشمل الغياب وجزاء التأخير فقط.",
          "20–19 cycle · base ÷ 30 · absence and lateness deductions.",
        )}
      />
      <p className="mb-4 text-sm text-ink-muted">
        {t(
          "سماح ١٥ دقيقة، من ١٦–٣٠ خصم ربع يوم، ومن ٣١ نصف يوم. فقد البصمة ونقص الساعات والاستثناءات تحتاج مراجعة موثقة. الزيادات والخصم الإداري يسجلان يدويًا بسبب.",
          "15-minute grace; 16–30 minutes: quarter day; 31+: half day. Missing punches, short hours and exceptions require documented review.",
        )}
      </p>
      {canManage && (
        <div className="mb-4 space-y-3 rounded-xl border border-surface-line p-4">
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
          <label className="flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {t(
              `أؤكد أن الأساسي من «${sourceName ?? "ملف الرواتب الحالي"}» صالح للشهر المختار، وأن دورة ٢٠–١٩ ولائحة الخصم أعلاه معتمدتان لهذه المسودة.`,
              `Confirm the current salary source and attendance policy apply to this month.`,
            )}
          </label>
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        {data?.runs.map((r) => (
          <button
            key={r.id}
            className="btn-ghost btn-sm"
            disabled={busy}
            onClick={() =>
              void call(() =>
                api.get<Run>(
                  "/hr/payroll/closings/" + encodeURIComponent(r.id),
                ),
              )
            }
          >
            {r.period} ·{" "}
            {r.status === "approved"
              ? t("معتمد", "Approved")
              : t("مسودة", "Draft")}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-red-700">
          {error}
        </p>
      )}
      {run && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-bold">
              {run.period} ·{" "}
              {run.status === "approved"
                ? t("معتمد ومقفل", "Approved and locked")
                : t("مسودة للمراجعة", "Draft for review")}
            </h3>
            <div className="flex gap-2">
              {canManage &&
                run.status === "draft" &&
                !run.history.some((h) => h.action === "row_updated") && (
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
          <p className="text-xs text-ink-muted">
            {t("المصدر المحفوظ", "Saved source")}: {run.source.fileName} ·{" "}
            {run.range.from} → {run.range.to} · EGP
          </p>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              [t("الموظفون", "Employees"), run.employees],
              [t("صفوف تحتاج مراجعة", "Rows to review"), run.unresolved],
              [
                t("خصم الغياب والتأخير", "Attendance deductions"),
                money(
                  (run.totals.absence ?? 0) + (run.totals.lateness ?? 0),
                  lang,
                ),
              ],
              [
                t(
                  run.status === "draft"
                    ? "صافي الأساسي المبدئي"
                    : "صافي الأساسي",
                  run.status === "draft"
                    ? "Provisional net basic"
                    : "Net basic",
                ),
                money(run.totals.net, lang),
              ],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-xl bg-slate-50 p-3">
                <span className="block text-xs text-ink-muted">{label}</span>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
          {approving && (
            <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4">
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
            <table className="w-full min-w-[960px] text-sm">
              <thead>
                <tr>
                  {[
                    t("الموظف", "Employee"),
                    t("الأساسي", "Base"),
                    t("أيام الغياب", "Absences"),
                    t("جزاء التأخير", "Late penalty days"),
                    t("إجمالي الخصم", "Total deductions"),
                    t("صافي الأساسي", "Net basic"),
                    t("المراجعة", "Review"),
                    "",
                  ].map((x, i) => (
                    <th key={i} className="p-2 text-start">
                      {x}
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
                        (r.excluded ? "opacity-50" : "")
                      }
                    >
                      <td className="p-2">
                        <b>{r.name}</b>
                        <small className="block">
                          #{r.employeeCode} · {r.department}
                        </small>
                      </td>
                      <td className="p-2">{money(r.baseSalary, lang)}</td>
                      <td className="p-2">{r.absenceDays}</td>
                      <td className="p-2">{r.latePenaltyDays}</td>
                      <td className="p-2">
                        {money(
                          (r.amounts.absence ?? 0) +
                            (r.amounts.lateness ?? 0) +
                            r.administrativeDeduction,
                          lang,
                        )}
                      </td>
                      <td className="p-2">
                        {r.excluded ? "—" : money(r.amounts.net, lang)}
                      </td>
                      <td className="p-2">
                        {r.excluded
                          ? t("مستبعد", "Excluded")
                          : r.problems.length
                            ? r.problems.map((p) => label(p)).join(" · ")
                            : t("تمت المراجعة", "Reviewed")}
                      </td>
                      <td className="p-2">
                        <button
                          className="btn-ghost btn-sm"
                          onClick={() => setEdit({ ...r })}
                        >
                          {t("التفاصيل", "Details")}
                        </button>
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
              title={t("مراجعة صف الراتب", "Review payroll row")}
            >
              <section className="space-y-3 p-2">
                <h4 className="font-bold">
                  {edit.name} · #{edit.employeeCode}
                </h4>
                <p className="text-sm text-amber-700">
                  {edit.issues.map((i) => labels[i] ?? i).join(" · ")}
                </p>
                <div className="grid gap-3 sm:grid-cols-3">
                  {[
                    ["baseSalary", t("الأساسي EGP", "Base EGP")],
                    [
                      "payableDays",
                      t("أيام الاستحقاق من ٣٠", "Payable days out of 30"),
                    ],
                    [
                      "absenceDays",
                      t("أيام الغياب غير المبرر", "Unexcused absence days"),
                    ],
                    [
                      "latePenaltyDays",
                      t("جزاء التأخير بالأيام", "Late penalty days"),
                    ],
                    ["addition", t("زيادة يدوية EGP", "Manual addition EGP")],
                    [
                      "administrativeDeduction",
                      t("خصم إداري EGP", "Administrative deduction EGP"),
                    ],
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
                            : String(edit[key as keyof Row])
                        }
                        disabled={!canManage || run.status !== "draft" || busy}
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
                  {t("سبب المراجعة أو التعديل", "Review or adjustment reason")}
                  <textarea
                    className="field mt-1"
                    value={edit.reason}
                    disabled={!canManage || run.status !== "draft" || busy}
                    onChange={(e) =>
                      setEdit({ ...edit, reason: e.target.value })
                    }
                  />
                </label>
                <label className="me-4 inline-flex gap-2">
                  <input
                    type="checkbox"
                    checked={edit.reviewed}
                    disabled={!canManage || run.status !== "draft" || busy}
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
                    disabled={!canManage || run.status !== "draft" || busy}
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
                              addition: edit.addition,
                              administrativeDeduction:
                                edit.administrativeDeduction,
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
                <details>
                  <summary>
                    {t("تفاصيل الحضور المحفوظة", "Saved attendance evidence")}
                  </summary>
                  <div className="max-h-72 overflow-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr>
                          <th>{t("اليوم", "Date")}</th>
                          <th>{t("الحالة", "Status")}</th>
                          <th>{t("الدخول", "In")}</th>
                          <th>{t("الخروج", "Out")}</th>
                          <th>{t("التأخير بالدقائق", "Late minutes")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {edit.attendance.days.map((d) => (
                          <tr key={d.date}>
                            <td>{d.date}</td>
                            <td>
                              {lang === "ar"
                                ? (attendanceLabels[d.status] ?? d.status)
                                : d.status}{" "}
                              {d.reason
                                ? lang === "ar"
                                  ? (attendanceLabels[d.reason] ?? d.reason)
                                  : d.reason
                                : ""}
                            </td>
                            <td>{d.first}</td>
                            <td>{d.last}</td>
                            <td>{d.lateMinutes ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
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
                        approved: "اعتماد الإقفال",
                      }[h.action] ?? h.action)
                    : h.action}{" "}
                  · {h.employeeCode ?? ""}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </Card>
  );
}
