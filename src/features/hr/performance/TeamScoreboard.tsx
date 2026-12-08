/**
 * A team's monthly scoreboards (server/teamScoreboards.js, rules in
 * shared/teamScoreboards.js) — Quality first. The team and its manager come
 * from Odoo; the manager opens each person's month and builds the KPI items
 * himself: name, details, weight, target, actual and score.
 */

import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ClipboardList, Copy, Gauge, Lock, Plus, RotateCcw, Trash2, UserCheck, Users } from 'lucide-react';
import { scoreTeamScoreboard, suggestedItemScore } from '@shared/teamScoreboards';
import { api, errorMessage } from '../../../lib/api';
import { cx } from '../../../lib/utils';
import { Spinner, useToast } from '../../../components/ui';
import { hrMutate, invalidateHR, useHRQuery } from '../api';
import { dateTime, monthLabel, num, pct, useHRText } from '../format';
import { Drawer } from '../ui/Drawer';
import { Badge, Card, Metric, PersonAvatar } from '../ui/primitives';
import { EmptyBlock, ErrorBlock, PageSkeleton } from '../ui/states';
import type { Tone } from '../ui/tones';

type Direction = 'higher' | 'lower';

interface Item {
  id: string;
  title: string;
  details: string;
  weight: number | string;
  target: string;
  actual: string;
  direction: Direction;
  score: number | string | null;
}

interface Rating { id: string; ar: string; en: string; color: string }

interface Scoreboard {
  id: string;
  month: string;
  status: 'draft' | 'final';
  summary: string;
  updatedAt: string;
  updatedByName: string;
  finalizedAt: string | null;
  items: Array<Item & { suggested: number | null; effective: number | null; source: 'manual' | 'auto' | null }>;
  percent: number | null;
  rating: Rating | null;
  weightTotal: number;
  answered: number;
  total: number;
  complete: boolean;
}

interface Person { odooId: number; code: string | null; nameArabic: string; nameEnglish: string; title: string; photoUrl: string | null; email: string }

interface Member {
  person: Person;
  scoreboard: Scoreboard | null;
  startFrom: { month: string; items: Item[] } | null;
  history: Array<{ month: string; status: 'draft' | 'final'; percent: number | null }>;
}

interface TeamData {
  team: { id: string; ar: string; en: string };
  month: string;
  canEdit: boolean;
  viewerRole: 'hr' | 'manager' | 'above' | null;
  manager: Person | null;
  members: Member[];
  summary: { people: number; started: number; final: number; average: number | null };
}

export interface PerformanceTeam { id: string; ar: string; en: string; canEdit: boolean; members: number; connected: boolean }

const teamPath = (teamId: string, month: string) => `/kpi/teams/${encodeURIComponent(teamId)}?month=${month}`;
const memberPath = (teamId: string, odooId: number, month: string) => `/kpi/teams/${encodeURIComponent(teamId)}/members/${odooId}/${month}`;

function tone(percent: number | null | undefined): Tone {
  if (percent === null || percent === undefined) return 'neutral';
  if (percent >= 90) return 'success';
  if (percent >= 70) return 'info';
  if (percent >= 60) return 'warning';
  return 'critical';
}

function RatingValue({ percent, rating, large = false }: { percent: number | null; rating: Rating | null; large?: boolean }) {
  const { lang, pick } = useHRText();
  if (percent === null) return <span className="text-ink-faint">—</span>;
  return (
    <span className="inline-flex items-baseline gap-2">
      <span className={cx('font-extrabold tabular-nums', large ? 'text-[28px]' : 'text-[15px]')} style={{ color: rating?.color }}>{pct(percent, lang, 1)}</span>
      {rating && <span className="text-[12px] font-semibold" style={{ color: rating.color }}>{pick(rating)}</span>}
    </span>
  );
}

const personName = (person: Person, pick: (value: { ar: string; en: string }) => string) => pick({ ar: person.nameArabic || person.nameEnglish, en: person.nameEnglish || person.nameArabic });

