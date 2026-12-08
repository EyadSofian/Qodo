/**
 * «KPI المبيعات» — the sales department's monthly KPI, live from Insights Hub
 * and the fingerprint days (server/salesKpi.js, rules in shared/salesKpi.js).
 *
 * Nothing here is typed in: the screen explains each person's number (calls
 * half, target half, the 80% rule) and lets HR say who is an admin, which
 * team a leader leads and which unit a supervisor runs.
 */

import { useMemo, useState } from 'react';
import { AlertTriangle, BadgeCheck, Gauge, PhoneCall, Search, Target, Users } from 'lucide-react';
import { errorMessage } from '../../../lib/api';
import { cx } from '../../../lib/utils';
import { Spinner, useToast } from '../../../components/ui';
import { hrMutate, invalidateHR, useHRQuery } from '../api';
import { dateTime, money, monthLabel, normaliseSearch, num, pct, useHRText } from '../format';
import { DataTable, type Column } from '../ui/DataTable';
import { Drawer } from '../ui/Drawer';
import { Badge, Card, KeyValue, Metric, SectionTitle } from '../ui/primitives';
import { EmptyBlock, ErrorBlock, PageSkeleton } from '../ui/states';
import type { Tone } from '../ui/tones';

type Role = 'rep' | 'leader' | 'supervisor' | 'admin';
type Missing = 'no_target' | 'no_calls_data' | 'no_attendance' | 'no_employee_code' | 'no_team' | 'no_unit';

interface SalesRow {
  role: Role;
  roleSource?: 'default' | 'title' | 'settings';
  code: string | null;
  employeeId: string;
  name: string;
  title: string;
  unit: string | null;
  team: string | null;
  target: number | null;
  paidRevenue: number;
  achievement: number | null;
  talkSeconds: number | null;
  presentDays: number | null;
  callsPoints: number | null;
  targetPoints: number | null;
  averageDailyHours: number | null;
  percent: number | null;
  exception: boolean;
  missing: Missing[];
}

interface Group { key: string; nameAr: string; nameEn: string; target: number; paidRevenue: number; achievement: number | null }

interface SalesBoard {
  month: string;
  range: { from: string; to: string; complete: boolean };
  fetchedAt: string;
  stale: boolean;
  attendanceConnected: boolean;
  canEditRoles: boolean;
  selfOnly: boolean;
  rules: { dailyCallHours: number; callsWeight: number; targetWeight: number; fullScoreAt: number };
  department: { target: number | null; paidRevenue: number; achievement: number | null } | null;
  units: Array<Group & { teams: Group[] }>;
  rows: SalesRow[];
  summary: { people: number; scored: number; average: number | null; fullByException: number; needsData: number };
  unresolved: Array<{ employeeId: string; name: string }>;
}

const ROLE_LABEL: Record<Role, [string, string]> = {
  rep: ['سيلز', 'Salesperson'],
  leader: ['تيم ليدر', 'Team leader'],
  supervisor: ['سوبرفايزر', 'Supervisor'],
  admin: ['أدمن مبيعات', 'Sales admin'],
};

const ROLE_TONE: Record<Role, Tone> = { rep: 'neutral', leader: 'info', supervisor: 'info', admin: 'warning' };

const MISSING_LABEL: Record<Missing, [string, string]> = {
  no_target: ['مفيش تارجت منشور', 'No published target'],
  no_calls_data: ['مفيش بيانات مكالمات', 'No call data'],
  no_attendance: ['مفيش أيام بصمة', 'No fingerprint days'],
  no_employee_code: ['مش مربوط بكود موظف', 'No employee code'],
  no_team: ['التيم مش موجود في خطة الشهر', 'Team not in this month’s plan'],
  no_unit: ['الوحدة مش موجودة في خطة الشهر', 'Unit not in this month’s plan'],
};

function kpiTone(value: number | null): Tone {
  if (value === null) return 'neutral';
  if (value >= 100) return 'success';
  if (value >= 70) return 'info';
  if (value >= 50) return 'warning';
  return 'critical';
}

