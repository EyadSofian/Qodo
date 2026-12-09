/**
 * Qodo Chat — the app's own tabs beside the chat: Holidays, Attendance,
 * Absences and Tasks, plus the task-reminder settings.
 *
 * Standalone only, and only when the chat is linked to a workspace: every
 * call goes to `/api/chat/app/<op>`, which the chat server signs and forwards
 * to the workspace for the person signed in here (server/chat/appLink.js).
 * None of these screens calls the AI, so using them costs no tokens.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BellRing, CalendarDays, CalendarOff, CalendarPlus, ChevronLeft, ChevronRight, Clock3, Fingerprint, ListTodo, Play, Send, UserX } from 'lucide-react';
import { ChatApiError, chatApi } from '../api';
import { useChatContext } from '../context';
import type { ChatLang } from '../i18n';
import { Button, EmptyState, Field, Modal, Pill, Segmented, Spinner, Switch, TextArea, cx, useToast } from './ui';

/* ── words ─────────────────────────────────────────────────────────── */

const WORDS = {
  ar: {
    leave: 'الإجازات',
    attendance: 'الحضور',
    absences: 'الغياب',
    tasks: 'المهام',
    requestLeave: 'طلب إجازة',
    remaining: 'متبقي',
    of: 'من',
    used: 'مستخدم',
    pendingShort: 'معلّق',
    day: 'يوم',
    days: 'أيام',
    noBalances: 'مفيش رصيد مسجّل ليك في Odoo لسه.',
    pending: 'قيد الموافقة',
    approved: 'معتمدة',
    refused: 'مرفوضة',
    cancelled: 'ملغية',
    draft: 'مسودة',
    upcoming: 'القادمة',
    waiting: 'مستنية موافقة',
    past: 'اللي فاتت',
    noRequests: 'مفيش طلبات إجازة السنة دي.',
    onLeaveToday: 'إنت في إجازة النهارده',
    type: 'نوع الإجازة',
    from: 'من',
    to: 'إلى',
    fullDay: 'يوم كامل',
    halfDay: 'نص يوم',
    hours: 'ساعات',
    morning: 'الصبح',
    afternoon: 'بعد الضهر',
    hourFrom: 'من الساعة',
    hourTo: 'لحد الساعة',
    note: 'ملاحظة (اختياري)',
    send: 'ابعت الطلب',
    cancel: 'إلغاء',
    sent: 'اتبعت الطلب — مستني موافقة مديرك',
    notLinkedTitle: 'حسابك مش مربوط بملف في HR',
    notLinkedBody: 'اطلب من الـHR يربطوا ملفك بحسابك (أو يحطّوا إيميل الشركة على ملفك)، وبعدها هتظهر بياناتك هنا.',
    noWorkspaceTitle: 'حسابك مش موجود في Qodo',
    noWorkspaceBody: 'الإيميل اللي داخل بيه هنا مالوش حساب في Qodo. اخرج وادخل بزرار «الدخول بحساب Qodo».',
    unavailable: 'مش قادر أوصل للبيانات دلوقتي',
    retry: 'حاول تاني',
    today: 'النهارده',
    firstIn: 'الحضور',
    lastOut: 'الانصراف',
    worked: 'ساعات الشغل',
    presentDays: 'أيام حضور',
    lateDays: 'أيام تأخير',
    absentDays: 'غياب بدون إذن',
    rate: 'نسبة الحضور',
    avgArrival: 'متوسط الوصول',
    totalHours: 'إجمالي الساعات',
    lateBy: 'متأخر {n} د',
    earlyBy: 'خرج بدري {n} د',
    noDays: 'مفيش أيام مسجّلة في الشهر ده.',
    noFingerprint: 'مفيش سجل بصمة على كودك لسه.',
    absencesTitle: 'غياب بدون إذن',
    lateTitle: 'تأخير',
    missingTitle: 'بصمة ناقصة',
    earlyTitle: 'خروج بدري',
    leaveTitle: 'إجازات معتمدة',
    clean: 'مفيش غياب ولا تأخير الشهر ده 👌',
    minutes: 'د',
    open: 'مفتوحة',
    done: 'خلصت',
    overdue: 'متأخرة',
    dueToday: 'النهارده',
    due: 'لحد {d}',
    noDue: 'من غير ميعاد',
    start: 'ابدأ',
    submit: 'سلّم',
    submitTitle: 'تسليم المهمة',
    submitNote: 'كتبت إيه اللي اتعمل؟',
    submitHint: 'التسليم محتاج وصف للي اتعمل؛ مديرك هيراجعه.',
    inReview: 'في المراجعة',
    returned: 'رجعت للتعديل',
    from_: 'من {name}',
    noOpen: 'مفيش مهام مفتوحة عليك 🎉',
    noDone: 'مفيش مهام خلصت آخر أسبوعين.',
    chatTasks: 'مهام الشات',
    started: 'اتبدأت',
    submitted: 'اتسلّمت للمراجعة',
    reminders: 'تذكير بالمهام',
    remindersOn: 'ابعتلي مهامي المفتوحة',
    remindersHint: 'Qodo Assistant يبعتلك قايمة مهامك في المواعيد دي (لو عندك حاجة مفتوحة). من غير ذكاء اصطناعي، فمش بيكلّف حاجة.',
    times: 'المواعيد (لحد ٤ في اليوم)',
    weekend: 'كمان يومي الجمعة والسبت',
    saved: 'اتحفظ',
    timesMax: 'أقصى حاجة ٤ مواعيد',
    notifications: 'الإشعارات',
    notificationsHint: 'اختار إيه اللي يوصلك عن كل نوع: كله (على الموبايل كمان)، في الجرس بس، أو مقفول.',
    levelAll: 'كله',
    levelBell: 'الجرس بس',
    levelOff: 'مقفول',
    assistantMessages: 'رسايل مساعد',
    errors: {
      leave_overlaps: 'عندك إجازة في نفس الأيام دي بالفعل.',
      leave_too_long: 'الطلب أطول من ٦٠ يوم — كلّم الـHR.',
      leave_out_of_window: 'التاريخ بعيد أوي — اختار تاريخ أقرب.',
      invalid_range: 'تاريخ البداية لازم يكون قبل النهاية.',
      invalid_hours: 'الساعات مش صحيحة.',
      leave_type_not_allowed: 'نوع الإجازة ده مش متاح ليك.',
      leave_half_day_unsupported: 'نص اليوم مش متاح في Odoo عندنا.',
      leave_hours_unsupported: 'الإجازة بالساعات مش متاحة في Odoo عندنا.',
      submission_empty: 'اكتب إيه اللي اتعمل قبل التسليم.',
      forbidden: 'مش مسموحلك تعمل ده على المهمة دي.',
      workspace_unreachable: 'مش قادر أوصل لـQodo دلوقتي.',
    } as Record<string, string>,
  },
  en: {
    leave: 'Leave',
    attendance: 'Attendance',
    absences: 'Absences',
    tasks: 'Tasks',
    requestLeave: 'Request leave',
    remaining: 'left',
    of: 'of',
    used: 'used',
    pendingShort: 'pending',
    day: 'day',
    days: 'days',
    noBalances: 'No leave balance in Odoo yet.',
    pending: 'Pending',
    approved: 'Approved',
    refused: 'Refused',
    cancelled: 'Cancelled',
    draft: 'Draft',
    upcoming: 'Upcoming',
    waiting: 'Waiting for approval',
    past: 'Past',
    noRequests: 'No leave requests this year.',
    onLeaveToday: 'You are on leave today',
    type: 'Leave type',
    from: 'From',
    to: 'To',
    fullDay: 'Full day',
    halfDay: 'Half day',
    hours: 'Hours',
    morning: 'Morning',
    afternoon: 'Afternoon',
    hourFrom: 'From hour',
    hourTo: 'To hour',
    note: 'Note (optional)',
    send: 'Send request',
    cancel: 'Cancel',
    sent: 'Request sent — waiting for your manager',
    notLinkedTitle: 'Your account has no HR file',
    notLinkedBody: 'Ask HR to link your file to your account (or put your company e-mail on it); your data shows here after that.',
    noWorkspaceTitle: 'No Qodo account for this e-mail',
    noWorkspaceBody: 'Sign out and sign in with “Continue with Qodo”.',
    unavailable: 'Could not load this right now',
    retry: 'Retry',
    today: 'Today',
    firstIn: 'In',
    lastOut: 'Out',
    worked: 'Worked',
    presentDays: 'Days present',
    lateDays: 'Days late',
    absentDays: 'Unexcused absences',
    rate: 'Attendance rate',
    avgArrival: 'Average arrival',
    totalHours: 'Total hours',
    lateBy: '{n} min late',
    earlyBy: 'left {n} min early',
    noDays: 'No days recorded this month.',
    noFingerprint: 'No fingerprint record for your code yet.',
    absencesTitle: 'Unexcused absences',
    lateTitle: 'Late',
    missingTitle: 'Missing punch',
    earlyTitle: 'Left early',
    leaveTitle: 'Approved leave',
    clean: 'No absences or late days this month 👌',
    minutes: 'min',
    open: 'Open',
    done: 'Done',
    overdue: 'Overdue',
    dueToday: 'Today',
    due: 'Due {d}',
    noDue: 'No due date',
    start: 'Start',
    submit: 'Hand in',
    submitTitle: 'Hand in task',
    submitNote: 'What was done?',
    submitHint: 'A hand-in needs a short account of the work; your manager reviews it.',
    inReview: 'In review',
    returned: 'Returned',
    from_: 'from {name}',
    noOpen: 'No open tasks 🎉',
    noDone: 'Nothing finished in the last two weeks.',
    chatTasks: 'Chat tasks',
    started: 'Started',
    submitted: 'Handed in for review',
    reminders: 'Task reminders',
    remindersOn: 'Send me my open tasks',
    remindersHint: 'Qodo Assistant sends your task list at these times (when anything is open). No AI involved, so it costs nothing.',
    times: 'Times (up to 4 a day)',
    weekend: 'Also on Friday and Saturday',
    saved: 'Saved',
    timesMax: 'Four times at most',
    notifications: 'Notifications',
    notificationsHint: 'Choose what reaches you for each kind: everything (phone too), the bell only, or nothing.',
    levelAll: 'All',
    levelBell: 'Bell only',
    levelOff: 'Off',
    assistantMessages: 'Messages from Mosaed',
    errors: {
      leave_overlaps: 'You already have leave on these days.',
      leave_too_long: 'Longer than 60 days — talk to HR.',
      leave_out_of_window: 'That date is too far away.',
      invalid_range: 'The start must be before the end.',
      invalid_hours: 'Those hours are not valid.',
      leave_type_not_allowed: 'That leave type is not available to you.',
      leave_half_day_unsupported: 'Half days are not enabled in our Odoo.',
      leave_hours_unsupported: 'Hourly leave is not enabled in our Odoo.',
      submission_empty: 'Write what was done before handing in.',
      forbidden: 'You cannot do that on this task.',
      workspace_unreachable: 'Qodo is not reachable right now.',
    } as Record<string, string>,
  },
};