let counter = 0;
const newItem = (): Item => ({ id: `i${Date.now().toString(36)}${(counter += 1)}`, title: '', details: '', weight: '', target: '', actual: '', direction: 'higher', score: '' });
const asItems = (items: Item[]): Item[] => items.map((item) => ({ ...item, weight: item.weight ?? '', score: item.score ?? '', direction: item.direction === 'lower' ? 'lower' : 'higher' }));

function ItemEditor({ item, index, count, editable, onChange, onRemove, onMove }: {
  item: Item;
  index: number;
  count: number;
  editable: boolean;
  onChange: (patch: Partial<Item>) => void;
  onRemove: () => void;
  onMove: (step: -1 | 1) => void;
}) {
  const { t, lang } = useHRText();
  const suggested = suggestedItemScore(item);
  const id = (field: string) => `team-item-${item.id}-${field}`;
  return (
    <li className="space-y-3 rounded-2xl border border-[#EEEEEE] bg-white p-4">
      <div className="flex items-start gap-2">
        <span className="mt-2 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-50 text-[12px] font-bold text-brand-700">{num(index + 1, lang)}</span>
        <div className="min-w-0 flex-1">
          <label htmlFor={id('title')} className="sr-only">{t('اسم البند', 'Item name')}</label>
          <input id={id('title')} className="field !py-2 font-semibold" disabled={!editable} value={item.title} maxLength={160} onChange={(event) => onChange({ title: event.target.value })} placeholder={t('اسم البند — مثلاً: عدد الكورسات اللي اتراجعت', 'Item name — e.g. courses reviewed')} />
        </div>
        {editable && (
          <div className="flex shrink-0 items-center gap-0.5">
            <button type="button" className="rounded-lg p-1.5 text-ink-faint hover:bg-[#F5F5F5] disabled:opacity-30" disabled={index === 0} onClick={() => onMove(-1)} aria-label={t('لفوق', 'Move up')}><ArrowUp size={15} /></button>
            <button type="button" className="rounded-lg p-1.5 text-ink-faint hover:bg-[#F5F5F5] disabled:opacity-30" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={t('لتحت', 'Move down')}><ArrowDown size={15} /></button>
            <button type="button" className="rounded-lg p-1.5 text-danger-600 hover:bg-danger-50" onClick={onRemove} aria-label={t('احذف البند', 'Remove item')}><Trash2 size={15} /></button>
          </div>
        )}
      </div>
      <label className="block">
        <span className="label">{t('التفاصيل / الشرط', 'Details / condition')}</span>
        <textarea className="field min-h-[64px] !text-[13px]" disabled={!editable} value={item.details} maxLength={2000} onChange={(event) => onChange({ details: event.target.value })} placeholder={t('إزاي بيتقاس، الشرط، المصدر…', 'How it is measured, the condition, the source…')} />
      </label>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="block min-w-0">
          <span className="label">{t('الوزن %', 'Weight %')}</span>
          <input className="field !py-2 text-center tabular-nums" type="number" min={0} max={100} step="any" inputMode="decimal" disabled={!editable} value={item.weight} onChange={(event) => onChange({ weight: event.target.value })} />
        </label>
        <label className="block min-w-0">
          <span className="label">{t('التارجت', 'Target')}</span>
          <input className="field !py-2 text-center" disabled={!editable} value={item.target} maxLength={120} onChange={(event) => onChange({ target: event.target.value })} />
        </label>
        <label className="block min-w-0">
          <span className="label">{t('الفعلي (Actual)', 'Actual')}</span>
          <input className="field !py-2 text-center" disabled={!editable} value={item.actual} maxLength={120} onChange={(event) => onChange({ actual: event.target.value })} />
        </label>
        <label className="block min-w-0">
          <span className="label">{t('السكور %', 'Score %')}</span>
          <input
            className="field !py-2 text-center font-bold tabular-nums"
            type="number"
            min={0}
            max={100}
            step="any"
            inputMode="decimal"
            disabled={!editable}
            value={item.score ?? ''}
            onChange={(event) => onChange({ score: event.target.value })}
            placeholder={suggested === null ? '—' : String(suggested)}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-faint">
        <label className="flex items-center gap-2">
          <span>{t('الأفضل:', 'Better is:')}</span>
          <select className="field !w-auto !py-1 !text-[12px]" disabled={!editable} value={item.direction} onChange={(event) => onChange({ direction: event.target.value as Direction })}>
            <option value="higher">{t('أعلى (زي عدد المراجعات)', 'Higher (e.g. reviews done)')}</option>
            <option value="lower">{t('أقل (زي عدد الأخطاء)', 'Lower (e.g. errors)')}</option>
          </select>
        </label>
        {(item.score === '' || item.score === null) && suggested !== null && (
          <span>{t(`سكور تلقائي من الفعلي ÷ التارجت: ${num(suggested, 'ar', 1)}%`, `Automatic score from actual ÷ target: ${num(suggested, 'en', 1)}%`)}</span>
        )}
      </div>
    </li>
  );
}

