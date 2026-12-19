/**
 * تقرير الحضور اليومي — sent at 15:00 about the same day (Cairo), one picture.
 *
 * Sources, read only:
 *  - the attendance home as Qodo's HR screen serves it (hr/attendance.js
 *    attendanceOverview — the same function behind /api/hr/attendance and the
 *    hr_attendance_today tool, with the same HR-viewer permission check): the
 *    ZKTeco fingerprint day, each person joined to the HR file and Odoo, and
 *    approved Odoo leave already laid over the no-punch people (→ leave / away);
 *  - Odoo time off (hr/odooTimeOff.js): the requests still waiting for approval
 *    (hr.leave state confirm / validate1) that cover the day. They never count
 *    as leave; they only move a no-punch person out of the actionable list.
 *
 * The tool's answer drops the Odoo employee id, which is the only safe key from
 * a fingerprint row to an Odoo request, so the report reads the overview
 * directly instead of through `call`.
 *
 * Sections: (1) no punch and no request at all — the people to follow up;
 * (2) no punch with a pending request («طلب إجازة معلّق — لم يُعتمد»);
 * (3) approved leave, with its type; (4) away on an approved WFH / mission /
 * permission; (5) late arrivals, longest first.
 *
 * "Not in yet" (`pending` from the fingerprint service) means the day is not
 * over. At 15:00 every fixed shift has started, so a person whose shift start
 * (+ grace) has passed and who has no punch is no-punch; only someone whose
 * shift starts after the report time is listed apart as not started yet.
 */

import { partialLeave } from '../../hr/attendance.js';
import { cairoDay, cairoTime, count, dayLabel, longDayLabel } from './common.js';

const PENDING = new Set(['confirm', 'validate1']);
const HERE = ['ontime', 'present', 'late', 'in', 'incomplete', 'excused'];
const MAX_ROWS = 40;

/* ── reading ──────────────────────────────────────────────────────── */

const TYPE_NAMES = {
  'paid time off': 'إجازة اعتيادية',
  'sick time off': 'إجازة مرضية',
  wfh: 'عمل من المنزل',
  'compensatory days': 'أيام تعويضية',
  'miss.fp': 'نسيان بصمة',
  unpaid: 'إجازة بدون أجر',
  'extra time off': 'إجازة إضافية',
};

/** Odoo's leave type as people read it: English names in Arabic, help text in brackets dropped. */
export function typeName(name) {
  const raw = String(name ?? '').trim();
  const known = TYPE_NAMES[raw.toLowerCase()];
  if (known) return known;
  return raw.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim() || 'إجازة';
}

/** «Sales B2C Department» → «Sales B2C». */
const departmentName = (row) => String(row?.department || row?.deviceDepartment || '').replace(/\s+Department$/i, '').trim() || '—';

/** First three words of the Arabic name: enough to know the person, short enough for a phone. */
function personName(row) {
  const full = String(row?.hr?.nameArabic || row?.name || row?.hr?.nameEnglish || '').replace(/\s+/g, ' ').trim();
  if (!full) return `#${row?.code ?? '?'}`;
  return full.split(' ').slice(0, 3).join(' ');
}

const codeOf = (row) => String(row?.hr?.hrCode ?? row?.code ?? '');