function KpiValue({ row }: { row: SalesRow }) {
  const { t, lang } = useHRText();
  if (row.percent === null) return <Badge tone="warning">{t('ناقص بيانات', 'Needs data')}</Badge>;
  const tone = kpiTone(row.percent);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cx('font-extrabold tabular-nums', tone === 'critical' ? 'text-danger-700' : tone === 'warning' ? 'text-warning-700' : tone === 'success' ? 'text-success-700' : 'text-ink')}>{pct(row.percent, lang, 1)}</span>
      {row.exception && <BadgeCheck size={15} className="text-success-600" aria-label={t('قاعدة الـ 80%', 'The 80% rule')} />}
    </span>
  );
}

/** A thin bar for "x of 50 points". */
function Half({ points, of }: { points: number | null; of: number }) {
  const { lang } = useHRText();
  if (points === null) return <span className="text-ink-faint">—</span>;
  return (
    <span className="flex min-w-[88px] flex-col gap-1">
      <span className="text-[12.5px] font-semibold tabular-nums text-ink">{num(points, lang, 1)} <span className="text-ink-faint">/ {num(of, lang)}</span></span>
      <span className="h-1.5 w-full overflow-hidden rounded-full bg-[#EEEEEE]" aria-hidden="true">
        <span className="block h-full rounded-full bg-brand-500" style={{ width: `${Math.min(100, (points / of) * 100)}%` }} />
      </span>
    </span>
  );
}

function groupName(board: SalesBoard, row: SalesRow, pick: (value: { ar: string; en: string }) => string) {
  const unit = board.units.find((entry) => entry.key === row.unit);
  const team = unit?.teams.find((entry) => entry.key === row.team) ?? board.units.flatMap((entry) => entry.teams).find((entry) => entry.key === row.team);
  return [team ? pick({ ar: team.nameAr, en: team.nameEn }) : null, unit ? pick({ ar: unit.nameAr, en: unit.nameEn }) : null].filter(Boolean).join(' · ');
}