function ScoreboardDrawer({ data, member, onClose }: { data: TeamData; member: Member; onClose: () => void }) {
  const { t, lang, pick } = useHRText();
  const { push } = useToast();
  const board = member.scoreboard;
  const [items, setItems] = useState<Item[]>(() => asItems(board?.items ?? []));
  const [summary, setSummary] = useState(board?.summary ?? '');
  const [busy, setBusy] = useState<null | 'save' | 'final' | 'reopen' | 'delete'>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    setItems(asItems(member.scoreboard?.items ?? []));
    setSummary(member.scoreboard?.summary ?? '');
    setDirty(false);
  }, [member.scoreboard?.updatedAt, member.scoreboard]);

  const final = board?.status === 'final';
  const editable = data.canEdit && !final;
  const live = useMemo(() => scoreTeamScoreboard({
    items: items.map((item) => ({
      ...item,
      weight: Number(item.weight) || 0,
      score: item.score === '' || item.score === null ? null : Number(item.score),
    })),
  }) as unknown as Pick<Scoreboard, 'percent' | 'rating' | 'weightTotal' | 'answered' | 'total' | 'complete'>, [items]);
  const name = personName(member.person, pick);
  const path = memberPath(data.team.id, member.person.odooId, data.month);
  const refresh = () => invalidateHR(`/kpi/teams/${data.team.id}`);

  const edit = (next: Item[]) => {
    setItems(next);
    setDirty(true);
  };
  const save = async (): Promise<boolean> => {
    setBusy('save');
    try {
      await hrMutate('put', path, {
        items: items.map((item) => ({ ...item, score: item.score === '' ? null : item.score })),
        summary,
        expectedUpdatedAt: board?.updatedAt,
      }, `/kpi/teams/${data.team.id}`);
      setDirty(false);
      push(t('اتحفظ السكور بورد.', 'Scoreboard saved.'));
      return true;
    } catch (failure) {
      push(errorMessage(failure, lang), 'bad');
      return false;
    } finally {
      setBusy(null);
    }
  };
  const status = async (next: 'final' | 'draft') => {
    if (next === 'final' && dirty && !(await save())) return;
    setBusy(next === 'final' ? 'final' : 'reopen');
    try {
      await hrMutate('post', `${path}/status`, { status: next }, `/kpi/teams/${data.team.id}`);
      push(next === 'final' ? t('اتعتمد السكور بورد.', 'Scoreboard finalised.') : t('اتفتح للتعديل.', 'Reopened for editing.'));
    } catch (failure) {
      push(errorMessage(failure, lang), 'bad');
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    if (!window.confirm(t(`تمسح سكور بورد ${monthLabel(data.month, 'ar')} لـ ${name}؟`, `Delete ${name}'s ${monthLabel(data.month, 'en')} scoreboard?`))) return;
    setBusy('delete');
    try {
      await api.delete(path);
      refresh();
      push(t('اتمسح.', 'Deleted.'));
      onClose();
    } catch (failure) {
      push(errorMessage(failure, lang), 'bad');
    } finally {
      setBusy(null);
    }
  };

  const weightOff = items.length > 0 && Math.abs(live.weightTotal - 100) >= 0.01;
  const footer = data.canEdit ? (
    final ? (
      <button type="button" className="btn-ghost" disabled={Boolean(busy)} onClick={() => void status('draft')}>{busy === 'reopen' ? <Spinner size={16} /> : <RotateCcw size={16} />}{t('افتحه للتعديل', 'Reopen to edit')}</button>
    ) : (
      <>
        {board && <button type="button" className="btn-ghost me-auto text-danger-700" disabled={Boolean(busy)} onClick={() => void remove()}>{busy === 'delete' ? <Spinner size={16} /> : <Trash2 size={16} />}{t('امسح', 'Delete')}</button>}
        <button type="button" className="btn-ghost" disabled={Boolean(busy) || (!dirty && Boolean(board)) || !items.length} onClick={() => void save()}>{busy === 'save' ? <Spinner size={16} /> : null}{t('احفظ', 'Save')}</button>
        <button type="button" className="btn-primary" disabled={Boolean(busy) || !live.complete} onClick={() => void status('final')} title={live.complete ? undefined : t('كل بند محتاج سكور، والأوزان مجموعها 100%', 'Every item needs a score and the weights must total 100%')}>{busy === 'final' ? <Spinner size={16} /> : <Check size={16} />}{t('اعتماد', 'Finalise')}</button>
      </>
    )
  ) : <button type="button" className="btn-ghost" onClick={onClose}>{t('إغلاق', 'Close')}</button>;

  return (
    <Drawer open onClose={onClose} width={720} title={name} subtitle={[member.person.title, member.person.code ? `#${member.person.code}` : null, monthLabel(data.month, lang)].filter(Boolean).join(' · ')} footer={footer}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-brand-50 px-4 py-3">
          <div>
            <p className="text-[12.5px] font-semibold text-ink-muted">{t(`سكور ${monthLabel(data.month, 'ar')}`, `${monthLabel(data.month, 'en')} score`)}</p>
            <RatingValue percent={live.percent} rating={live.rating} large />
          </div>
          <div className="space-y-1 text-end text-[12px] text-ink-muted">
            <p>{t(`${num(live.answered, 'ar')} من ${num(live.total, 'ar')} بند متقيّم`, `${num(live.answered, 'en')} of ${num(live.total, 'en')} items scored`)}</p>
            <p className={cx(weightOff && 'font-semibold text-warning-700')}>{t(`مجموع الأوزان ${num(live.weightTotal, 'ar', 2)}%`, `Weights total ${num(live.weightTotal, 'en', 2)}%`)}{weightOff ? t(' — لازم 100%', ' — must be 100%') : ''}</p>
            {board && <Badge tone={final ? 'success' : 'warning'}>{final ? t('معتمد', 'Final') : t('مسودة', 'Draft')}</Badge>}
          </div>
        </div>

        {final && (
          <p className="flex items-center gap-2 rounded-xl bg-[#F5F5F5] px-3 py-2.5 text-[12.5px] text-[#727272]">
            <Lock size={14} aria-hidden="true" />
            {t(`معتمد ${board?.finalizedAt ? dateTime(board.finalizedAt, 'ar') : ''} — افتحه للتعديل لو محتاج تغيّر حاجة.`, `Final ${board?.finalizedAt ? dateTime(board.finalizedAt, 'en') : ''} — reopen it to change anything.`)}
          </p>
        )}
        {!data.canEdit && <p className="rounded-xl bg-[#F5F5F5] px-3 py-2.5 text-[12.5px] text-[#727272]">{t('للعرض بس — مدير الفريق هو اللي بيملا السكور بورد.', 'Read only — the team manager fills the scoreboard.')}</p>}

        {editable && !board && !items.length && member.startFrom && (
          <button type="button" className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-brand-300 bg-white px-4 py-3 text-start hover:bg-brand-50" onClick={() => edit(asItems(member.startFrom!.items))}>
            <Copy size={18} className="shrink-0 text-brand-600" aria-hidden="true" />
            <span>
              <span className="block text-[13px] font-bold text-ink">{t(`ابدأ ببنود ${monthLabel(member.startFrom.month, 'ar')}`, `Start from ${monthLabel(member.startFrom.month, 'en')}'s items`)}</span>
              <span className="block text-[12px] text-ink-muted">{t(`${num(member.startFrom.items.length, 'ar')} بند بنفس الأوزان والتارجت — الفعلي والسكور فاضيين`, `${num(member.startFrom.items.length, 'en')} items with the same weights and targets — actual and score left blank`)}</span>
            </span>
          </button>
        )}

        {items.length ? (
          <ol className="space-y-3">
            {items.map((item, index) => (
              <ItemEditor
                key={item.id}
                item={item}
                index={index}
                count={items.length}
                editable={editable}
                onChange={(patch) => edit(items.map((entry) => (entry.id === item.id ? { ...entry, ...patch } : entry)))}
                onRemove={() => edit(items.filter((entry) => entry.id !== item.id))}
                onMove={(step) => {
                  const next = [...items];
                  const [moved] = next.splice(index, 1);
                  next.splice(index + step, 0, moved);
                  edit(next);
                }}
              />
            ))}
          </ol>
        ) : (
          <EmptyBlock icon={<ClipboardList size={24} />} title={editable ? t('لسه مفيش بنود — ضيف أول بند KPI', 'No items yet — add the first KPI item') : t('مفيش بنود', 'No items')} />
        )}

        {editable && (
          <button type="button" className="btn-ghost w-full justify-center border border-dashed border-[#EEEEEE]" onClick={() => edit([...items, newItem()])} disabled={items.length >= 40}>
            <Plus size={16} />{t('ضيف بند KPI', 'Add KPI item')}
          </button>
        )}

        <label className="block">
          <span className="label">{t('ملاحظات المدير على الشهر', "Manager's notes on the month")}</span>
          <textarea className="field min-h-[84px]" disabled={!editable} value={summary} maxLength={3000} onChange={(event) => { setSummary(event.target.value); setDirty(true); }} />
        </label>

        <p className="text-[11.5px] leading-5 text-ink-faint">
          {t('السكور الكلي = مجموع (الوزن × السكور) ÷ مجموع أوزان البنود المتقيّمة. لو سبت السكور فاضي والتارجت والفعلي أرقام، بيتحسب تلقائي (الفعلي ÷ التارجت، بحد أقصى 100%). البند اللي مالوش سكور مش بيتحسب صفر.', 'Total = Σ (weight × score) ÷ the weight of the scored items. Leave a score blank with numeric target and actual and it is worked out (actual ÷ target, capped at 100%). An unscored item is left out, never counted as zero.')}
          {board?.updatedAt && t(` · آخر تعديل ${dateTime(board.updatedAt, 'ar')}${board.updatedByName ? ` — ${board.updatedByName}` : ''}`, ` · last changed ${dateTime(board.updatedAt, 'en')}${board.updatedByName ? ` — ${board.updatedByName}` : ''}`)}
        </p>
      </div>
    </Drawer>
  );
}

