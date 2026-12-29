/**
 * HR's hands on a payroll statement: approve the suggested overtime, edit a
 * day (add the forgotten punch, or remove the day's deduction, always with a
 * reason), and the company defaults (insurance amounts, overtime cap).
 */
import { useState } from "react";
import { api, errorMessage } from "../../../lib/api";
import { useHRQuery } from "../api";
import type { DayAdjustment, PayrollDay, PayrollDefaults, Row } from "./payrollTypes";

type Lang = "ar" | "en";
const tr = (lang: Lang) => (ar: string, en: string) => (lang === "ar" ? ar : en);
const hours = (minutes: number | null | undefined) =>
  Math.round(((minutes ?? 0) / 60) * 100) / 100;

export function OvertimeDecision({
  row,
  canEdit,
  busy,
  lang,
  onSave,
}: {
  row: Row;
  canEdit: boolean;
  busy: boolean;
  lang: Lang;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const t = tr(lang);
  const suggested = row.overtimeSuggestedMinutes ?? 0;
  const restSuggested = row.restWorkSuggestedDays ?? 0;
  const [days, setDays] = useState(String(row.restWorkDays ?? restSuggested));
  const [value, setValue] = useState(String(hours(row.overtimeMinutes ?? suggested)));
  const [reason, setReason] = useState("");
  if (row.excluded || (!suggested && !restSuggested && !row.overtimeApproved)) return null;
  // The field shows hours to two decimals; untouched, it means the exact minutes.
  const minutes =
    Number(value) === hours(row.overtimeMinutes ?? suggested)
      ? (row.overtimeMinutes ?? suggested)
      : Math.round(Number(value) * 60);
  const restDays = Number(days);
  const valid =
    Number.isFinite(minutes) && minutes >= 0 && Number.isFinite(restDays) && restDays >= 0 && restDays <= 30;
  const differs = valid && (minutes !== suggested || restDays !== restSuggested);
  const state = row.overtimeApproved
    ? t("معتمد", "Approved")
    : row.overtimeApproved === false
      ? t("مرفوض", "Rejected")
      : t("بانتظار الموافقة", "Awaiting approval");
  return (
    <section className="space-y-3 rounded-xl border border-info-200 bg-info-50/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold text-ink">
          {t("الإضافي وشغل أيام الراحة", "Overtime and rest-day work")}
        </h4>
        <span
          className={
            "rounded-full px-2 py-1 text-xs font-semibold " +
            (row.overtimeApproved
              ? "bg-success-50 text-success-800"
              : row.overtimeApproved === false
                ? "bg-neutral-100 text-neutral-700"
                : "bg-warning-50 text-warning-800")
          }
        >
          {state}
        </span>
      </div>
      <p className="text-sm leading-7 text-ink-muted">
        {t(
          `ساعات إضافية: ${row.overtimeEligible === false ? "الموظف مش مستحق إضافي (بيتغيّر من صفحة الموظف ← الراتب)" : `${hours(suggested)} ساعة بعد خصم النقص، بساعة ونص وبحد أقصى ${row.overtimeCap ?? 1000} ج.م`}. أيام راحة اشتغلها: ${row.restDaysWorked ?? 0}، والمقترح ${restSuggested} بقيمة اليوم العادي.`,
          `Extra hours: ${row.overtimeEligible === false ? "not entitled (change it in the profile → Pay)" : `${hours(suggested)} h after settling missing time, at 1.5×, capped at ${row.overtimeCap ?? 1000} EGP`}. Rest days worked: ${row.restDaysWorked ?? 0}, ${restSuggested} suggested at the daily rate.`,
        )}
      </p>
      {canEdit && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            {t("الساعات المعتمدة", "Approved hours")}
            <input
              className="field mt-1 block w-28"
              type="number"
              min="0"
              step="any"
              value={value}
              disabled={busy}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          <label className="text-sm">
            {t("أيام الراحة المعتمدة", "Approved rest days")}
            <input
              className="field mt-1 block w-28"
              type="number"
              min="0"
              step="0.5"
              value={days}
              disabled={busy}
              onChange={(e) => setDays(e.target.value)}
            />
          </label>
          {differs && (
            <label className="min-w-48 flex-1 text-sm">
              {t("سبب التغيير", "Reason for the change")}
              <input
                className="field mt-1"
                value={reason}
                disabled={busy}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={
              busy || !valid || (differs && !reason.trim() && !row.reason)
            }
            onClick={() =>
              onSave({
                overtimeApproved: true,
                overtimeMinutes: minutes,
                restWorkDays: restDays,
                ...(differs && reason.trim()
                  ? { reason: [row.reason, reason.trim()].filter(Boolean).join("\n") }
                  : {}),
              })
            }
          >
            {t("اعتماد", "Approve")}
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={busy || row.overtimeApproved === false}
            onClick={() => onSave({ overtimeApproved: false })}
          >
            {t("رفض", "Reject")}
          </button>
        </div>
      )}
    </section>
  );
}

const EDITABLE = (day: PayrollDay) =>
  !["leave", "out_of_scope"].includes((day.original ?? day).status);

export function DayTable({
  row,
  canEdit,
  busy,
  lang,
  statusLabel,
  onSaveDay,
  onRecalculate,
}: {
  row: Row;
  canEdit: boolean;
  busy: boolean;
  lang: Lang;
  statusLabel: (key: string) => string;
  onSaveDay: (day: Record<string, unknown>) => void;
  onRecalculate: () => void;
}) {
  const t = tr(lang);
  const [open, setOpen] = useState<string | null>(null);
  const adjustments = row.dayAdjustments ?? {};
  const days = row.attendance.days;
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold text-ink">
          {t("الحضور يوم بيوم", "Attendance day by day")}
        </h4>
        {canEdit && (
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={busy}
            onClick={onRecalculate}
          >
            {t("إعادة حساب حضور الموظف", "Recalculate this employee")}
          </button>
        )}
      </div>
      <p className="text-xs leading-6 text-ink-muted">
        {t(
          "اضغط «تعديل» على أي يوم: تقدر تضيف البصمة الناقصة (دخول وخروج) أو تشيل خصم اليوم، وكل تعديل محتاج سبب. التعديلات بتفضل محفوظة حتى لو أعدت سحب البيانات.",
          "Press “Edit” on a day to add the missing punch (in and out) or remove that day's deduction; every edit needs a reason and survives a data refresh.",
        )}
      </p>
      {days.length === 0 ? (
        <p className="text-sm text-ink-muted">
          {t("لا يوجد سجل حضور محفوظ.", "No saved attendance.")}
        </p>
      ) : (
        <div className="max-h-[28rem] overflow-auto rounded-xl border border-surface-line">
          <table className="w-full min-w-[640px] text-xs">
            <thead className="sticky top-0 bg-neutral-50">
              <tr>
                {[
                  t("اليوم", "Date"),
                  t("الحالة", "Status"),
                  t("الدخول", "In"),
                  t("الخروج", "Out"),
                  t("تأخير", "Late"),
                  t("نقص", "Short"),
                  t("زيادة", "Extra"),
                  "",
                ].map((h, i) => (
                  <th key={i} className="p-2 text-start">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((d) => {
                const adj = adjustments[d.date];
                return (
                  <DayLine
                    key={d.date}
                    day={d}
                    adjustment={adj}
                    open={open === d.date}
                    canEdit={canEdit && EDITABLE(d)}
                    busy={busy}
                    lang={lang}
                    statusLabel={statusLabel}
                    onToggle={() => setOpen(open === d.date ? null : d.date)}
                    onSave={(body) => {
                      onSaveDay({ date: d.date, ...body });
                      setOpen(null);
                    }}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DayLine({
  day,
  adjustment,
  open,
  canEdit,
  busy,
  lang,
  statusLabel,
  onToggle,
  onSave,
}: {
  day: PayrollDay;
  adjustment?: DayAdjustment;
  open: boolean;
  canEdit: boolean;
  busy: boolean;
  lang: Lang;
  statusLabel: (key: string) => string;
  onToggle: () => void;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const t = tr(lang);
  const [first, setFirst] = useState(adjustment?.first ?? day.first?.slice(0, 5) ?? "");
  const [last, setLast] = useState(adjustment?.last ?? day.last?.slice(0, 5) ?? "");
  const [waive, setWaive] = useState(Boolean(adjustment?.waive));
  const [reason, setReason] = useState(adjustment?.reason ?? "");
  const punchesChanged =
    first !== (day.original?.first ?? day.first ?? "").slice(0, 5) ||
    last !== (day.original?.last ?? day.last ?? "").slice(0, 5);
  const tone =
    adjustment?.waive
      ? "text-neutral-500 line-through"
      : ["absent", "late", "missing_punch", "short_hours"].includes(day.status)
        ? "text-danger-700"
        : day.status === "rest_day_work"
          ? "text-info-700"
          : ["review", "pending"].includes(day.status)
            ? "text-warning-800"
            : "text-ink";
  const minutes = (v: number | null | undefined) => (v ? String(v) : "—");
  return (
    <>
      <tr className="border-t border-surface-line">
        <td className="p-2 tabular-nums">{day.date}</td>
        <td className="p-2">
          <span className={"font-semibold " + tone}>{statusLabel(day.status)}</span>
          {day.reason && day.reason !== "weekly_rest" ? (
            <span className="text-ink-muted"> · {statusLabel(day.reason)}</span>
          ) : null}
          {(day.newHire || day.leaver) && ["missing_punch", "short_hours", "late"].includes(day.status) ? (
            <span className="ms-1 rounded bg-info-50 px-1 text-info-800">
              {day.newHire
                ? t("موظف جديد — بدون خصم", "New starter — no deduction")
                : t("ترك العمل — بدون خصم", "Leaver — no deduction")}
            </span>
          ) : null}
          {adjustment && (
            <span
              className="ms-1 rounded bg-warning-50 px-1 text-warning-900"
              title={adjustment.reason}
            >
              {adjustment.waive
                ? t("خصم ملغي", "Deduction removed")
                : t("بصمة معدلة", "Punch edited")}
            </span>
          )}
        </td>
        <td className="p-2 tabular-nums">{day.first?.slice(0, 5) ?? "—"}</td>
        <td className="p-2 tabular-nums">{day.last?.slice(0, 5) ?? "—"}</td>
        <td className="p-2 tabular-nums">{minutes(day.lateMinutes)}</td>
        <td className="p-2 tabular-nums">{minutes(day.shortMinutes)}</td>
        <td className="p-2 tabular-nums">
          {minutes(day.status === "rest_day_work" ? day.workedMinutes : day.extraMinutes)}
        </td>
        <td className="p-2 text-end">
          {canEdit && (
            <button type="button" className="btn-quiet btn-sm" onClick={onToggle} disabled={busy}>
              {open ? t("إغلاق", "Close") : t("تعديل", "Edit")}
            </button>
          )}
        </td>
      </tr>
      {open && (
        <tr className="bg-neutral-50">
          <td colSpan={8} className="p-3">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs">
                {t("دخول", "In")}
                <input
                  className="field mt-1 block w-28"
                  type="time"
                  value={first}
                  onChange={(e) => setFirst(e.target.value)}
                />
              </label>
              <label className="text-xs">
                {t("خروج", "Out")}
                <input
                  className="field mt-1 block w-28"
                  type="time"
                  value={last}
                  onChange={(e) => setLast(e.target.value)}
                />
              </label>
              <label className="inline-flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={waive}
                  onChange={(e) => setWaive(e.target.checked)}
                />
                {t("إلغاء خصم اليوم", "Remove this day's deduction")}
              </label>
              <label className="min-w-48 flex-1 text-xs">
                {t("السبب (مطلوب)", "Reason (required)")}
                <input
                  className="field mt-1"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={busy || !reason.trim() || (!waive && !(punchesChanged && first && last))}
                onClick={() =>
                  onSave({
                    ...(punchesChanged && first && last ? { first, last } : {}),
                    waive,
                    reason: reason.trim(),
                  })
                }
              >
                {t("حفظ اليوم", "Save day")}
              </button>
              {adjustment && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => onSave({ clear: true })}
                >
                  {t("رجوع للبصمة الأصلية", "Back to the device record")}
                </button>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export function PayrollDefaultsForm({ lang }: { lang: Lang }) {
  const t = tr(lang);
  const { data, reload } = useHRQuery<{
    defaults: PayrollDefaults;
    revision: number;
    canManage: boolean;
  }>("/hr/payroll/settings");
  const [draft, setDraft] = useState<Partial<PayrollDefaults> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (!data) return null;
  const values = { ...data.defaults, ...(draft ?? {}) };
  const fields: Array<[keyof PayrollDefaults, string]> = [
    ["medicalAmount", t("التأمين الطبي الافتراضي EGP", "Default medical insurance EGP")],
    ["socialAmount", t("التأمين الاجتماعي الافتراضي EGP", "Default social insurance EGP")],
    ["overtimeCap", t("أقصى إضافي في الشهر EGP", "Monthly overtime cap EGP")],
  ];
  return (
    <div className="space-y-2 rounded-xl border border-surface-line p-3">
      <p className="text-sm font-semibold text-ink">
        {t("قيم الرواتب العامة", "Company payroll values")}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        {fields.map(([key, label]) => (
          <label key={key} className="text-xs">
            {label}
            <input
              className="field mt-1 block w-36"
              type="number"
              min="0"
              step="0.01"
              value={String(values[key])}
              disabled={!data.canManage || busy}
              onChange={(e) =>
                setDraft({ ...(draft ?? {}), [key]: Number(e.target.value) })
              }
            />
          </label>
        ))}
        {data.canManage && (
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={busy || !draft}
            onClick={async () => {
              setBusy(true);
              setMessage("");
              try {
                await api.put("/hr/payroll/settings", { revision: data.revision, ...draft });
                setDraft(null);
                await reload();
                setMessage(
                  t(
                    "اتحفظت. الكشوف المفتوحة بتاخدها مع «إعادة سحب البيانات».",
                    "Saved. Open statements pick them up on “Refresh draft data”.",
                  ),
                );
              } catch (e) {
                setMessage(errorMessage(e, lang));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("حفظ القيم", "Save values")}
          </button>
        )}
      </div>
      <p className="text-xs leading-6 text-ink-muted">
        {t(
          "دي القيم الافتراضية؛ تقدر تغيّر أو تلغي التأمين لكل موظف من صفحة الموظف ← الراتب.",
          "Defaults only; turn insurance on or off, or change the amount, per employee from their profile → Pay.",
        )}
      </p>
      {message && <p className="text-xs text-ink">{message}</p>}
    </div>
  );
}