type Words = (typeof WORDS)['ar'];
export const appWords = (lang: ChatLang): Words => WORDS[lang] as Words;
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));

function errorMessage(w: Words, error: unknown) {
  const failure = error as ChatApiError;
  const details = failure?.details as { message?: string } | undefined;
  if (failure?.code === 'odoo_refused' && details?.message) return details.message;
  return w.errors[failure?.code] ?? w.unavailable;
}

/* ── formatting ────────────────────────────────────────────────────── */

const locale = (lang: ChatLang) => (lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB');
const asDate = (day: string) => new Date(`${day}T12:00:00Z`);
function dayLabel(day: string, lang: ChatLang, withWeekday = false) {
  return new Intl.DateTimeFormat(locale(lang), { day: 'numeric', month: 'short', ...(withWeekday ? { weekday: 'short' } : {}), timeZone: 'UTC' }).format(asDate(day));
}
function rangeLabel(from: string, to: string, lang: ChatLang) {
  return from === to ? dayLabel(from, lang) : `${dayLabel(from, lang)} – ${dayLabel(to, lang)}`;
}
function monthLabel(month: string, lang: ChatLang) {
  return new Intl.DateTimeFormat(locale(lang), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(asDate(`${month}-15`));
}
/** "11:05:00" or minutes after midnight → "11:05". */
function clock(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'number') return `${Math.floor(value / 60)}:${String(Math.round(value % 60)).padStart(2, '0')}`;
  return String(value).slice(0, 5);
}
function hoursText(minutes: number | null | undefined) {
  if (minutes === null || minutes === undefined) return '—';
  return `${Math.floor(minutes / 60)}:${String(Math.round(minutes % 60)).padStart(2, '0')}`;
}
const num = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));