export function TeamScoreboard({ team, month }: { team: PerformanceTeam; month: string }) {
  const { t, lang, pick } = useHRText();
  const { data, error, loading, reload } = useHRQuery<TeamData>(teamPath(team.id, month));
  const [open, setOpen] = useState<number | null>(null);

  if (error && !data) return <ErrorBlock error={error} onRetry={reload} />;
  if (loading && !data) return <PageSkeleton rows={2} />;
  if (!data) return null;
  const selected = open === null ? null : data.members.find((member) => member.person.odooId === open) ?? null;

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          {data.manager ? (
            <div className="flex min-w-0 items-center gap-3 sm:max-w-[50%]">
              <PersonAvatar name={personName(data.manager, pick)} photoUrl={data.manager.photoUrl} size={48} />
              <div className="min-w-0">
                <p className="text-[11.5px] font-semibold text-ink-faint">{t('مدير الفريق (من الأودو)', 'Team manager (from Odoo)')}</p>
                <p className="hr-bidi break-words text-[15px] font-bold text-ink">{personName(data.manager, pick)}</p>
                <p className="hr-bidi truncate text-[12px] text-ink-muted">{data.manager.title}</p>
              </div>
            </div>
          ) : <p className="text-[13px] text-warning-700">{t('مفيش مدير للفريق في الأودو.', 'Odoo has no manager for this team.')}</p>}
          <p className="max-w-md text-[12.5px] leading-6 text-ink-muted">
            {data.canEdit
              ? t('افتح كارت أي حد في الفريق واعمل له سكور بورد الشهر: ضيف بنود الـ KPI اللي تحبها، واملا الوزن والتارجت والفعلي والسكور والتفاصيل.', "Open anyone on the team and build their month: add the KPI items you want and fill in weight, target, actual, score and details.")
              : t('أعضاء الفريق وسكور بورد كل واحد في الشهر ده. مدير الفريق هو اللي بيملاه.', "The team and each person's scoreboard this month. The team manager fills it in.")}
          </p>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Metric icon={Users} label={t('أعضاء الفريق', 'Team members')} value={num(data.summary.people, lang)} />
        <Metric icon={Gauge} label={t('متوسط السكور', 'Average score')} value={pct(data.summary.average, lang, 1)} tone={tone(data.summary.average)} />
        <Metric icon={ClipboardList} label={t('سكور بورد اتعمل', 'Scoreboards started')} value={`${num(data.summary.started, lang)}/${num(data.summary.people, lang)}`} />
        <Metric icon={UserCheck} label={t('معتمد', 'Final')} value={`${num(data.summary.final, lang)}/${num(data.summary.people, lang)}`} tone={data.summary.final && data.summary.final === data.summary.people ? 'success' : 'neutral'} />
      </div>

      {data.members.length ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {data.members.map((member) => {
            const board = member.scoreboard;
            const name = personName(member.person, pick);
            return (
              <button key={member.person.odooId} type="button" onClick={() => setOpen(member.person.odooId)} className="min-w-0 rounded-2xl border border-[#EEEEEE] bg-white p-4 text-start transition hover:border-brand-300 hover:shadow-sm">
                <div className="flex items-center gap-3">
                  <PersonAvatar name={name} photoUrl={member.person.photoUrl} size={44} />
                  <div className="min-w-0 flex-1">
                    <p className="hr-bidi truncate text-[14px] font-bold text-ink">{name}</p>
                    <p className="hr-bidi truncate text-[12px] text-ink-muted">{[member.person.title, member.person.code ? `#${member.person.code}` : null].filter(Boolean).join(' · ')}</p>
                  </div>
                  <div className="shrink-0 text-end">
                    {board ? <RatingValue percent={board.percent} rating={board.rating} /> : <span className="text-[12px] text-ink-faint">{t('لسه', 'Not yet')}</span>}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#F2F5FA] pt-3">
                  {board ? (
                    <span className="flex items-center gap-2 text-[12px] text-ink-muted">
                      <Badge tone={board.status === 'final' ? 'success' : 'warning'}>{board.status === 'final' ? t('معتمد', 'Final') : t('مسودة', 'Draft')}</Badge>
                      {t(`${num(board.total, 'ar')} بند`, `${num(board.total, 'en')} items`)}
                    </span>
                  ) : (
                    <span className="text-[12.5px] font-semibold text-brand-700">{data.canEdit ? t('+ ابدأ سكور بورد الشهر', "+ Start this month's scoreboard") : t('مفيش سكور بورد للشهر ده', 'No scoreboard this month')}</span>
                  )}
                  {member.history.filter((entry) => entry.month !== data.month).length > 0 && (
                    <span className="flex items-center gap-1.5 text-[11px] text-ink-faint">
                      {member.history.filter((entry) => entry.month !== data.month).slice(0, 3).map((entry) => (
                        <span key={entry.month} className="rounded-full bg-[#F5F5F5] px-2 py-0.5 tabular-nums">{monthLabel(entry.month, lang).split(' ')[0]} {pct(entry.percent, lang)}</span>
                      ))}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <EmptyBlock icon={<Users size={24} />} title={t('مفيش حد في الفريق ده في الأودو', 'Nobody is on this team in Odoo')} />
      )}

      <p className="text-[11.5px] leading-5 text-ink-faint">{t('الفريق والمدير من الأودو: أي حد يتنقل للقسم أو يبقى تحت المدير في الأودو بيظهر هنا لوحده.', 'The team and its manager come from Odoo: anyone moved into the department, or under its manager, shows up here on their own.')}</p>

      {selected && <ScoreboardDrawer data={data} member={selected} onClose={() => setOpen(null)} />}
    </div>
  );
}

export default TeamScoreboard;