function RoleEditor({ board, row, onSaved }: { board: SalesBoard; row: SalesRow; onSaved: () => void }) {
  const { t, lang, pick } = useHRText();
  const { push } = useToast();
  const [role, setRole] = useState<Role | 'none'>(row.role);
  const [team, setTeam] = useState(row.team ?? board.units[0]?.teams[0]?.key ?? '');
  const [unit, setUnit] = useState(row.unit ?? board.units[0]?.key ?? '');
  const [saving, setSaving] = useState(false);
  if (!row.code) return null;

  const save = async (value: Record<string, unknown> | null) => {
    setSaving(true);
    try {
      await hrMutate('put', `/kpi/sales/roles/${encodeURIComponent(row.code!)}`, value ?? { role: null }, '/kpi/sales');
      push(t('اتحفظ الدور.', 'Role saved.'));
      onSaved();
    } catch (error) {
      push(errorMessage(error, lang), 'bad');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-2xl border border-[#EEEEEE] bg-[#F5F5F5] p-4">
      <p className="text-[12.5px] font-bold text-ink">{t('دوره في KPI المبيعات', 'Role in the sales KPI')}</p>
      <select className="field !py-2" value={role} onChange={(event) => setRole(event.target.value as Role | 'none')} aria-label={t('الدور', 'Role')}>
        {(Object.keys(ROLE_LABEL) as Role[]).map((id) => <option key={id} value={id}>{t(...ROLE_LABEL[id])}</option>)}
        <option value="none">{t('خارج KPI المبيعات', 'Not in the sales KPI')}</option>
      </select>
      {role === 'leader' && (
        <select className="field !py-2" value={team} onChange={(event) => setTeam(event.target.value)} aria-label={t('التيم', 'Team')}>
          {board.units.flatMap((entry) => entry.teams).map((entry) => <option key={entry.key} value={entry.key}>{pick({ ar: entry.nameAr, en: entry.nameEn })}</option>)}
        </select>
      )}
      {role === 'supervisor' && (
        <select className="field !py-2" value={unit} onChange={(event) => setUnit(event.target.value)} aria-label={t('الوحدة', 'Unit')}>
          {board.units.map((entry) => <option key={entry.key} value={entry.key}>{pick({ ar: entry.nameAr, en: entry.nameEn })}</option>)}
        </select>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" disabled={saving} onClick={() => save({ role, ...(role === 'leader' ? { team } : {}), ...(role === 'supervisor' ? { unit } : {}), name: row.name })}>
          {saving ? <Spinner /> : t('احفظ', 'Save')}
        </button>
        {row.roleSource === 'settings' && (
          <button type="button" className="btn-ghost" disabled={saving} onClick={() => save(null)}>{t('رجّعه للافتراضي', 'Back to default')}</button>
        )}
      </div>
      <p className="text-[11.5px] leading-5 text-ink-faint">{t('السيلز بيتحدد من خطة التارجت في الهب، والتيم ليدر والسوبرفايزر والأدمن من هنا. الأدمن بيتعرف تلقائي من المسمى الوظيفي «Sales Admin».', 'Salespeople come from the Hub’s target plan; leaders, supervisors and admins are set here. Admins are recognised from the job title “Sales Admin”.')}</p>
    </div>
  );
}

function PersonDrawer({ board, row, onClose, onSaved }: { board: SalesBoard; row: SalesRow; onClose: () => void; onSaved: () => void }) {
  const { t, lang, pick } = useHRText();
  const rules = board.rules;
  const where = groupName(board, row, pick);
  return (
    <Drawer open onClose={onClose} title={row.name} subtitle={[t(...ROLE_LABEL[row.role]), where, row.code ? `#${row.code}` : null].filter(Boolean).join(' · ')}>
      <div className="space-y-5">
        <div className="flex items-center justify-between rounded-2xl bg-brand-50 px-4 py-3">
          <span className="text-[13px] font-semibold text-ink-muted">{t(`KPI ${monthLabel(board.month, 'ar')}`, `${monthLabel(board.month, 'en')} KPI`)}</span>
          <span className="text-[26px]"><KpiValue row={row} /></span>
        </div>
        {row.exception && (
          <p className="rounded-2xl bg-success-50 px-4 py-3 text-[12.5px] leading-6 text-success-800">
            {row.role === 'rep'
              ? t(`حقق ${pct(row.achievement, 'ar', 1)} من التارجت — من ${rules.fullScoreAt}% فما فوق بياخد 100% من الـ KPI.`, `Reached ${pct(row.achievement, 'en', 1)} of target — ${rules.fullScoreAt}% or more is 100% of the KPI.`)
              : t(`المجموعة حققت ${pct(row.achievement, 'ar', 1)} — من ${rules.fullScoreAt}% فما فوق بياخد 100%.`, `The group reached ${pct(row.achievement, 'en', 1)} — ${rules.fullScoreAt}% or more is 100%.`)}
          </p>
        )}
        {row.role === 'rep' ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="flex items-center gap-2 text-[13px] font-bold text-ink"><PhoneCall size={14} aria-hidden="true" />{t(`المكالمات — ${rules.callsWeight}%`, `Calls — ${rules.callsWeight}%`)}</p>
              <KeyValue label={t('وقت الكلام في الفترة', 'Talk time in the period')} value={row.talkSeconds === null ? '—' : t(`${num(row.talkSeconds / 3600, 'ar', 1)} ساعة`, `${num(row.talkSeconds / 3600, 'en', 1)} h`)} />
              <KeyValue label={t('أيام الحضور (البصمة)', 'Days at work (fingerprint)')} value={num(row.presentDays, lang)} />
              <KeyValue label={t('متوسط اليوم', 'Daily average')} value={row.averageDailyHours === null ? '—' : t(`${num(row.averageDailyHours, 'ar', 2)} من ${rules.dailyCallHours} ساعة`, `${num(row.averageDailyHours, 'en', 2)} of ${rules.dailyCallHours} h`)} />
              <Half points={row.callsPoints} of={rules.callsWeight} />
            </div>
            <div className="space-y-2">
              <p className="flex items-center gap-2 text-[13px] font-bold text-ink"><Target size={14} aria-hidden="true" />{t(`التارجت — ${rules.targetWeight}%`, `Target — ${rules.targetWeight}%`)}</p>
              <KeyValue label={t('التارجت', 'Target')} value={money(row.target, lang, 'USD')} />
              <KeyValue label={t('التحصيل المدفوع', 'Paid collections')} value={money(row.paidRevenue, lang, 'USD')} />
              <KeyValue label={t('نسبة التحقيق', 'Achievement')} value={pct(row.achievement, lang, 1)} />
              <Half points={row.targetPoints} of={rules.targetWeight} />
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-[13px] font-bold text-ink">{row.role === 'admin' ? t('تحقيق القسم كله (من غير استثناء)', 'Whole department’s achievement (no exception)') : row.role === 'leader' ? t('تحقيق التيم', 'Team achievement') : t('تحقيق الوحدة', 'Unit achievement')}</p>
            <KeyValue label={t('التارجت', 'Target')} value={money(row.target, lang, 'USD')} />
            <KeyValue label={t('التحصيل المدفوع', 'Paid collections')} value={money(row.paidRevenue, lang, 'USD')} />
            <KeyValue label={t('نسبة التحقيق', 'Achievement')} value={pct(row.achievement, lang, 1)} />
          </div>
        )}
        {row.missing.length > 0 && (
          <div className="space-y-1.5 rounded-2xl bg-warning-50 px-4 py-3 text-[12.5px] text-warning-800">
            {row.missing.map((reason) => <p key={reason} className="flex items-center gap-2"><AlertTriangle size={13} aria-hidden="true" />{t(...MISSING_LABEL[reason])}</p>)}
          </div>
        )}
        {board.canEditRoles && <RoleEditor key={`${row.code}-${row.role}`} board={board} row={row} onSaved={onSaved} />}
      </div>
    </Drawer>
  );
}

export function SalesKpi({ month }: { month: string }) {
  const { t, lang, pick } = useHRText();
  const { data, error, loading, reload } = useHRQuery<SalesBoard>(`/kpi/sales?month=${month}`);
  const [roleFilter, setRoleFilter] = useState<Role | 'all' | 'missing'>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = normaliseSearch(q);
    return data.rows
      .filter((row) => roleFilter === 'all' || (roleFilter === 'missing' ? row.percent === null : row.role === roleFilter))
      .filter((row) => !needle || normaliseSearch(`${row.code ?? ''} ${row.name} ${row.title}`).includes(needle))
      .map((row) => ({ ...row, id: `${row.role}:${row.code ?? row.employeeId}` }));
  }, [data, roleFilter, q]);

  if (error && !data) return <ErrorBlock error={error} onRetry={reload} />;
  if (loading && !data) return <PageSkeleton rows={2} />;
  if (!data) return null;

  const rules = data.rules;
  const selected = open ? data.rows.find((row) => `${row.role}:${row.code ?? row.employeeId}` === open) ?? null : null;
  const counts = Object.fromEntries((['rep', 'leader', 'supervisor', 'admin'] as Role[]).map((role) => [role, data.rows.filter((row) => row.role === role).length]));

  const columns: Array<Column<SalesRow & { id: string }>> = [
    {
      key: 'name',
      header: t('الموظف', 'Employee'),
      sort: (row) => row.name,
      cell: (row) => (
        <span className="min-w-0">
          <span className="hr-bidi block truncate font-semibold text-ink">{row.name}</span>
          <span className="block truncate text-[11.5px] text-[#727272]">{[groupName(data, row, pick), row.code ? `#${row.code}` : null].filter(Boolean).join(' · ') || row.title}</span>
        </span>
      ),
    },
    { key: 'role', header: t('الدور', 'Role'), sort: (row) => row.role, cell: (row) => <Badge tone={ROLE_TONE[row.role]}>{t(...ROLE_LABEL[row.role])}</Badge> },
    { key: 'achievement', header: t('تحقيق التارجت', 'Target achieved'), sort: (row) => row.achievement, cell: (row) => <span className="tabular-nums">{pct(row.achievement, lang, 1)}</span> },
    { key: 'hours', header: t('ساعات/يوم', 'Hours/day'), sort: (row) => row.averageDailyHours, hideOnCard: true, cell: (row) => (row.role === 'rep' ? <span className="tabular-nums">{num(row.averageDailyHours, lang, 2)}</span> : <span className="text-ink-faint">—</span>) },
    { key: 'calls', header: t(`المكالمات /${rules.callsWeight}`, `Calls /${rules.callsWeight}`), sort: (row) => row.callsPoints, hideOnCard: true, cell: (row) => (row.role === 'rep' ? <Half points={row.callsPoints} of={rules.callsWeight} /> : <span className="text-ink-faint">—</span>) },
    { key: 'target', header: t(`التارجت /${rules.targetWeight}`, `Target /${rules.targetWeight}`), sort: (row) => row.targetPoints, hideOnCard: true, cell: (row) => (row.role === 'rep' ? <Half points={row.targetPoints} of={rules.targetWeight} /> : <span className="text-ink-faint">—</span>) },
    { key: 'kpi', header: 'KPI', sort: (row) => row.percent, align: 'end', cell: (row) => <KpiValue row={row} /> },
  ];

  const chips: Array<[Role | 'all' | 'missing', string, number]> = [
    ['all', t('الكل', 'All'), data.rows.length],
    ['rep', t('سيلز', 'Sales'), counts.rep],
    ['leader', t('تيم ليدر', 'Leaders'), counts.leader],
    ['supervisor', t('سوبرفايزر', 'Supervisors'), counts.supervisor],
    ['admin', t('أدمن', 'Admins'), counts.admin],
    ['missing', t('ناقص بيانات', 'Needs data'), data.summary.needsData],
  ];

  return (
    <div className="space-y-5">
      <Card className="!py-3">
        <p className="text-[12.5px] leading-6 text-ink-muted">
          {t(
            `السيلز: ${rules.callsWeight}% مكالمات (${rules.dailyCallHours} ساعة كلام في اليوم، متوسط أيام البصمة) + ${rules.targetWeight}% تارجت (التحصيل ÷ التارجت). من ${rules.fullScoreAt}% تارجت فما فوق = 100%. التيم ليدر والسوبرفايزر على تحقيق تيمهم/وحدتهم بنفس الاستثناء، والأدمن على تحقيق القسم كله من غير استثناء.`,
            `Salespeople: ${rules.callsWeight}% calls (${rules.dailyCallHours} h of talk a day, averaged over fingerprint days) + ${rules.targetWeight}% target (collections ÷ quota). ${rules.fullScoreAt}% of target or more = 100%. Leaders and supervisors take their team’s / unit’s achievement with the same rule; admins take the whole department’s, with no exception.`
          )}
        </p>
      </Card>

      {!data.selfOnly && data.department && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Metric icon={Target} label={t('تحقيق القسم', 'Department achieved')} value={pct(data.department.achievement, lang, 1)} hint={`${money(data.department.paidRevenue, lang, 'USD')} / ${money(data.department.target, lang, 'USD')}`} tone={kpiTone(data.department.achievement)} />
          <Metric icon={Gauge} label={t('متوسط الـ KPI', 'Average KPI')} value={pct(data.summary.average, lang, 1)} hint={t(`${num(data.summary.scored, 'ar')} من ${num(data.summary.people, 'ar')}`, `${num(data.summary.scored, 'en')} of ${num(data.summary.people, 'en')}`)} tone={kpiTone(data.summary.average)} />
          <Metric icon={BadgeCheck} label={t(`100% بقاعدة الـ ${rules.fullScoreAt}%`, `100% by the ${rules.fullScoreAt}% rule`)} value={num(data.summary.fullByException, lang)} tone={data.summary.fullByException ? 'success' : 'neutral'} />
          <Metric icon={AlertTriangle} label={t('ناقص بيانات', 'Needs data')} value={num(data.summary.needsData, lang)} tone={data.summary.needsData ? 'warning' : 'neutral'} onClick={() => setRoleFilter(roleFilter === 'missing' ? 'all' : 'missing')} />
        </div>
      )}

      {!data.selfOnly && data.units.length > 0 && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {data.units.map((unit) => (
            <Card key={unit.key}>
              <SectionTitle title={pick({ ar: unit.nameAr, en: unit.nameEn })} hint={`${money(unit.paidRevenue, lang, 'USD')} / ${money(unit.target, lang, 'USD')}`} action={<span className="text-[15px] font-extrabold tabular-nums text-ink">{pct(unit.achievement, lang, 1)}</span>} />
              <ul className="space-y-2.5">
                {unit.teams.map((team) => (
                  <li key={team.key} className="space-y-1">
                    <div className="flex items-center justify-between gap-3 text-[12.5px]">
                      <span className="flex min-w-0 items-center gap-2 truncate font-semibold text-ink"><Users size={13} className="shrink-0 text-ink-faint" aria-hidden="true" />{pick({ ar: team.nameAr, en: team.nameEn })}</span>
                      <span className="shrink-0 tabular-nums text-ink-muted">{pct(team.achievement, lang, 1)}</span>
                    </div>
                    <span className="block h-1.5 overflow-hidden rounded-full bg-[#EEEEEE]" aria-hidden="true">
                      <span className={cx('block h-full rounded-full', (team.achievement ?? 0) >= rules.fullScoreAt ? 'bg-success-500' : 'bg-brand-500')} style={{ width: `${Math.min(100, team.achievement ?? 0)}%` }} />
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('الدور', 'Role')}>
          {chips.map(([id, label, count]) => (
            <button key={id} type="button" aria-pressed={roleFilter === id} onClick={() => setRoleFilter(id)} className={cx('rounded-full px-3 py-1.5 text-[12.5px] font-semibold', roleFilter === id ? 'bg-brand-500 text-white' : 'bg-white text-[#727272] ring-1 ring-[#EEEEEE] hover:bg-[#F5F5F5]')}>
              {label} <span className="tabular-nums opacity-75">{num(count, lang)}</span>
            </button>
          ))}
        </div>
        <div className="relative lg:w-64">
          <Search size={15} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
          <input className="field !py-2 ps-9" value={q} onChange={(event) => setQ(event.target.value)} placeholder={t('الاسم أو الكود…', 'Name or code…')} aria-label={t('بحث', 'Search')} />
        </div>
      </div>

      <DataTable
        rows={rows}
        columns={columns}
        onRowClick={(row) => setOpen(row.id)}
        initialSort={null}
        caption={t('KPI المبيعات', 'Sales KPI')}
        empty={<EmptyBlock icon={<Gauge size={24} />} title={data.selfOnly ? t('مش لاقيين ليك صف في KPI المبيعات الشهر ده', 'You have no row in this month’s sales KPI') : t('مفيش حد مطابق', 'Nobody matches')} />}
      />

      <div className="space-y-1 text-[11.5px] leading-5 text-ink-faint">
        <p>
          {t(`الفترة ${data.range.from} → ${data.range.to}${data.range.complete ? '' : ' (الشهر لسه شغال — الأرقام لحد النهارده)'} · من Insights Hub والبصمة · آخر تحديث ${dateTime(data.fetchedAt, 'ar')}`, `Period ${data.range.from} → ${data.range.to}${data.range.complete ? '' : ' (month still running — figures to date)'} · from Insights Hub and the fingerprint devices · updated ${dateTime(data.fetchedAt, 'en')}`)}
          {data.stale && t(' · آخر نسخة سليمة (الهب مش بيرد دلوقتي)', ' · last good copy (the Hub is not answering right now)')}
        </p>
        {!data.attendanceConnected && <p className="text-warning-700">{t('خدمة البصمة مش متصلة، فنص المكالمات مش محسوب.', 'The fingerprint service is not connected, so the calls half cannot be worked out.')}</p>}
        {data.unresolved.length > 0 && <p className="text-warning-700">{t(`مش مربوطين بكود موظف: ${data.unresolved.map((entry) => entry.name).join('، ')}`, `Not matched to an employee code: ${data.unresolved.map((entry) => entry.name).join(', ')}`)}</p>}
      </div>

      {selected && <PersonDrawer board={data} row={selected} onClose={() => setOpen(null)} onSaved={() => { invalidateHR('/kpi/sales'); void reload(); }} />}
    </div>
  );
}

export default SalesKpi;
