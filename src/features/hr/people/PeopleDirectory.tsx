/** /hr/people — a department directory, using the live Odoo organization. */
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowUpRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  FolderTree,
  LayoutGrid,
  MapPin,
  RefreshCw,
  Rows3,
  Search,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useToast } from "../../../components/ui";
import { api, errorMessage } from "../../../lib/api";
import { cx } from "../../../lib/utils";
import { hrApi, useHRQuery } from "../api";
import { dateTime, normaliseSearch, num, useHRText } from "../format";
import type { EmployeeSummary, PeopleData } from "../types";
import { DataTable, type Column } from "../ui/DataTable";
import { Badge, Card, PageHeader, PersonAvatar } from "../ui/primitives";
import { labelColor } from "../ui/theme";
import { EmptyBlock, ErrorBlock, PageSkeleton } from "../ui/states";

export function displayName(
  employee: Pick<
    EmployeeSummary,
    "nameArabic" | "nameEnglish" | "employeeCode"
  >,
  lang: "ar" | "en",
) {
  return (
    (lang === "en"
      ? employee.nameEnglish || employee.nameArabic
      : employee.nameArabic || employee.nameEnglish) ||
    `#${employee.employeeCode}`
  );
}
function StatusPill({ status }: { status: string }) {
  const { t } = useHRText();
  return (
    <Badge tone={status === "active" ? "success" : "neutral"}>
      {status === "active"
        ? t("نشط", "Active")
        : status === "inactive"
          ? t("سابق", "Inactive")
          : t("غير محدد", "Unknown")}
    </Badge>
  );
}
function OrganizationBadge({ employee }: { employee: EmployeeSummary }) {
  const { t } = useHRText();
  if (!employee.department)
    return (
      <Badge tone="warning">{t("القسم غير محدد", "Department missing")}</Badge>
    );
  if (employee.organizationMismatch)
    return (
      <Badge tone="warning">
        {t("اختلاف مع ملف HR", "Differs from HR file")}
      </Badge>
    );
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-ink-muted">
      {employee.organizationSource === "odoo" ? (
        <>
          <CheckCircle2 size={12} />
          {t("القسم من Odoo", "Department from Odoo")}
        </>
      ) : (
        t("القسم من ملف HR", "Department from HR file")
      )}
    </span>
  );
}
function EmployeeCard({ employee }: { employee: EmployeeSummary }) {
  const { t, lang } = useHRText();
  const name = displayName(employee, lang);
  const color = labelColor(employee.department || employee.sector || name);
  return (
    <li>
      <Link
        to={`/hr/people/${encodeURIComponent(employee.employeeCode)}`}
        className="group flex h-full flex-col rounded-2xl border border-surface-line bg-white p-4 transition-colors hover:border-brand-300 hover:bg-brand-50/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <div className="flex items-start gap-3">
          <PersonAvatar name={name} photoUrl={employee.photoUrl} size={46} />
          <div className="min-w-0 flex-1">
            <span className="hr-bidi block text-[14px] font-bold leading-6 text-ink">
              {name}
            </span>
            <span className="hr-bidi mt-0.5 block text-[12px] leading-5 text-ink-muted">
              {employee.title ||
                t("المسمى غير محدد", "Job title not specified")}
            </span>
          </div>
          <ArrowUpRight
            size={15}
            className="shrink-0 text-ink-faint transition-colors group-hover:text-brand-600"
            aria-hidden="true"
          />
        </div>
        <div className="mt-4 space-y-2 border-t border-surface-line pt-3 text-[12px]">
          <p className="flex items-start gap-2">
            <Building2
              size={13}
              className="mt-0.5 shrink-0"
              style={{ color: `rgb(${color})` }}
              aria-hidden="true"
            />
            <span className="hr-bidi font-semibold text-ink">
              {employee.department || t("قسم غير محدد", "No department")}
              <span className="hr-bidi mt-0.5 block font-normal text-ink-faint">
                {employee.sector && employee.sector !== employee.department
                  ? employee.sector
                  : null}
              </span>
            </span>
          </p>
          <p className="flex items-start gap-2 text-ink-muted">
            <UserRound
              size={13}
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <span>
              <span className="text-ink-faint">
                {t("المدير: ", "Manager: ")}
              </span>
              {employee.directManager || t("غير محدد", "Not specified")}
            </span>
          </p>
          {employee.location && (
            <p className="flex items-center gap-2 text-ink-muted">
              <MapPin size={13} aria-hidden="true" />
              {employee.location}
            </p>
          )}
        </div>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
          <span className="font-mono text-[11px] text-ink-faint">
            #{employee.employeeCode}
          </span>
          <StatusPill status={employee.status} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <OrganizationBadge employee={employee} />
          {employee.onLeave && (
            <span className="inline-flex items-center gap-1 text-[11px] text-danger-700">
              <CalendarClock size={12} />
              {employee.onLeave.away
                ? t("خارج المكتب", "Away")
                : t("في إجازة", "On leave")}
            </span>
          )}
        </div>
        {employee.organizationMismatch && (
          <p className="mt-2 rounded-lg bg-warning-50 p-2 text-[11px] leading-5 text-warning-800">
            {t("المسجل في ملف HR: ", "HR file: ")}
            {[employee.hrSector, employee.hrDepartment]
              .filter(Boolean)
              .join(" / ")}
          </p>
        )}
      </Link>
    </li>
  );
}
type DirectoryRow = EmployeeSummary & { id: string };
function groupsOf(rows: DirectoryRow[]) {
  const groups = new Map<
    string,
    { key: string; sector: string; department: string; people: DirectoryRow[] }
  >();
  for (const row of rows) {
    const key = JSON.stringify([row.sector || "", row.department || ""]);
    const group = groups.get(key) || {
      key,
      sector: row.sector || "",
      department: row.department || "",
      people: [],
    };
    group.people.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(!a.department) - Number(!b.department) ||
      a.sector.localeCompare(b.sector, "ar") ||
      a.department.localeCompare(b.department, "ar"),
  );
}
export function PeopleDirectory() {
  const { t, lang } = useHRText();
  const { push } = useToast();
  const [params, setParams] = useSearchParams();
  const { data, error, loading, reload, setData } = useHRQuery<PeopleData>(
    hrApi.people,
  );
  const [syncing, setSyncing] = useState(false);
  const status = params.get("status") || "active";
  const sector = params.get("sector") || "";
  const department = params.get("department") || "";
  const location = params.get("location") || "";
  const q = params.get("q") || "";
  const title = params.get("title") || "";
  const source = params.get("source") || "";
  const view =
    params.get("view") === "table"
      ? "table"
      : params.get("view") === "cards"
        ? "cards"
        : "departments";
  const hiredThisMonth = params.get("hired") === "month";
  const incompleteDocs = params.get("documents") === "incomplete";
  const onLeaveOnly = params.get("leave") === "today";
  const reviewOnly = params.get("review") === "organization";
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === "sector") next.delete("department");
    setParams(next, { replace: true });
  };
  const chooseDepartment = (nextSector: string, nextDepartment: string) => {
    const next = new URLSearchParams(params);
    if (nextSector) next.set("sector", nextSector);
    else next.delete("sector");
    next.set("department", nextDepartment || "__unassigned__");
    setParams(next, { replace: true });
  };
  const sync = async () => {
    setSyncing(true);
    try {
      const next = await api.get<PeopleData>(`${hrApi.people}?refresh=1`);
      setData(next);
      if (!next.odoo?.connected)
        push(
          t(
            "Odoo غير متاح. المعروض هو ملف HR المتاح.",
            "Odoo is unavailable. Showing the available HR file.",
          ),
          "bad",
        );
      else if (next.odoo.refreshCompleted === false)
        push(
          t(
            "تعذر جلب نسخة جديدة من Odoo؛ راجع وقت آخر جلب ظاهر بالقائمة.",
            "Could not fetch fresh Odoo data; check the last fetched time shown above.",
          ),
          "bad",
        );
      else
        push(
          t(
            "تمت إعادة جلب بيانات الأقسام من Odoo.",
            "Department data refreshed from Odoo.",
          ),
          "ok",
        );
    } catch (failure) {
      push(errorMessage(failure, lang), "bad");
    } finally {
      setSyncing(false);
    }
  };
  const employees = data?.employees || [];
  const options = useMemo(
    () => ({
      sectors: [
        ...new Set(employees.map((e) => e.sector).filter(Boolean)),
      ].sort((a, b) => a.localeCompare(b, "ar")),
      departments: [
        ...new Set(
          employees
            .filter((e) => !sector || e.sector === sector)
            .map((e) => e.department)
            .filter(Boolean),
        ),
      ].sort((a, b) => a.localeCompare(b, "ar")),
      locations: [
        ...new Set(
          employees.map((e) => e.location).filter(Boolean) as string[],
        ),
      ].sort(),
    }),
    [employees, sector],
  );
  const baseRows = useMemo(() => {
    const needle = normaliseSearch(q),
      job = normaliseSearch(title);
    const month = new Date()
      .toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" })
      .slice(0, 7);
    return employees
      .filter((e) => status === "all" || e.status === status)
      .filter((e) => !sector || e.sector === sector)
      .filter((e) => !location || e.location === location)
      .filter(
        (e) =>
          !needle ||
          normaliseSearch(
            `${e.employeeCode} ${e.nameArabic} ${e.nameEnglish} ${e.companyEmail} ${e.department} ${e.sector} ${e.directManager || ""}`,
          ).includes(needle),
      )
      .filter((e) => !job || normaliseSearch(e.title).includes(job))
      .filter(
        (e) => !hiredThisMonth || String(e.hiringDate || "").startsWith(month),
      )
      .filter(
        (e) =>
          !incompleteDocs ||
          (typeof e.documentCompletionRate === "number" &&
            e.documentCompletionRate < 1),
      )
      .filter((e) => !source || (e.source || "hr") === source)
      .filter((e) => !onLeaveOnly || Boolean(e.onLeave))
      .filter((e) => !reviewOnly || !e.department || e.organizationMismatch)
      .map((e) => ({ ...e, id: e.employeeCode }));
  }, [
    employees,
    status,
    sector,
    location,
    q,
    title,
    hiredThisMonth,
    incompleteDocs,
    source,
    onLeaveOnly,
    reviewOnly,
  ]);
  const rows = useMemo(
    () =>
      baseRows.filter(
        (e) =>
          !department ||
          (department === "__unassigned__"
            ? !e.department
            : e.department === department),
      ),
    [baseRows, department],
  );
  const groups = useMemo(() => groupsOf(rows), [rows]);
  const navigation = useMemo(() => groupsOf(baseRows), [baseRows]);
  if (error && !data) return <ErrorBlock error={error} onRetry={reload} />;
  if (loading && !data) return <PageSkeleton />;
  if (!data) return null;
  const active = employees.filter((e) => e.status === "active");
  const missing = active.filter((e) => !e.department).length;
  const differences = active.filter((e) => e.organizationMismatch).length;
  const teamOnly = data.scope === "team";
  const chips = [
    q && { key: "q", label: q },
    title && { key: "title", label: title },
    department && {
      key: "department",
      label:
        department === "__unassigned__"
          ? t("قسم غير محدد", "No department")
          : department,
    },
    sector && { key: "sector", label: sector },
    location && { key: "location", label: location },
    source && {
      key: "source",
      label:
        source === "odoo"
          ? t("في Odoo فقط", "Odoo only")
          : t("في ملف HR", "In HR file"),
    },
    hiredThisMonth && {
      key: "hired",
      label: t("معينون هذا الشهر", "Hired this month"),
    },
    incompleteDocs && {
      key: "documents",
      label: t("مستندات ناقصة", "Incomplete documents"),
    },
    onLeaveOnly && {
      key: "leave",
      label: t("في إجازة اليوم", "On leave today"),
    },
    reviewOnly && {
      key: "review",
      label: t("مراجعة التنظيم", "Organization review"),
    },
  ].filter(Boolean) as Array<{ key: string; label: string }>;
  const columns: Column<DirectoryRow>[] = [
    {
      key: "name",
      header: t("الموظف", "Employee"),
      sort: (e) => displayName(e, lang),
      cell: (e) => (
        <span className="flex items-center gap-3">
          <PersonAvatar
            name={displayName(e, lang)}
            photoUrl={e.photoUrl}
            size={34}
          />
          <span>
            <span className="block font-bold">{displayName(e, lang)}</span>
            <span className="block font-mono text-[11px] text-ink-faint">
              #{e.employeeCode}
            </span>
          </span>
        </span>
      ),
    },
    {
      key: "title",
      header: t("المسمى الوظيفي", "Job title"),
      sort: (e) => e.title,
      cell: (e) => e.title || "—",
    },
    {
      key: "department",
      header: t("القسم / القطاع", "Department / sector"),
      sort: (e) => `${e.sector} ${e.department}`,
      cell: (e) => (
        <span>
          <b className="block text-[12px]">
            {e.department || t("غير محدد", "Not specified")}
          </b>
          <span className="block text-[11px] text-ink-muted">{e.sector}</span>
        </span>
      ),
    },
    {
      key: "manager",
      header: t("المدير", "Manager"),
      sort: (e) => e.directManager || "",
      cell: (e) => (
        <span className="text-[12px]">{e.directManager || "—"}</span>
      ),
    },
    {
      key: "source",
      header: t("مصدر القسم", "Department source"),
      cell: (e) => <OrganizationBadge employee={e} />,
    },
    {
      key: "status",
      header: t("الحالة", "Status"),
      sort: (e) => e.status,
      cell: (e) => <StatusPill status={e.status} />,
    },
  ];
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={t("الموارد البشرية", "Human resources")}
        title={
          teamOnly
            ? t("فريقي حسب الأقسام", "My team by department")
            : t("دليل الموظفين والأقسام", "People & departments")
        }
        description={t(
          "كل شخص في مكانه: القطاع، القسم، المسمى الوظيفي والمدير. أودو هو مصدر التنظيم الحالي عند وجود ربط مؤكد بالموظف.",
          "Everyone in context: sector, department, job and manager. Odoo supplies the current organization when the employee is matched reliably.",
        )}
        actions={
          <button
            type="button"
            onClick={() => void sync()}
            disabled={syncing}
            className="btn-primary gap-2"
          >
            <RefreshCw size={15} className={syncing ? "animate-spin" : ""} />
            {syncing
              ? t("جاري التحديث…", "Refreshing…")
              : t("تحديث من Odoo", "Refresh from Odoo")}
          </button>
        }
      />
      {Boolean(error) && (
        <div
          role="alert"
          className="rounded-xl bg-warning-50 p-3 text-sm text-warning-800"
        >
          {t(
            "تعذر تحديث القائمة؛ المعروض هو آخر تحميل ناجح.",
            "Could not refresh; showing the last successful response.",
          )}{" "}
          <button onClick={() => void reload()} className="underline">
            {t("إعادة المحاولة", "Retry")}
          </button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          {
            label: t("الموظفون النشطون", "Active people"),
            value: active.length,
            icon: Users,
          },
          {
            label: t(
              "أقسام بها موظفون نشطون",
              "Departments with active people",
            ),
            value: new Set(
              active
                .filter((e) => e.department)
                .map((e) => JSON.stringify([e.sector, e.department])),
            ).size,
            icon: Building2,
          },
          {
            label: t("قسم مطابق لأودو", "Department from Odoo"),
            value: active.filter((e) => e.organizationSource === "odoo").length,
            icon: CheckCircle2,
          },
          {
            label: t("قسم يحتاج تحديدًا", "Department not specified"),
            value: missing,
            icon: FolderTree,
          },
        ].map(({ label, value, icon: Icon }) => (
          <div
            key={label}
            className="rounded-2xl border border-surface-line bg-white px-4 py-4"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-ink-muted">
                {label}
              </span>
              <Icon size={16} className="text-brand-500" />
            </div>
            <strong className="text-3xl font-extrabold tabular-nums text-ink">
              {num(value, lang)}
            </strong>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-[12px] text-ink-muted">
        <p className="inline-flex items-center gap-2">
          <span
            className={cx(
              "h-2 w-2 rounded-full",
              data.odoo?.connected ? "bg-success-500" : "bg-warning-500",
            )}
          />
          {data.odoo?.connected
            ? t("Odoo متصل", "Odoo connected")
            : t(
                "Odoo غير متاح — عرض بيانات HR",
                "Odoo unavailable — showing HR data",
              )}
          {data.odoo?.checkedAt && (
            <span>
              · {t("آخر جلب: ", "Last fetched: ")}
              {dateTime(data.odoo.checkedAt, lang)}
            </span>
          )}
        </p>
        {(missing > 0 || differences > 0) && (
          <button
            onClick={() => {
              const next = new URLSearchParams();
              if (view !== "departments") next.set("view", view);
              if (!reviewOnly) next.set("review", "organization");
              setParams(next, { replace: true });
            }}
            className="font-semibold text-warning-800 underline underline-offset-4"
          >
            {t(
              `مراجعة ${num(missing + differences, lang)} سجل تنظيمي`,
              `Review ${num(missing + differences, lang)} organization records`,
            )}
          </button>
        )}
      </div>
      {teamOnly && (data.odoo?.teamUnlinked || !data.odoo?.connected) && (
        <p className="rounded-xl bg-warning-50 p-4 text-sm text-warning-800">
          {data.odoo?.teamUnlinked
            ? t(
                "حسابك غير مربوط بموظف في Odoo؛ يلزم ربطه لإظهار الفريق.",
                "Link your account to its Odoo employee to show your team.",
              )
            : t(
                "سيظهر فريقك عند عودة اتصال Odoo.",
                "Your team will appear when Odoo reconnects.",
              )}
        </p>
      )}
      <Card padded={false} className="p-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="relative sm:col-span-2">
            <Search
              size={16}
              className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-ink-faint"
            />
            <input
              value={q}
              onChange={(e) => set("q", e.target.value)}
              className="field ps-10"
              placeholder={t(
                "ابحث بالاسم، الكود، القسم أو المدير…",
                "Search name, code, department or manager…",
              )}
              aria-label={t("بحث الموظفين", "Search people")}
            />
          </div>
          <select
            value={sector}
            onChange={(e) => set("sector", e.target.value)}
            className="field"
            aria-label={t("القطاع", "Sector")}
          >
            <option value="">{t("كل القطاعات", "All sectors")}</option>
            {options.sectors.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select
            value={department}
            onChange={(e) => set("department", e.target.value)}
            className="field"
            aria-label={t("القسم", "Department")}
          >
            <option value="">{t("كل الأقسام", "All departments")}</option>
            <option value="__unassigned__">
              {t("بدون قسم محدد", "Department not specified")}
            </option>
            {options.departments.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </div>
        <details className="mt-3 text-[12px]">
          <summary className="cursor-pointer font-semibold text-ink-muted">
            {t("فلاتر إضافية", "More filters")}
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <input
              className="field"
              value={title}
              onChange={(e) => set("title", e.target.value)}
              placeholder={t("المسمى الوظيفي", "Job title")}
              aria-label={t("المسمى الوظيفي", "Job title")}
            />
            <select
              value={location}
              onChange={(e) => set("location", e.target.value)}
              className="field"
              aria-label={t("الموقع", "Location")}
            >
              <option value="">{t("كل المواقع", "All locations")}</option>
              {options.locations.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
            <select
              value={source}
              onChange={(e) => set("source", e.target.value)}
              className="field"
              aria-label={t("سجل الموظف", "Employee record")}
            >
              <option value="">{t("كل السجلات", "All records")}</option>
              <option value="hr">
                {t("موجود في ملف HR", "In the HR file")}
              </option>
              <option value="odoo">
                {t("موجود في Odoo فقط", "Odoo only")}
              </option>
            </select>
            <button
              type="button"
              aria-pressed={onLeaveOnly}
              onClick={() => set("leave", onLeaveOnly ? "" : "today")}
              className="rounded-xl border border-surface-line px-3 py-2 font-semibold"
            >
              {t("في إجازة اليوم", "On leave today")}
              {onLeaveOnly ? " ✓" : ""}
            </button>
          </div>
        </details>
        {chips.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-surface-line pt-3">
            {chips.map((chip) => (
              <button
                key={chip.key}
                onClick={() => set(chip.key, "")}
                className="inline-flex items-center gap-1 rounded-lg bg-brand-50 px-2 py-1 text-[11px] font-semibold text-brand-700"
              >
                {chip.label}
                <X size={12} />
              </button>
            ))}
            <button
              onClick={() => setParams({}, { replace: true })}
              className="ms-auto text-[12px] text-ink-muted underline"
            >
              {t("مسح الفلاتر", "Clear filters")}
            </button>
          </div>
        )}
      </Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex items-center gap-1 rounded-xl border border-surface-line bg-white p-1"
          role="group"
          aria-label={t("حالة الموظف", "Employee status")}
        >
          {[
            ["active", t("نشط", "Active")],
            ["inactive", t("سابق", "Inactive")],
            ["all", t("الكل", "All")],
          ].map(([value, label]) => (
            <button
              key={value}
              aria-pressed={status === value}
              onClick={() => set("status", value === "active" ? "" : value)}
              className={cx(
                "rounded-lg px-4 py-2 text-[12px] font-semibold",
                status === value ? "bg-brand-500 text-white" : "text-ink-muted",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-[12px] text-ink-muted" role="status">
          {num(rows.length, lang)} {t("موظف في النتائج", "people found")}
        </p>
        <div
          className="flex rounded-xl border border-surface-line bg-white p-1"
          role="group"
          aria-label={t("طريقة العرض", "View mode")}
        >
          {[
            {
              id: "departments",
              icon: FolderTree,
              label: t("حسب الأقسام", "By department"),
            },
            { id: "cards", icon: LayoutGrid, label: t("بطاقات", "Cards") },
            { id: "table", icon: Rows3, label: t("جدول", "Table") },
          ].map(({ id, icon: Icon, label }) => (
            <button
              key={id}
              aria-label={label}
              aria-pressed={view === id}
              onClick={() => set("view", id === "departments" ? "" : id)}
              className={cx(
                "flex items-center gap-2 rounded-lg px-3 py-2 text-[12px] font-semibold",
                view === id ? "bg-brand-500 text-white" : "text-ink-muted",
              )}
            >
              <Icon size={14} />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="hidden rounded-2xl border border-surface-line bg-white p-3 lg:sticky lg:top-20 lg:block">
          <details open className="group">
            <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-2 text-[13px] font-bold text-ink">
              {t("تصفح الأقسام", "Browse departments")}
              <ChevronDown size={15} />
            </summary>
            <div className="max-h-[440px] space-y-1 overflow-y-auto pe-1 lg:max-h-[65vh]">
              <button
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.delete("department");
                  next.delete("sector");
                  setParams(next, { replace: true });
                }}
                className={cx(
                  "flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-start text-[12px] font-semibold",
                  !department && !sector
                    ? "bg-brand-50 text-brand-700"
                    : "text-ink-muted hover:bg-surface-bg",
                )}
              >
                {t("كل الأقسام", "All departments")}
                <Users size={14} />
              </button>
              {navigation.map((group) => (
                <button
                  key={group.key}
                  onClick={() =>
                    chooseDepartment(group.sector, group.department)
                  }
                  className={cx(
                    "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-start",
                    sector === group.sector &&
                      department === (group.department || "__unassigned__")
                      ? "bg-brand-50 text-brand-700"
                      : "hover:bg-surface-bg",
                  )}
                >
                  <span className="min-w-0">
                    <span className="hr-bidi block text-[12px] font-semibold leading-5">
                      {group.department || t("بدون قسم محدد", "No department")}
                    </span>
                    {group.sector && group.sector !== group.department && (
                      <span className="hr-bidi mt-0.5 block text-[10px] text-ink-faint">
                        {group.sector}
                      </span>
                    )}
                  </span>
                  <b className="rounded-lg bg-surface-bg px-2 py-1 text-[11px] tabular-nums">
                    {num(group.people.length, lang)}
                  </b>
                </button>
              ))}
            </div>
          </details>
        </aside>
        <div className="min-w-0">
          {view === "table" ? (
            <DataTable
              rows={rows}
              columns={columns}
              rowHref={(row) =>
                `/hr/people/${encodeURIComponent(row.employeeCode)}`
              }
              caption={t("الموظفون والأقسام", "People and departments")}
              empty={
                <EmptyBlock
                  title={t(
                    "لا يوجد موظف يطابق الفلاتر",
                    "No one matches these filters",
                  )}
                />
              }
            />
          ) : view === "cards" ? (
            <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {rows.map((e) => (
                <EmployeeCard key={e.employeeCode} employee={e} />
              ))}
            </ul>
          ) : (
            <div className="space-y-6">
              {groups.map((group) => (
                <section
                  key={group.key}
                  className="rounded-2xl border border-surface-line bg-white/60 p-4 sm:p-5"
                >
                  <div className="mb-4 flex items-center justify-between gap-3 border-b border-surface-line pb-4">
                    <div className="min-w-0">
                      <p className="hr-bidi mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                        {group.sector ||
                          t("القطاع غير محدد", "Sector not specified")}
                      </p>
                      <h2 className="hr-bidi text-[16px] font-extrabold text-ink">
                        {group.department ||
                          t(
                            "القسم غير محدد — يحتاج مراجعة",
                            "Department missing — review needed",
                          )}
                      </h2>
                    </div>
                    <span className="shrink-0 rounded-xl bg-brand-50 px-3 py-2 text-[12px] font-bold text-brand-700">
                      {num(group.people.length, lang)} {t("موظف", "people")}
                    </span>
                  </div>
                  <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                    {group.people.map((e) => (
                      <EmployeeCard key={e.employeeCode} employee={e} />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
          {!rows.length && view !== "table" && (
            <EmptyBlock
              title={t(
                "لا يوجد موظف يطابق الفلاتر",
                "No one matches these filters",
              )}
            />
          )}
        </div>
      </div>
      {data.analytics && (
        <details className="rounded-2xl border border-surface-line bg-white p-4">
          <summary className="cursor-pointer text-[13px] font-bold text-ink">
            {t("إحصاءات ملف HR", "HR file statistics")}
          </summary>
          <p className="mt-2 text-[12px] text-ink-muted">
            {t(
              "هذه الإحصاءات تخص الموظفين المسجلين في ملف HR؛ قائمة الأقسام أعلاه تشمل السجلات الإضافية من Odoo أيضًا.",
              "These statistics cover HR-file employees; the department directory above also includes additional Odoo records.",
            )}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              [
                t("الموظفون النشطون", "Active employees"),
                data.analytics.active,
              ],
              [t("متوسط العمر", "Average age"), data.analytics.averageAge],
              [t("رجال", "Men"), data.analytics.gender.male],
              [t("سيدات", "Women"), data.analytics.gender.female],
            ].map(([label, value]) => (
              <div key={String(label)}>
                <dt className="text-[12px] text-ink-muted">{label}</dt>
                <dd className="mt-1 text-xl font-bold tabular-nums">
                  {num(value as number | null, lang)}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
export default PeopleDirectory;
