/**
 * Profile → Pay: what payroll applies to this person — their own shift and
 * rest days (instead of the department plan), and medical / social
 * insurance (on, off, amount). Saved apart from the Excel imports, and
 * carried into any open monthly statement straight away.
 */
import { useState } from "react";
import { api, errorMessage } from "../../../lib/api";
import { useHRQuery } from "../api";
import type { EmployeePayrollSettings as Settings } from "./payrollTypes";

type Lang = "ar" | "en";
const DAYS: Array<[number, string, string]> = [
  [6, "السبت", "Sat"],
  [0, "الأحد", "Sun"],
  [1, "الإثنين", "Mon"],
  [2, "الثلاثاء", "Tue"],
  [3, "الأربعاء", "Wed"],
  [4, "الخميس", "Thu"],
  [5, "الجمعة", "Fri"],
];
type Choice = "default" | "on" | "off";
const choiceOf = (enabled?: boolean): Choice =>
  enabled === undefined ? "default" : enabled ? "on" : "off";

export function EmployeePayrollSettings({
  employeeCode,
  lang,
}: {
  employeeCode: string;
  lang: Lang;
}) {
  const t = (ar: string, en: string) => (lang === "ar" ? ar : en);
  const path = `/hr/payroll/settings/employees/${encodeURIComponent(employeeCode)}`;
  const { data, error, reload } = useHRQuery<Settings>(path);
  // Kept here: the form below remounts on every saved revision.
  const [message, setMessage] = useState("");
  if (error && !data)
    return (
      <p className="text-sm text-danger-700">
        {t("تعذر تحميل إعدادات الرواتب.", "Could not load payroll settings.")}
      </p>
    );
  if (!data) return <p className="text-sm text-ink-muted">…</p>;
  return (
    <SettingsForm
      key={data.revision}
      data={data}
      lang={lang}
      t={t}
      path={path}
      onSaved={reload}
      message={message}
      setMessage={setMessage}
    />
  );
}