/** 'HH:MM' or 'HH:MM:SS' (24h) → «2:08 م». */
export function clock(text) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(text ?? ''));
  if (!match) return '—';
  const h = Number(match[1]);
  const suffix = h < 12 ? 'ص' : 'م';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${match[2]} ${suffix}`;
}

const minuteOf = (text) => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(text ?? ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** 75 → «1 س 15 د», 40 → «40 د». */
export function lateText(minutes) {
  const m = Math.round(Number(minutes) || 0);
  if (m < 60) return `${m} د`;
  const rest = m % 60;
  return rest ? `${Math.floor(m / 60)} س ${rest} د` : `${m / 60} س`;
}

/** How much of the day a request takes: «يوم», «نصف يوم», «2 س», «حتى 17 ديسمبر». */
function durationText(leave, day) {
  if (!leave) return '—';
  if (leave.hours) {
    const hours = Number(leave.durationHours) || Number(String(leave.duration || '').match(/[\d.]+/)?.[0]) || null;
    return hours ? `${Number(hours.toFixed(1))} س` : 'بالساعة';
  }
  if (leave.half) return 'نصف يوم';
  if (leave.from && leave.to && leave.to > leave.from) {
    return leave.to > day ? `حتى ${dayLabel(leave.to)}` : `من ${dayLabel(leave.from)}`;
  }
  return 'يوم';
}

const stateText = (state) => (state === 'validate1' ? 'موافقة أولى — لم يُعتمد نهائيًا' : 'بانتظار الموافقة');

/** Odoo requests covering `day`, per Odoo employee id: { approved: [...], pending: [...] }. */
function requestsOn(timeOff, day) {
  const map = new Map();
  for (const leave of timeOff?.attendanceLeaves ?? timeOff?.leaves ?? []) {
    if (!leave?.from || !leave?.to || leave.from > day || leave.to < day) continue;
    const kind = leave.state === 'validate' ? 'approved' : PENDING.has(leave.state) ? 'pending' : null;
    if (!kind) continue;
    const entry = map.get(leave.odooEmployeeId) ?? { approved: [], pending: [] };
    entry[kind].push(leave);
    map.set(leave.odooEmployeeId, entry);
  }
  return map;
}

/** The minute this person's shift starts, or null when it is flexible/unknown. */
function shiftStart(row, settings) {
  if (typeof row?.policy?.start === 'number') return row.policy.start;
  const department = settings?.departments?.[row?.deviceDepartment] ?? null;
  if (department?.schedule === 'flexible') return null;
  return minuteOf(department?.shift_start ?? settings?.shift_start);
}

const byDepartmentThenName = (left, right) => departmentName(left).localeCompare(departmentName(right)) || personName(left).localeCompare(personName(right), 'ar');

/** [[department, count], …], most first. */
function departmentCounts(rows) {
  const counts = new Map();
  for (const row of rows) counts.set(departmentName(row), (counts.get(departmentName(row)) ?? 0) + 1);
  return { sorted: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) };
}

function tableBlock(title, columns, rows) {
  const blocks = [{ type: 'table', title, columns, rows: rows.slice(0, MAX_ROWS) }];
  if (rows.length > MAX_ROWS) blocks.push({ type: 'note', tone: 'info', text: `الجدول يعرض أول ${MAX_ROWS} من ${rows.length}؛ الباقي على شاشة الحضور في Qodo.` });
  return blocks;
}

/* ── the picture ──────────────────────────────────────────────────── */

/**
 * data: { day, today, time ('HH:MM' Cairo, when the report runs), overview
 * (attendanceOverview's answer or null), timeOff (odooTimeOff's answer or
 * null), errors: [{ part, message }] }.
 */
export function compose(data) {
  const { day, today, time, overview, timeOff } = data;
  const errors = data.errors ?? [];
  const isToday = day === today;
  const title = `تقرير الحضور اليومي — ${dayLabel(day)}`;
  const subtitle = `${longDayLabel(day)} · ${isToday ? `حتى الساعة ${clock(time)}` : 'اليوم كاملًا'}`;

  const wrongDay = overview?.range?.snapshot && overview.range.snapshot !== day;
  const noData = ['nodata', 'future'].includes(overview?.snapshot?.type);
  if (!overview || overview.connected === false || wrongDay || noData) {
    const why = wrongDay || noData ? 'المزامنة لا تغطي يوم التقرير' : errors.find((error) => error.part === 'fingerprint')?.message || 'خدمة البصمة غير مربوطة بـ Qodo';
    return {
      text: `تقرير الحضور ${dayLabel(day)}: ما قدرتش أقرا بيانات البصمة (${why}). مفيش أرقام في التقرير ده.`,
      pages: [{ title, subtitle, blocks: [{ type: 'note', tone: 'bad', text: `تعذّرت قراءة بيانات البصمة: ${why}. لم يُحسب أي رقم.` }] }],
    };
  }

  const people = overview.snapshot?.people ?? {};
  const settings = overview.settings ?? {};
  const grace = Number(settings.grace_minutes) || 0;
  const group = (key) => people[key] ?? [];
  const dayType = overview.snapshot?.type ?? 'work';
  const syncedTo = String(overview.range?.data_until ?? '');
  const syncedText = syncedTo ? `${syncedTo.slice(0, 10) === day ? '' : `${dayLabel(syncedTo.slice(0, 10))} `}${clock(syncedTo.slice(11, 16))}` : '—';
  const leaveConnected = Boolean(overview.timeOff?.connected);
  const pendingKnown = Boolean(timeOff && !timeOff.refreshError && !timeOff.attendanceTruncated);
  const odooOk = leaveConnected && pendingKnown;
  const warnings = [];
  const odooWarnings = [];
  if (Number(overview.range?.unsynced_days) > 0) {
    warnings.push({ type: 'note', tone: 'warning', text: `أجهزة البصمة لم تتزامن بعد ${dayLabel(overview.range.today ?? day)}؛ الأيام بعدها ناقصة.` });
  }
  const syncedMinute = syncedTo.slice(0, 10) === day ? minuteOf(syncedTo.slice(11, 16)) : null;
  if (isToday && minuteOf(time) !== null && (syncedMinute === null || minuteOf(time) - syncedMinute > 45)) {
    warnings.push({ type: 'note', tone: 'warning', text: `آخر مزامنة لأجهزة البصمة ${syncedText} — من بصم بعدها لا يظهر هنا بعد.` });
  }
  if (!odooOk) {
    odooWarnings.push({
      type: 'note',
      tone: 'bad',
      text: !leaveConnected
        ? 'تعذّرت قراءة إجازات Odoo: من لم يبصم معروض كله في القائمة الأولى دون فصل الإجازات المعتمدة أو الطلبات المعلّقة.'
        : 'تعذّرت قراءة طلبات الإجازة المعلّقة من Odoo: القائمة الأولى قد تضم من قدّم طلبًا لم يُعتمد بعد.',
    });
  }

  /* A day off for everyone: nobody is expected. */
  if (dayType !== 'work') {
    const kind = dayType === 'holiday' ? 'عطلة رسمية' : 'إجازة أسبوعية';
    const extra = group('extra').slice().sort(byDepartmentThenName);
    const blocks = [...warnings, { type: 'note', tone: 'info', text: `${longDayLabel(day)} ${kind} للجميع حسب جهاز البصمة — لا يُنتظر حضور، ولا غياب ولا تأخير يُحسب اليوم.` }];
    if (extra.length) {
      blocks.push(...tableBlock(`اشتغلوا في يوم الإجازة (${count(extra.length)})`, ['الاسم', 'القسم', 'وصل', 'الكود'], extra.map((row) => [personName(row), departmentName(row), clock(row.first), codeOf(row)])));
    }
    return {
      text: `تقرير الحضور ${dayLabel(day)}: النهارده ${kind} للكل — مفيش حضور مطلوب.${extra.length ? ` اشتغل ${count(extra.length)} في يوم الإجازة.` : ''}`,
      pages: [{ title, subtitle, summary: [`اليوم ${kind}: لا يوجد حضور مطلوب.`], blocks }],
    };
  }

  const requests = pendingKnown ? requestsOn(timeOff, day) : new Map();
  const odooIdOf = (row) => row?.hr?.odooId ?? null;
  const pendingOf = (row) => (odooIdOf(row) === null ? [] : requests.get(odooIdOf(row))?.pending ?? []);
  const approvedOf = (row) => (odooIdOf(row) === null ? [] : requests.get(odooIdOf(row))?.approved ?? []);
  const nowMinute = minuteOf(time);

  // No punch: the service's absent, and its "not in yet" once their shift has started.
  const noPunch = [];
  const notStarted = [];
  for (const row of [...group('absent'), ...group('pending')]) {
    const start = shiftStart(row, settings);
    const waiting = isToday && nowMinute !== null && start !== null && nowMinute < start + grace;
    (waiting && !pendingOf(row).length ? notStarted : noPunch).push(row);
  }
  const withRequest = noPunch.filter((row) => pendingOf(row).length).sort(byDepartmentThenName);
  const withoutPending = noPunch.filter((row) => !pendingOf(row).length);
  const review = withoutPending.filter((row) => (odooOk && odooIdOf(row) === null) || (row.timeOff && partialLeave(row.timeOff)));
  const noRequest = withoutPending.filter((row) => !review.includes(row)).sort(byDepartmentThenName);
  const onLeave = group('leave').slice().sort(byDepartmentThenName);
  const away = group('away').slice().sort(byDepartmentThenName);
  const late = group('late').slice().sort((a, b) => (Number(b.late) || 0) - (Number(a.late) || 0) || personName(a).localeCompare(personName(b), 'ar'));
  const here = HERE.reduce((sum, key) => sum + group(key).length, 0);
  const expected = here + group('absent').length + group('pending').length;

  /* blocks */
  const stats = [
    { label: 'المطلوبون اليوم', value: count(expected) },
    { label: 'حضروا (بصمة دخول)', value: count(here) },
    { label: 'متأخرون', value: count(late.length) },
    { label: odooOk ? 'غياب بلا أي طلب' : 'بدون بصمة دخول', value: count(noRequest.length) },
    { label: 'طلب إجازة معلّق', value: pendingKnown ? count(withRequest.length) : '—' },
    { label: 'إجازة معتمدة', value: leaveConnected ? count(onLeave.length) : '—' },
  ];
  if (away.length) stats.push({ label: 'مأمورية / من المنزل', value: count(away.length) });
  if (review.length) stats.push({ label: 'بدون بصمة · للمراجعة', value: count(review.length) });
  if (notStarted.length) stats.push({ label: 'لم تبدأ ورديتهم', value: count(notStarted.length) });

  const blocks = [{ type: 'stats', items: stats }, ...warnings, ...odooWarnings];

  if (noRequest.length) {
    blocks.push(...tableBlock(
      odooOk ? `① بدون بصمة دخول ولا طلب إجازة (${count(noRequest.length)}) — للمتابعة` : `① بدون بصمة دخول (${count(noRequest.length)}) — لم تُفصل منها طلبات الإجازة`,
      ['الاسم', 'القسم', 'الكود'],
      noRequest.map((row) => [personName(row), departmentName(row), `${codeOf(row)}${odooOk && odooIdOf(row) === null ? ' (غير مربوط بـ Odoo)' : ''}`]),
    ));
  } else {
    blocks.push({ type: 'note', tone: 'good', text: '① لا أحد بدون بصمة دخول وبدون طلب إجازة — كل من بدأت ورديته بصم أو عنده إجازة/طلب.' });
  }
  if (withRequest.length) {
    blocks.push(...tableBlock(
      `② طلب إجازة معلّق — لم يُعتمد (${count(withRequest.length)}) · بدون بصمة`,
      ['الاسم', 'القسم', 'نوع الطلب', 'المدة', 'حالة الطلب'],
      withRequest.map((row) => {
        const leave = pendingOf(row)[0];
        return [personName(row), departmentName(row), typeName(leave.type?.name), durationText(leave, day), stateText(leave.state)];
      }),
    ));
  }
  if (onLeave.length) {
    blocks.push(...tableBlock(
      `③ في إجازة معتمدة (${count(onLeave.length)})`,
      ['الاسم', 'القسم', 'نوع الإجازة', 'المدة'],
      onLeave.map((row) => {
        const leave = approvedOf(row).find((item) => !item.type?.away) ?? null;
        return [personName(row), departmentName(row), typeName(leave?.type?.name ?? row.timeOff?.type), leave ? durationText(leave, day) : durationText(row.timeOff && { ...row.timeOff }, day)];
      }),
    ));
  }
  if (away.length) {
    blocks.push(...tableBlock(
      `④ مأمورية / من المنزل / إذن معتمد (${count(away.length)})`,
      ['الاسم', 'القسم', 'النوع', 'المدة'],
      away.map((row) => {
        const leave = approvedOf(row).find((item) => item.type?.away) ?? null;
        return [personName(row), departmentName(row), typeName(leave?.type?.name ?? row.timeOff?.type), leave ? durationText(leave, day) : '—'];
      }),
    ));
  }
  const none = [!withRequest.length && 'طلبات إجازة معلّقة', !onLeave.length && 'إجازات معتمدة', !away.length && 'مأموريات أو عمل من المنزل'].filter(Boolean);
  if (none.length && odooOk) blocks.push({ type: 'note', tone: 'info', text: `لا يوجد اليوم: ${none.join('، ')} (من Odoo).` });
  if (late.length) {
    blocks.push(...tableBlock(
      `⑤ المتأخرون (${count(late.length)}) — الأطول تأخيرًا أولًا`,
      ['الاسم', 'القسم', 'وصل', 'التأخير', ...(odooOk ? ['إذن تأخير'] : [])],
      late.map((row) => {
        const cells = [personName(row), departmentName(row), clock(row.first), lateText(row.late)];
        if (!odooOk) return cells;
        const approved = approvedOf(row).find((item) => item.type?.away) ?? (row.timeOff?.away ? { type: { name: row.timeOff.type } } : null);
        const pending = pendingOf(row)[0];
        return [...cells, approved ? `معتمد: ${typeName(approved.type?.name)}` : pending ? `معلّق: ${typeName(pending.type?.name)}` : '—'];
      }),
    ));
  }
  if (notStarted.length) {
    blocks.push({ type: 'note', tone: 'info', text: `لم تبدأ ورديتهم بعد (لا يُحسبون غيابًا الآن): ${notStarted.map(personName).join('، ')}.`.slice(0, 300) });
  }
  if (review.length) {
    blocks.push(...tableBlock(
      `بدون بصمة · للمراجعة (${count(review.length)})`,
      ['الاسم', 'القسم', 'الكود', 'حالة الإجازة'],
      review.sort(byDepartmentThenName).map((row) => [personName(row), departmentName(row), codeOf(row),
        odooIdOf(row) === null ? 'غير مربوط بـ Odoo' : `إجازة جزئية معتمدة: ${typeName(row.timeOff.type)}`]),
    ));
  }
  blocks.push({
    type: 'note',
    tone: 'info',
    text: `الأساس: أجهزة البصمة (محدّثة حتى ${syncedText}) + إجازات Odoo. «معتمدة» = طلب حالته Approved يغطي اليوم؛ «معلّق» = بانتظار الموافقة الأولى أو النهائية ولا يُحسب إجازة. التأخير من بداية الوردية حسب جهاز البصمة.`,
  });

  /* words */
  const absentDepartments = departmentCounts(noRequest);
  const summary = [
    `${isToday ? `حتى ${clock(time)}` : 'في نهاية اليوم'}: حضر ${count(here)} من ${count(expected)} مطلوبين، منهم ${count(late.length)} متأخر.`,
    `${odooOk ? 'بدون بصمة ولا أي طلب إجازة' : 'بدون بصمة دخول'}: ${count(noRequest.length)}${absentDepartments.sorted.length > 1 ? ` من ${count(absentDepartments.sorted.length)} أقسام` : ''} — القائمة ① هي المطلوب متابعتها.`,
    ...(review.length ? [`بدون بصمة وللمراجعة: ${count(review.length)}.`] : []),
    odooOk
      ? `طلب إجازة معلّق لم يُعتمد: ${count(withRequest.length)} · إجازة معتمدة: ${count(onLeave.length)}${away.length ? ` · مأمورية/من المنزل: ${count(away.length)}` : ''}.`
      : 'إجازات Odoo لم تُقرأ كاملة هذه المرة، فالإجازات والطلبات المعلّقة غير مفصولة.',
  ];
  const reading = [];
  const [top, second] = absentDepartments.sorted;
  const absentWord = odooOk ? 'غياب بدون طلب' : 'غياب بدون بصمة';
  if (top && top[1] >= 2 && (!second || top[1] > second[1])) reading.push(`أكبر ${absentWord} في قسم ${top[0]} (${count(top[1])})`);
  else if (noRequest.length) reading.push(`${count(noRequest.length)} ${absentWord} محتاجين متابعة`);
  if (withRequest.length) reading.push(`${count(withRequest.length)} طلب إجازة لليوم مستني اعتماد المدير`);
  if (late[0]) reading.push(`أطول تأخير ${personName(late[0])} (${lateText(late[0].late)})`);
  const text = [
    `تقرير الحضور ${longDayLabel(day)}${isToday ? ` حتى ${clock(time)}` : ''}: حضر ${count(here)} من ${count(expected)}، منهم ${count(late.length)} متأخر.`,
    odooOk
      ? `بدون بصمة ولا طلب إجازة: ${count(noRequest.length)} — طلب معلّق (لم يُعتمد): ${count(withRequest.length)} — إجازة معتمدة: ${count(onLeave.length)}${away.length ? ` — مأمورية/منزل: ${count(away.length)}` : ''}.`
      : `بدون بصمة دخول: ${count(noRequest.length)} (الإجازات والطلبات المعلّقة ما اتفصلتش — Odoo ما اتقراش).`,
    reading.length ? `قراءتي: ${reading.join('، و')}.` : 'قراءتي: يوم منضبط — مفيش غياب بدون طلب ولا تأخير.',
  ];
  if (!odooOk) text.push('تنبيه: إجازات Odoo ما اتقرتش كاملة — التفاصيل في الصورة.');

  return { text: text.join('\n'), pages: [{ title, subtitle, summary, blocks }] };
}

/* ── fetching ─────────────────────────────────────────────────────── */

const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms).unref?.())]);

export default {
  id: 'attendance',
  label: 'تقرير الحضور اليومي',
  describe:
    'today\'s attendance at 15:00 in one picture: who has no fingerprint-in and no leave request, who has a pending (not approved) Odoo leave request, who is on approved leave or away (WFH/mission), and late arrivals with minutes late',
  async build({ user, now = new Date(), day = null }) {
    const today = cairoDay(now);
    const target = day || today;
    const errors = [];
    const [{ attendanceOverview }, { odooTimeOff, attendanceTimeOff }] = await Promise.all([import('../../hr/attendance.js'), import('../../hr/odooTimeOff.js')]);
    // Load Odoo time off fully first: the overview only waits 4 s for it, and a
    // cold load would leave approved leave unapplied.
    // Odoo drops a connection now and then: one more try before reporting without it.
    let timeOff = await within(odooTimeOff().catch(() => null), 45_000);
    if (!timeOff) timeOff = await within(odooTimeOff({ refresh: true }).catch(() => null), 45_000);
    if (timeOff) timeOff = await attendanceTimeOff(timeOff, target, target);
    if (!timeOff) errors.push({ part: 'odoo', message: 'Odoo time off unavailable' });
    let overview = null;
    try {
      overview = await attendanceOverview(user, { from: target, to: target, timeOffTimeoutMs: 30_000 });
    } catch (error) {
      errors.push({ part: 'fingerprint', message: error?.status === 403 || error?.code === 'forbidden' ? 'لا تملك صلاحية عرض حضور الموظفين' : String(error?.message || error) });
    }
    return compose({ day: target, today, time: cairoTime(now), overview, timeOff, errors });
  },
};