/* ── shared pieces ─────────────────────────────────────────────────── */

type Load<T> = { state: 'loading' } | { state: 'ready'; data: T } | { state: 'error'; error: ChatApiError };

function useApp<T>(op: string, body: Record<string, unknown> = {}, deps: unknown[] = []) {
  const [load, setLoad] = useState<Load<T>>({ state: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoad((current) => (current.state === 'ready' ? current : { state: 'loading' }));
    chatApi
      .post<T>(`/app/${op}`, body)
      .then((data) => alive && setLoad({ state: 'ready', data }))
      .catch((error: ChatApiError) => alive && setLoad({ state: 'error', error }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [op, version, ...deps]);
  return { load, reload: useCallback(() => setVersion((value) => value + 1), []) };
}

function Header({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-16 shrink-0 items-center justify-between gap-2 px-4 md:px-6">
      <h1 className="text-[19px] font-semibold tracking-tight text-qc-text">{title}</h1>
      <div className="flex items-center gap-1.5">{children}</div>
    </div>
  );
}

function Screen({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-qc-canvas">
      <div className="border-b border-qc-line bg-qc-panel">
        <div className="mx-auto w-full max-w-3xl">
          <Header title={title}>{actions}</Header>
        </div>
      </div>
      <div className="qc-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-4 px-3 py-4 pb-8 md:px-6">{children}</div>
      </div>
    </div>
  );
}

function Card({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('qc-float rounded-2xl bg-qc-panel', className)}>
      {title && <h2 className="px-4 pt-3.5 text-[13px] font-semibold text-qc-muted">{title}</h2>}
      {children}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'ok' | 'warn' | 'danger' }) {
  return (
    <div className="qc-float min-w-0 rounded-2xl bg-qc-panel px-4 py-3">
      <p className="truncate text-[11.5px] font-medium text-qc-faint">{label}</p>
      <p className={cx('mt-1 text-[20px] font-bold tabular-nums', tone === 'danger' ? 'text-qc-danger' : tone === 'warn' ? 'text-qc-warn' : tone === 'ok' ? 'text-qc-ok' : 'text-qc-text')}>{value}</p>
    </div>
  );
}

/** Loading, errors and "not linked" for every tab, in one place. */
function Gate<T>({ load, reload, children }: { load: Load<T>; reload: () => void; children: (data: T) => ReactNode }) {
  const { lang } = useChatContext();
  const w = appWords(lang);
  if (load.state === 'loading') return <div className="flex justify-center py-16"><Spinner size={22} /></div>;
  if (load.state === 'error') {
    if (load.error.code === 'not_linked') return <EmptyState icon={<UserX size={18} />} title={w.noWorkspaceTitle} body={w.noWorkspaceBody} />;
    return <EmptyState icon={<CalendarOff size={18} />} title={w.unavailable} body={errorMessage(w, load.error)} action={<Button pill onClick={reload}>{w.retry}</Button>} />;
  }
  const data = load.data as T & { linked?: boolean; connected?: boolean; note?: string };
  if (data && data.linked === false) return <EmptyState icon={<UserX size={18} />} title={w.notLinkedTitle} body={w.notLinkedBody} />;
  if (data && data.connected === false) return <EmptyState icon={<CalendarOff size={18} />} title={w.unavailable} action={<Button pill onClick={reload}>{w.retry}</Button>} />;
  return <>{children(load.data)}</>;
}

/* ── Holidays ──────────────────────────────────────────────────────── */

interface LeaveType { id: number; name: string; unit: 'day' | 'half_day' | 'hour'; away: boolean; needsBalance: boolean }
interface Balance { typeId: number; type: string; allocated: number; taken: number; remaining: number; pending: number }
interface LeaveRequest { id: number; type: string; from: string; to: string; days: number; duration: string; hours: boolean; half: boolean; state: string }
interface LeavePicture { linked: boolean; connected?: boolean; inOdoo?: boolean; note?: string; today: string; balances: Balance[]; types: LeaveType[]; requests: LeaveRequest[]; onLeaveToday: LeaveRequest | null }

const stateTone = (state: string) => (state === 'approved' ? 'ok' : state === 'pending' ? 'warn' : state === 'refused' ? 'danger' : 'neutral') as 'ok' | 'warn' | 'danger' | 'neutral';

export function LeaveView() {
  const { lang } = useChatContext();
  const w = appWords(lang);
  const { load, reload } = useApp<LeavePicture>('leave');
  const [asking, setAsking] = useState(false);
  const ready = load.state === 'ready' && load.data.linked !== false && load.data.inOdoo !== false && load.data.connected !== false;

  return (
    <Screen
      title={w.leave}
      actions={ready && <Button pill variant="primary" size="sm" icon={<CalendarPlus size={14} />} onClick={() => setAsking(true)}>{w.requestLeave}</Button>}
    >
      <Gate load={load} reload={reload}>
        {(data) => {
          if (data.inOdoo === false) return <EmptyState icon={<UserX size={18} />} title={w.notLinkedTitle} body={data.note} />;
          const label = (state: string) => (w as unknown as Record<string, string>)[state] ?? state;
          const waiting = data.requests.filter((leave) => leave.state === 'pending');
          const upcoming = data.requests.filter((leave) => leave.state === 'approved' && leave.from > data.today);
          const past = data.requests.filter((leave) => !waiting.includes(leave) && !upcoming.includes(leave));
          const list = (title: string, rows: LeaveRequest[]) =>
            rows.length > 0 && (
              <Card title={title}>
                <ul className="divide-y divide-qc-line">
                  {rows.map((leave) => (
                    <li key={leave.id} className="flex items-center gap-3 px-4 py-3">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-qc-primary-soft text-qc-primary"><CalendarDays size={16} /></span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-qc-text">{leave.type}</p>
                        <p className="text-[12px] text-qc-muted">
                          {/* Odoo's own duration text is in its user's language; only hours need it. */}
                          {rangeLabel(leave.from, leave.to, lang)} · {leave.hours && leave.duration ? leave.duration : `${num(leave.days)} ${leave.days === 1 ? w.day : w.days}`}
                        </p>
                      </div>
                      <Pill tone={stateTone(leave.state)}>{label(leave.state)}</Pill>
                    </li>
                  ))}
                </ul>
              </Card>
            );
          return (
            <>
              {data.onLeaveToday && (
                <div className="rounded-2xl bg-qc-primary-soft px-4 py-3 text-[13px] font-medium text-qc-primary">
                  {w.onLeaveToday} — {data.onLeaveToday.type}
                </div>
              )}
              {data.balances.length === 0 ? (
                <Card><p className="px-4 py-4 text-[13px] text-qc-muted">{w.noBalances}</p></Card>
              ) : (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  {data.balances.map((balance) => (
                    <div key={balance.typeId} className="qc-float min-w-0 rounded-2xl bg-qc-panel px-4 py-3">
                      <p className="truncate text-[12px] font-medium text-qc-muted">{balance.type}</p>
                      <p className="mt-1 flex items-baseline gap-1.5">
                        <span className={cx('text-[24px] font-bold tabular-nums', balance.remaining <= 0 ? 'text-qc-danger' : 'text-qc-text')}>{num(balance.remaining)}</span>
                        <span className="text-[12px] text-qc-faint">{w.remaining}</span>
                      </p>
                      <p className="mt-0.5 text-[11.5px] text-qc-faint">
                        {w.of} {num(balance.allocated)} · {w.used} {num(balance.taken)}
                        {balance.pending > 0 && ` · ${w.pendingShort} ${num(balance.pending)}`}
                      </p>
                    </div>
                  ))}
                </div>
              )}
              {list(w.waiting, waiting)}
              {list(w.upcoming, upcoming)}
              {list(w.past, past)}
              {data.requests.length === 0 && <Card><p className="px-4 py-4 text-[13px] text-qc-muted">{w.noRequests}</p></Card>}
              {asking && <LeaveForm picture={data} onClose={() => setAsking(false)} onSent={() => { setAsking(false); reload(); }} />}
            </>
          );
        }}
      </Gate>
    </Screen>
  );
}

function LeaveForm({ picture, onClose, onSent }: { picture: LeavePicture; onClose: () => void; onSent: () => void }) {
  const { lang } = useChatContext();
  const w = appWords(lang);
  const toast = useToast();
  const [typeId, setTypeId] = useState(picture.types[0]?.id ?? 0);
  const type = picture.types.find((item) => item.id === typeId);
  const [part, setPart] = useState<'full' | 'am' | 'pm' | 'hours'>('full');
  const [from, setFrom] = useState(picture.today);
  const [to, setTo] = useState(picture.today);
  const [hourFrom, setHourFrom] = useState('9');
  const [hourTo, setHourTo] = useState('11');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const balance = picture.balances.find((row) => row.typeId === typeId);
  const kind = part === 'am' || part === 'pm' ? 'half' : part;

  // What Odoo allows per type: hours only on hourly types, half days only on
  // types counted in half days or hours (Odoo 17's request_unit).
  const allowsHalf = type?.unit === 'half_day' || type?.unit === 'hour';
  useEffect(() => {
    if (type?.unit !== 'hour' && part === 'hours') setPart('full');
    if (!allowsHalf && (part === 'am' || part === 'pm')) setPart('full');
  }, [type, part, allowsHalf]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await chatApi.post('/app/leave.request', {
        typeId,
        from,
        to: part === 'full' ? to : from,
        part,
        ...(part === 'hours' ? { hourFrom: Number(hourFrom), hourTo: Number(hourTo) } : {}),
        note,
      });
      toast({ title: w.sent, tone: 'ok' });
      onSent();
    } catch (failure) {
      setError(errorMessage(w, failure));
    } finally {
      setBusy(false);
    }
  };

  const input = 'h-11 w-full rounded-xl border border-qc-line bg-qc-panel px-3 text-[16px] text-qc-text focus:border-qc-primary focus:outline-none md:h-10 md:text-[14px]';
  const hourOptions = Array.from({ length: 33 }, (_, index) => 6 + index / 2);
  return (
    <Modal
      open
      onClose={onClose}
      title={w.requestLeave}
      footer={
        <>
          <Button pill onClick={onClose}>{w.cancel}</Button>
          <Button pill variant="primary" icon={<Send size={14} />} disabled={busy || !typeId || !from} onClick={() => void submit()}>
            {busy ? <Spinner size={14} /> : w.send}
          </Button>
        </>
      }
    >
      <div className="space-y-4 px-5 py-4">
        <Field label={w.type}>
          <select className={input} value={typeId} onChange={(event) => setTypeId(Number(event.target.value))}>
            {picture.types.map((item) => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </select>
          {balance && <p className="mt-1 text-[12px] text-qc-muted">{w.remaining}: {num(balance.remaining)} {w.days}</p>}
        </Field>
        <Segmented
          value={kind}
          onChange={(value) => setPart(value === 'half' ? 'am' : value)}
          options={[
            { value: 'full', label: w.fullDay },
            ...(allowsHalf ? [{ value: 'half' as const, label: w.halfDay }] : []),
            ...(type?.unit === 'hour' ? [{ value: 'hours' as const, label: w.hours }] : []),
          ]}
        />
        <div className="grid grid-cols-2 gap-3">
          <Field label={part === 'full' ? w.from : w.today}>
            <input type="date" className={input} value={from} onChange={(event) => { setFrom(event.target.value); if (event.target.value > to) setTo(event.target.value); }} />
          </Field>
          {part === 'full' && (
            <Field label={w.to}>
              <input type="date" className={input} value={to} min={from} onChange={(event) => setTo(event.target.value)} />
            </Field>
          )}
          {kind === 'half' && (
            <Field label={w.halfDay}>
              <select className={input} value={part} onChange={(event) => setPart(event.target.value as 'am' | 'pm')}>
                <option value="am">{w.morning}</option>
                <option value="pm">{w.afternoon}</option>
              </select>
            </Field>
          )}
        </div>
        {part === 'hours' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label={w.hourFrom}>
              <select className={input} value={hourFrom} onChange={(event) => setHourFrom(event.target.value)}>
                {hourOptions.map((hour) => <option key={hour} value={hour}>{clock(hour * 60)}</option>)}
              </select>
            </Field>
            <Field label={w.hourTo}>
              <select className={input} value={hourTo} onChange={(event) => setHourTo(event.target.value)}>
                {hourOptions.filter((hour) => hour > Number(hourFrom)).map((hour) => <option key={hour} value={hour}>{clock(hour * 60)}</option>)}
              </select>
            </Field>
          </div>
        )}
        <Field label={w.note}>
          <TextArea rows={2} value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
        </Field>
        {error && <p className="rounded-xl bg-qc-danger/10 px-3 py-2 text-[12.5px] text-qc-danger" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

/* ── Attendance and Absences ───────────────────────────────────────── */

interface AttendanceDay { date: string; status: string; first: string | null; last: string | null; worked: number | null; late: number; early: number; timeOff: { type: string; approved: boolean; away: boolean } | null }
interface AttendanceMonth {
  linked: boolean;
  connected?: boolean;
  found?: boolean;
  month: string;
  range: { from: string; to: string; dataUntil: string | null };
  today: { date: string; effective: string; first: string | null; last: string | null; worked: number | null; late: number; inOffice: boolean } | null;
  summary: { expectedDays: number | null; presentDays: number | null; absentDays: number | null; lateDays: number | null; lateMinutes: number | null; earlyDays: number | null; missingPunchDays: number | null; leaveDays: number; awayDays: number; totalHours: number | null; averageArrival: number | null; attendanceRate: number | null };
  days: AttendanceDay[];
}

const STATUS: Record<string, { ar: string; en: string; tone: 'ok' | 'warn' | 'danger' | 'primary' | 'neutral' }> = {
  ontime: { ar: 'في الموعد', en: 'On time', tone: 'ok' },
  present: { ar: 'حاضر', en: 'Present', tone: 'ok' },
  in: { ar: 'موجود دلوقتي', en: 'In now', tone: 'ok' },
  extra: { ar: 'يوم إضافي', en: 'Extra day', tone: 'ok' },
  late: { ar: 'متأخر', en: 'Late', tone: 'warn' },
  excused: { ar: 'متأخر بإذن', en: 'Excused', tone: 'primary' },
  incomplete: { ar: 'بصمة ناقصة', en: 'Missing punch', tone: 'warn' },
  absent: { ar: 'غائب', en: 'Absent', tone: 'danger' },
  pending: { ar: 'لسه ماجاش', en: 'Not in yet', tone: 'neutral' },
  leave: { ar: 'إجازة', en: 'On leave', tone: 'primary' },
  away: { ar: 'مأمورية / من البيت', en: 'Away', tone: 'primary' },
  off: { ar: 'إجازة أسبوعية', en: 'Day off', tone: 'neutral' },
  holiday: { ar: 'عطلة', en: 'Holiday', tone: 'neutral' },
  exempt: { ar: 'غير ملزم ببصمة', en: 'Exempt', tone: 'neutral' },
};
const statusOf = (status: string, lang: ChatLang) => ({ label: STATUS[status]?.[lang] ?? status, tone: STATUS[status]?.tone ?? 'neutral' });

const shiftMonth = (month: string, delta: number) => {
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + delta, 15));
  return date.toISOString().slice(0, 7);
};

function MonthSwitch({ month, setMonth, current }: { month: string; setMonth: (month: string) => void; current: string }) {
  const { lang } = useChatContext();
  const rtl = lang === 'ar';
  return (
    <div className="flex items-center gap-1">
      <button type="button" aria-label="‹" onClick={() => setMonth(shiftMonth(month, -1))} className="grid h-8 w-8 place-items-center rounded-full text-qc-muted hover:bg-qc-hover">
        {rtl ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
      </button>
      <span className="min-w-[92px] text-center text-[13px] font-semibold text-qc-text">{monthLabel(month, lang)}</span>
      <button type="button" aria-label="›" disabled={month >= current} onClick={() => setMonth(shiftMonth(month, 1))} className="grid h-8 w-8 place-items-center rounded-full text-qc-muted hover:bg-qc-hover disabled:opacity-30">
        {rtl ? <ChevronLeft size={17} /> : <ChevronRight size={17} />}
      </button>
    </div>
  );
}

function useMonth() {
  const current = useMemo(() => new Date().toISOString().slice(0, 7), []);
  const [month, setMonth] = useState(current);
  return { month, setMonth, current };
}

export function AttendanceView() {
  const { lang } = useChatContext();
  const w = appWords(lang);
  const { month, setMonth, current } = useMonth();
  const { load, reload } = useApp<AttendanceMonth>('attendance', { month }, [month]);
  return (
    <Screen title={w.attendance} actions={<MonthSwitch month={month} setMonth={setMonth} current={current} />}>
      <Gate load={load} reload={reload}>
        {(data) => {
          if (data.found === false) return <EmptyState icon={<Fingerprint size={18} />} title={w.noFingerprint} />;
          const s = data.summary;
          const today = data.month === current ? data.today : null;
          return (
            <>
              {today && (
                <Card>
                  <div className="flex items-center gap-3 px-4 py-3.5">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-qc-primary-soft text-qc-primary"><Fingerprint size={18} /></span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-semibold text-qc-text">{w.today}</p>
                      <p className="text-[12px] text-qc-muted">{dayLabel(today.date, lang, true)}</p>
                    </div>
                    <Pill tone={statusOf(today.effective, lang).tone}>{statusOf(today.effective, lang).label}</Pill>
                  </div>
                  <div className="grid grid-cols-3 border-t border-qc-line text-center">
                    {[
                      [w.firstIn, clock(today.first)],
                      [w.lastOut, today.last && today.last !== today.first ? clock(today.last) : '—'],
                      [w.worked, hoursText(today.worked)],
                    ].map(([label, value]) => (
                      <div key={label} className="px-2 py-3">
                        <p className="text-[11px] text-qc-faint">{label}</p>
                        <p className="mt-0.5 text-[16px] font-bold tabular-nums text-qc-text">{value}</p>
                      </div>
                    ))}
                  </div>
                </Card>
              )}
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <Stat label={w.presentDays} value={s.presentDays ?? '—'} />
                <Stat label={w.lateDays} value={s.lateDays ?? '—'} tone={s.lateDays ? 'warn' : undefined} />
                <Stat label={w.absentDays} value={s.absentDays ?? '—'} tone={s.absentDays ? 'danger' : undefined} />
                <Stat label={w.rate} value={s.attendanceRate === null ? '—' : `${Math.round(s.attendanceRate * 100)}%`} />
                <Stat label={w.avgArrival} value={clock(s.averageArrival)} />
                <Stat label={w.totalHours} value={s.totalHours === null ? '—' : num(Math.round(s.totalHours * 10) / 10)} />
              </div>
              <Card>
                {data.days.length === 0 ? (
                  <p className="px-4 py-4 text-[13px] text-qc-muted">{w.noDays}</p>
                ) : (
                  <ul className="divide-y divide-qc-line">
                    {[...data.days].reverse().map((day) => {
                      const status = statusOf(day.status, lang);
                      return (
                        <li key={day.date} className="flex items-center gap-3 px-4 py-2.5">
                          <span className="w-[112px] shrink-0 whitespace-nowrap text-[12.5px] font-medium text-qc-text">{dayLabel(day.date, lang, true)}</span>
                          <span className="min-w-0 flex-1 text-[12.5px] tabular-nums text-qc-muted">
                            {day.first ? `${clock(day.first)} ${lang === 'ar' ? '←' : '→'} ${day.last && day.last !== day.first ? clock(day.last) : '—'}` : day.timeOff?.type ?? ''}
                            {day.late > 0 && <span className="ms-2 text-qc-warn">{fill(w.lateBy, { n: day.late })}</span>}
                          </span>
                          <Pill tone={status.tone}>{status.label}</Pill>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            </>
          );
        }}
      </Gate>
    </Screen>
  );
}

export function AbsencesView() {
  const { lang } = useChatContext();
  const w = appWords(lang);
  const { month, setMonth, current } = useMonth();
  const { load, reload } = useApp<AttendanceMonth>('attendance', { month }, [month]);
  return (
    <Screen title={w.absences} actions={<MonthSwitch month={month} setMonth={setMonth} current={current} />}>
      <Gate load={load} reload={reload}>
        {(data) => {
          if (data.found === false) return <EmptyState icon={<Fingerprint size={18} />} title={w.noFingerprint} />;
          const groups: { title: string; tone: 'danger' | 'warn' | 'primary'; days: AttendanceDay[]; detail: (day: AttendanceDay) => string }[] = [
            { title: w.absencesTitle, tone: 'danger', days: data.days.filter((day) => day.status === 'absent'), detail: () => '' },
            { title: w.lateTitle, tone: 'warn', days: data.days.filter((day) => day.status === 'late'), detail: (day) => `${clock(day.first)} · ${fill(w.lateBy, { n: day.late })}` },
            { title: w.missingTitle, tone: 'warn', days: data.days.filter((day) => day.status === 'incomplete'), detail: (day) => clock(day.first) },
            { title: w.earlyTitle, tone: 'warn', days: data.days.filter((day) => day.early > 0 && day.status !== 'absent'), detail: (day) => `${clock(day.last)} · ${fill(w.earlyBy, { n: day.early })}` },
            { title: w.leaveTitle, tone: 'primary', days: data.days.filter((day) => day.status === 'leave' || day.status === 'away'), detail: (day) => day.timeOff?.type ?? '' },
          ];
          const s = data.summary;
          const nothing = groups.slice(0, 4).every((group) => group.days.length === 0);
          return (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label={w.absentDays} value={s.absentDays ?? 0} tone={s.absentDays ? 'danger' : 'ok'} />
                <Stat label={w.lateDays} value={s.lateDays ?? 0} tone={s.lateDays ? 'warn' : 'ok'} />
                <Stat label={`${w.lateTitle} (${w.minutes})`} value={s.lateMinutes ?? 0} tone={s.lateMinutes ? 'warn' : undefined} />
                <Stat label={w.missingTitle} value={s.missingPunchDays ?? 0} tone={s.missingPunchDays ? 'warn' : undefined} />
              </div>
              {nothing && <Card><p className="px-4 py-4 text-[13.5px] font-medium text-qc-ok">{w.clean}</p></Card>}
              {groups.filter((group) => group.days.length > 0).map((group) => (
                <Card key={group.title} title={<span className="flex items-center gap-2">{group.title}<Pill tone={group.tone}>{group.days.length}</Pill></span>}>
                  <ul className="mt-1 divide-y divide-qc-line">
                    {group.days.map((day) => (
                      <li key={day.date} className="flex items-center justify-between gap-3 px-4 py-2.5">
                        <span className="text-[13px] font-medium text-qc-text">{dayLabel(day.date, lang, true)}</span>
                        <span className="text-[12.5px] tabular-nums text-qc-muted">{group.detail(day)}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
            </>
          );
        }}
      </Gate>
    </Screen>
  );
}

/* ── Tasks ─────────────────────────────────────────────────────────── */

interface WorkTask { id: string; number: number | null; title: string; description: string; dueDate: string | null; priority: string; state: string; stage: string; overdue: boolean; dueToday: boolean; createdBy: string | null; canStart: boolean; canSubmit: boolean; returned: boolean }
interface WorkTasks { today: string; open: WorkTask[]; done: WorkTask[]; counts: { open: number; overdue: number; dueToday: number; inReview: number } }

export function WorkTasksView({ onChatTasks }: { onChatTasks: () => void }) {
  const { lang } = useChatContext();
  const w = appWords(lang);
  const toast = useToast();
  const { load, reload } = useApp<WorkTasks>('tasks');
  const [scope, setScope] = useState<'open' | 'done'>('open');
  const [handing, setHanding] = useState<WorkTask | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const act = async (task: WorkTask, action: 'start' | 'submit', note?: string) => {
    setBusy(task.id);
    try {
      await chatApi.post('/app/task.action', { id: task.id, action, ...(note ? { note } : {}) });
      toast({ title: action === 'start' ? w.started : w.submitted, tone: 'ok' });
      setHanding(null);
      reload();
    } catch (failure) {
      toast({ title: errorMessage(w, failure), tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen title={w.tasks} actions={<Button size="sm" variant="ghost" pill onClick={onChatTasks}>{w.chatTasks}</Button>}>
      <Gate load={load} reload={reload}>
        {(data) => (
          <>
            <div className="grid grid-cols-3 gap-3">
              <Stat label={w.open} value={data.counts.open} />
              <Stat label={w.overdue} value={data.counts.overdue} tone={data.counts.overdue ? 'danger' : undefined} />
              <Stat label={w.inReview} value={data.counts.inReview} />
            </div>
            <Segmented value={scope} onChange={setScope} options={[{ value: 'open', label: `${w.open} (${data.open.length})` }, { value: 'done', label: w.done }]} />
            {(scope === 'open' ? data.open : data.done).length === 0 ? (
              <Card><p className="px-4 py-5 text-center text-[13.5px] text-qc-muted">{scope === 'open' ? w.noOpen : w.noDone}</p></Card>
            ) : (
              <ul className="space-y-2.5">
                {(scope === 'open' ? data.open : data.done).map((task) => (
                  <li key={task.id} className="qc-float rounded-2xl bg-qc-panel px-4 py-3">
                    <div className="flex items-start gap-3">
                      <span className={cx('mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full', task.overdue ? 'bg-qc-danger/10 text-qc-danger' : 'bg-qc-primary-soft text-qc-primary')}>
                        <ListTodo size={15} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] font-semibold leading-snug text-qc-text">{task.title}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {scope === 'open' && (
                            <Pill tone={task.overdue ? 'danger' : task.dueToday ? 'warn' : 'neutral'}>
                              <Clock3 size={11} />
                              {task.overdue ? `${w.overdue} · ${dayLabel(task.dueDate!, lang)}` : task.dueToday ? w.dueToday : task.dueDate ? fill(w.due, { d: dayLabel(task.dueDate, lang) }) : w.noDue}
                            </Pill>
                          )}
                          <Pill tone={task.state === 'submitted' ? 'primary' : 'neutral'}>{task.state === 'submitted' ? w.inReview : task.stage}</Pill>
                          {task.returned && <Pill tone="warn">{w.returned}</Pill>}
                          {task.createdBy && <span className="text-[11.5px] text-qc-faint">{fill(w.from_, { name: task.createdBy })}</span>}
                        </div>
                        {task.description && <p className="mt-2 line-clamp-2 text-[12.5px] leading-relaxed text-qc-muted">{task.description}</p>}
                      </div>
                    </div>
                    {scope === 'open' && (task.canStart || task.canSubmit) && (
                      <div className="mt-3 flex justify-end gap-2 border-t border-qc-line pt-2.5">
                        {task.canStart && (
                          <Button pill size="sm" icon={<Play size={13} />} disabled={busy === task.id} onClick={() => void act(task, 'start')}>{w.start}</Button>
                        )}
                        {task.canSubmit && (
                          <Button pill size="sm" variant="primary" icon={<Send size={13} />} disabled={busy === task.id} onClick={() => setHanding(task)}>{w.submit}</Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {handing && <HandIn task={handing} busy={busy === handing.id} onClose={() => setHanding(null)} onSubmit={(note) => void act(handing, 'submit', note)} />}
          </>
        )}
      </Gate>
    </Screen>
  );
}

function HandIn({ task, busy, onClose, onSubmit }: { task: WorkTask; busy: boolean; onClose: () => void; onSubmit: (note: string) => void }) {
  const { lang } = useChatContext();
  const w = appWords(lang);
  const [note, setNote] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      title={w.submitTitle}
      footer={
        <>
          <Button pill onClick={onClose}>{w.cancel}</Button>
          <Button pill variant="primary" disabled={busy || !note.trim()} onClick={() => onSubmit(note.trim())}>{busy ? <Spinner size={14} /> : w.submit}</Button>
        </>
      }
    >
      <div className="space-y-3 px-5 py-4">
        <p className="text-[14px] font-semibold text-qc-text">{task.title}</p>
        <Field label={w.submitNote} hint={w.submitHint}>
          <TextArea rows={4} value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} data-autofocus />
        </Field>
      </div>
    </Modal>
  );
}

/* ── Settings: notifications ───────────────────────────────────────── */

type NotificationLevel = 'all' | 'bell' | 'off';
type NotificationSettings = {
  kinds: { id: string; ar: string; en: string; level: NotificationLevel }[];
  assistant: { id: string; ar: string; en: string; on: boolean }[];
};

/** What reaches the person, per kind, and which of Mosaed's own messages they get (server/notificationPrefs.js). */
export function NotificationsSection() {
  const { lang } = useChatContext();
  const w = appWords(lang);
  const toast = useToast();
  const { load } = useApp<NotificationSettings>('notifications');
  const [prefs, setPrefs] = useState<NotificationSettings | null>(null);
  useEffect(() => {
    if (load.state === 'ready') setPrefs(load.data);
  }, [load]);
  if (!prefs) return null;

  const save = async (next: NotificationSettings, body: Record<string, unknown>) => {
    const previous = prefs;
    setPrefs(next);
    try {
      setPrefs(await chatApi.post<NotificationSettings>('/app/notifications.set', body));
      toast({ title: w.saved, tone: 'ok' });
    } catch (failure) {
      setPrefs(previous);
      toast({ title: errorMessage(w, failure), tone: 'error' });
    }
  };
  const label = (item: { ar: string; en: string }) => (lang === 'ar' ? item.ar : item.en);
  const levels: { value: NotificationLevel; label: string }[] = [
    { value: 'all', label: w.levelAll },
    { value: 'bell', label: w.levelBell },
    { value: 'off', label: w.levelOff },
  ];

  return (
    <div className="py-3">
      <p className="mb-1 flex items-center gap-1.5 text-[11.5px] font-semibold text-qc-faint"><BellRing size={12} />{w.notifications}</p>
      <p className="mb-2 text-[12px] text-qc-faint">{w.notificationsHint}</p>
      <div className="divide-y divide-qc-line/70">
        {prefs.kinds.map((kind) => (
          <div key={kind.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="text-[13px] text-qc-text">{label(kind)}</span>
            <Segmented
              value={kind.level}
              options={levels}
              onChange={(level) =>
                void save({ ...prefs, kinds: prefs.kinds.map((item) => (item.id === kind.id ? { ...item, level } : item)) }, { levels: { [kind.id]: level } })
              }
            />
          </div>
        ))}
      </div>
      <p className="mb-0.5 mt-3 text-[12px] font-semibold text-qc-muted">{w.assistantMessages}</p>
      {prefs.assistant.map((item) => (
        <Switch
          key={item.id}
          checked={item.on}
          label={label(item)}
          onChange={(on) => void save({ ...prefs, assistant: prefs.assistant.map((entry) => (entry.id === item.id ? { ...entry, on } : entry)) }, { assistant: { [item.id]: on } })}
        />
      ))}
    </div>
  );
}

/* ── Settings: task reminders ──────────────────────────────────────── */

const PRESET_TIMES = ['09:30', '11:00', '13:00', '15:00', '17:00', '19:00'];

export function RemindersSection() {
  const { lang } = useChatContext();
  const w = appWords(lang);
  const toast = useToast();
  const { load } = useApp<{ times: string[]; weekend: boolean }>('reminders');
  const [prefs, setPrefs] = useState<{ times: string[]; weekend: boolean } | null>(null);
  useEffect(() => {
    if (load.state === 'ready') setPrefs(load.data);
  }, [load]);
  if (!prefs) return null;

  const save = async (next: { times: string[]; weekend: boolean }) => {
    const previous = prefs;
    setPrefs(next);
    try {
      setPrefs(await chatApi.post<{ times: string[]; weekend: boolean }>('/app/reminders.set', next));
      toast({ title: w.saved, tone: 'ok' });
    } catch (failure) {
      setPrefs(previous);
      toast({ title: errorMessage(w, failure), tone: 'error' });
    }
  };
  const on = prefs.times.length > 0;
  const toggleTime = (time: string) => {
    if (prefs.times.includes(time)) return void save({ ...prefs, times: prefs.times.filter((item) => item !== time) });
    if (prefs.times.length >= 4) return void toast({ title: w.timesMax, tone: 'error' });
    void save({ ...prefs, times: [...prefs.times, time].sort() });
  };

  return (
    <div className="py-3">
      <p className="mb-1 flex items-center gap-1.5 text-[11.5px] font-semibold text-qc-faint"><BellRing size={12} />{w.reminders}</p>
      <Switch checked={on} onChange={(value) => void save({ ...prefs, times: value ? ['11:00', '15:00'] : [] })} label={w.remindersOn} hint={w.remindersHint} />
      {on && (
        <>
          <p className="mb-2 mt-1 text-[12px] text-qc-muted">{w.times}</p>
          <div className="flex flex-wrap gap-1.5">
            {[...new Set([...PRESET_TIMES, ...prefs.times])].sort().map((time) => {
              const active = prefs.times.includes(time);
              return (
                <button
                  key={time}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleTime(time)}
                  className={cx('h-8 rounded-full border px-3 text-[12.5px] font-medium tabular-nums transition-colors', active ? 'border-qc-primary bg-qc-primary-soft text-qc-primary' : 'border-qc-line text-qc-muted hover:bg-qc-hover')}
                >
                  {time}
                </button>
              );
            })}
          </div>
          <Switch checked={prefs.weekend} onChange={(value) => void save({ ...prefs, weekend: value })} label={w.weekend} />
        </>
      )}
    </div>
  );
}