function SettingsForm({
  data,
  lang,
  t,
  path,
  onSaved,
  message,
  setMessage,
}: {
  data: Settings;
  lang: Lang;
  t: (ar: string, en: string) => string;
  path: string;
  onSaved: () => Promise<unknown> | void;
  message: string;
  setMessage: (value: string) => void;
}) {
  const own = data.stored.shift;
  const [ownShift, setOwnShift] = useState(Boolean(own));
  const [start, setStart] = useState(own?.shiftStart ?? (data.department.shiftStart || "11:00"));
  const [end, setEnd] = useState(own?.shiftEnd ?? (data.department.shiftEnd || "19:00"));
  const [rest, setRest] = useState<number[]>(own?.restDays ?? [5, 6]);
  const [medical, setMedical] = useState<Choice>(choiceOf(data.stored.medical?.enabled));
  const [medicalAmount, setMedicalAmount] = useState(
    String(data.stored.medical?.amount ?? data.defaults.medicalAmount),
  );
  const [social, setSocial] = useState<Choice>(choiceOf(data.stored.social?.enabled));
  const [socialAmount, setSocialAmount] = useState(
    String(data.stored.social?.amount ?? data.defaults.socialAmount),
  );
  const [overtime, setOvertime] = useState(data.effective.overtimeEligible);
  const [exempt, setExempt] = useState(data.effective.attendanceExempt);
  const [busy, setBusy] = useState(false);
  const edit = data.canManage && !busy;
  const insurance = (choice: Choice, amount: string, fallback: number) =>
    choice === "default" && Number(amount) === fallback
      ? null
      : {
          enabled: choice === "default" ? null : choice === "on",
          amount: Number(amount) === fallback ? null : Number(amount),
        };
  const save = async () => {
    setBusy(true);
    setMessage("");
    try {
      const result = await api.put<Settings>(path, {
        revision: data.revision,
        shift: ownShift ? { shiftStart: start, shiftEnd: end, restDays: rest } : null,
        medical: insurance(medical, medicalAmount, data.defaults.medicalAmount),
        social: insurance(social, socialAmount, data.defaults.socialAmount),
        overtimeEligible: overtime,
        attendanceExempt: exempt,
      });
      const updated = result.drafts?.filter((d) => d.updated).map((d) => d.period) ?? [];
      const failed = result.drafts?.filter((d) => !d.updated).map((d) => d.period) ?? [];
      setMessage(
        [
          t("اتحفظت الإعدادات.", "Settings saved."),
          updated.length
            ? t(`واتطبقت على كشف ${updated.join("، ")} المفتوح.`, `Applied to the open ${updated.join(", ")} statement.`)
            : "",
          failed.length
            ? t(`ما اتطبقتش على ${failed.join("، ")} — افتح الكشف واضغط «إعادة حساب حضور الموظف».`, `Not applied to ${failed.join(", ")} — recalculate the employee there.`)
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
      await onSaved();
    } catch (e) {
      setMessage(errorMessage(e, lang));
    } finally {
      setBusy(false);
    }
  };
  const dayName = (day: number) => {
    const found = DAYS.find(([d]) => d === day);
    return found ? (lang === "ar" ? found[1] : found[2]) : String(day);
  };
  const departmentShift = data.department.shiftStart
    ? `${data.department.shiftStart} — ${data.department.shiftEnd || "?"} · ${t("راحة", "rest")}: ${data.department.daysOff.join("، ") || "—"}`
    : t("مش متسجل في ملف الموظفين", "not recorded in the employee file");
  const insuranceLine = (
    label: string,
    choice: Choice,
    setChoice: (c: Choice) => void,
    amount: string,
    setAmount: (v: string) => void,
    effective: Settings["effective"]["medical"],
    defaultText: string,
  ) => (
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-sm">
        {label}
        <select
          className="field mt-1 block w-56"
          value={choice}
          disabled={!edit}
          onChange={(e) => setChoice(e.target.value as Choice)}
        >
          <option value="default">{defaultText}</option>
          <option value="on">{t("مشترك — يتخصم", "Enrolled — deduct")}</option>
          <option value="off">{t("غير مشترك", "Not enrolled")}</option>
        </select>
      </label>
      <label className="text-sm">
        {t("المبلغ الشهري EGP", "Monthly amount EGP")}
        <input
          className="field mt-1 block w-32"
          type="number"
          min="0"
          step="0.01"
          value={amount}
          disabled={!edit}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <span
        className={
          "rounded-full px-2 py-1 text-xs font-semibold " +
          (effective.enabled ? "bg-success-50 text-success-800" : "bg-neutral-100 text-neutral-600")
        }
      >
        {effective.enabled
          ? t(`بيتخصم ${effective.amount} ج.م`, `Deducting ${effective.amount} EGP`)
          : t("مش بيتخصم", "Not deducted")}
      </span>
    </div>
  );
  return (
    <div className="space-y-5">
      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-bold text-ink">
          {t("الشيفت والراحة الأسبوعية", "Shift and weekly rest")}
        </legend>
        <p className="text-xs text-ink-muted">
          {t("من ملف الموظفين:", "From the employee file:")} {departmentShift}
        </p>
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={ownShift}
            disabled={!edit}
            onChange={(e) => setOwnShift(e.target.checked)}
          />
          {t(
            "شيفت خاص بالموظف ده (بدل خطة القسم) — التأخير بيتحسب من بدايته",
            "Own shift for this employee (instead of the department plan) — lateness counts from its start",
          )}
        </label>
        {ownShift && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">
              {t("البداية", "Start")}
              <input className="field mt-1 block w-32" type="time" value={start} disabled={!edit} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="text-sm">
              {t("النهاية", "End")}
              <input className="field mt-1 block w-32" type="time" value={end} disabled={!edit} onChange={(e) => setEnd(e.target.value)} />
            </label>
            <div className="text-sm">
              <span className="block">{t("أيام الراحة", "Rest days")}</span>
              <div className="mt-1 flex flex-wrap gap-1">
                {DAYS.map(([day]) => (
                  <label
                    key={day}
                    className={
                      "cursor-pointer rounded-lg border px-2 py-1 text-xs " +
                      (rest.includes(day) ? "border-[#00168F] bg-info-50 font-semibold" : "border-surface-line")
                    }
                  >
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={rest.includes(day)}
                      disabled={!edit}
                      onChange={(e) =>
                        setRest(e.target.checked ? [...rest, day] : rest.filter((d) => d !== day))
                      }
                    />
                    {dayName(day)}
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
        <p className="text-xs text-ink-muted">
          {t(
            "الشغل في يوم الراحة بيظهر في الكشف كيوم بقيمة اليوم العادي (بحد أقصى ٤ أيام)، ومحتاج موافقة.",
            "Work on a rest day shows on the statement as a day at the daily rate (up to 4), pending approval.",
          )}
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={overtime}
            disabled={!edit}
            onChange={(e) => setOvertime(e.target.checked)}
          />
          {t(
            "مستحق ساعات إضافية (بساعة ونص بعد موافقة HR)",
            "Entitled to paid overtime hours (1.5×, once HR approves)",
          )}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={exempt}
            disabled={!edit}
            onChange={(e) => setExempt(e.target.checked)}
          />
          {t(
            "معفى من البصمة (شغل دائم من البيت) — من غير غياب ولا تأخير",
            "Exempt from the fingerprint (always works from home) — no absence or lateness",
          )}
        </label>
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-bold text-ink">{t("التأمينات", "Insurance")}</legend>
        {insuranceLine(
          t("التأمين الطبي", "Medical insurance"),
          medical,
          setMedical,
          medicalAmount,
          setMedicalAmount,
          data.effective.medical,
          t("الافتراضي (مش مشترك)", "Default (not enrolled)"),
        )}
        {insuranceLine(
          t("التأمين الاجتماعي", "Social insurance"),
          social,
          setSocial,
          socialAmount,
          setSocialAmount,
          data.effective.social,
          data.insuranceNumber
            ? t("الافتراضي (مؤمن عليه في ملف التأمينات)", "Default (insured in the insurance file)")
            : t("الافتراضي (مش مؤمن عليه في ملف التأمينات)", "Default (not insured in the insurance file)"),
        )}
      </fieldset>
      {data.canManage ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={busy || (ownShift && !start)}
            onClick={() => void save()}
          >
            {busy ? t("جاري الحفظ…", "Saving…") : t("حفظ إعدادات الرواتب", "Save payroll settings")}
          </button>
          {message && <p role="status" className="text-sm text-ink">{message}</p>}
        </div>
      ) : (
        <p className="text-xs text-ink-muted">
          {t("التعديل محتاج صلاحية إدارة HR.", "Editing needs HR management rights.")}
        </p>
      )}
      {ownShift && rest.length === 0 && (
        <p className="text-xs text-warning-800">
          {t("مفيش أيام راحة — كل الأيام هتتحسب أيام شغل.", "No rest days — every day counts as a workday.")}
        </p>
      )}
      {!ownShift && data.stored.shift && (
        <p className="text-xs text-warning-800">
          {t("الحفظ هيرجّع الموظف لخطة القسم.", "Saving returns this employee to the department plan.")}
        </p>
      )}
    </div>
  );
}
