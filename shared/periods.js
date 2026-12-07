/**
 * Reporting periods as exact dates, in Cairo time.
 *
 * "بعنا بكام الفترة دي" must become 2026-12-01 → 2026-12-07, not whatever the
 * model guesses or the dashboard defaults to. Every figure the agent reports
 * is fetched for an explicit from/to computed here, and labelled with the
 * period the source says it actually used.
 *
 *   today · yesterday · this_week · last_week · last_7_days · last_30_days ·
 *   this_month (1st → today) · last_month · this_quarter · last_quarter ·
 *   this_year (1 Jan → today) · last_year · month (YYYY-MM) · custom from/to · all
 *
 * Weeks run Saturday → Friday, the Egyptian calendar week (Engosoft works
 * Sunday–Thursday, so a week always holds the whole working week).
 */

export const PERIODS = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'last_7_days',
  'last_30_days',
  'this_month',
  'last_month',
  'this_quarter',
  'last_quarter',
  'this_year',
  'last_year',
  'all',
];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function cairoToday(date = new Date(), timeZone = 'Africa/Cairo') {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

const parts = (day) => day.split('-').map(Number);
const iso = (year, month, day) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
function shift(day, delta) {
  const [y, m, d] = parts(day);
  return iso(y, m, d + delta);
}
const monthStart = (day) => `${day.slice(0, 7)}-01`;
function monthEnd(year, month) {
  return iso(year, month + 1, 0);
}
const weekday = (day) => new Date(`${day}T12:00:00Z`).getUTCDay(); // 0 Sunday … 6 Saturday

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
export function arabicDate(day) {
  const [y, m, d] = parts(day);
  return `${d} ${AR_MONTHS[m - 1]} ${y}`;
}

const LABELS = {
  today: ['النهارده', 'today'],
  yesterday: ['امبارح', 'yesterday'],
  this_week: ['الأسبوع ده', 'this week'],
  last_week: ['الأسبوع اللي فات', 'last week'],
  last_7_days: ['آخر 7 أيام', 'the last 7 days'],
  last_30_days: ['آخر 30 يوم', 'the last 30 days'],
  this_month: ['الشهر ده لحد النهارده', 'this month to date'],
  last_month: ['الشهر اللي فات', 'last month'],
  this_quarter: ['الربع ده لحد النهارده', 'this quarter to date'],
  last_quarter: ['الربع اللي فات', 'last quarter'],
  this_year: ['السنة دي لحد النهارده', 'this year to date'],
  last_year: ['السنة اللي فاتت', 'last year'],
  month: ['الشهر', 'month'],
  custom: ['الفترة المحددة', 'the chosen period'],
  all: ['كل الفترة المتاحة', 'all available data'],
};

/**
 * { period?, from?, to?, month? } → { key, from, to, label, labelEn } (from/to
 * null for 'all'). Explicit from/to win, then month, then the named period;
 * with nothing, this month to date — and the label says so.
 */
export function resolvePeriod(input = {}, today = cairoToday()) {
  const { period, from, to, month } = input ?? {};
  let key;
  let range;
  if (DAY.test(from ?? '') || DAY.test(to ?? '')) {
    const start = DAY.test(from ?? '') ? from : to;
    const end = DAY.test(to ?? '') ? to : today;
    range = start <= end ? [start, end] : [end, start];
    // Nothing has happened after today: a range into the future stops here.
    if (range[1] > today && range[0] <= today) range = [range[0], today];
    key = 'custom';
  } else if (MONTH.test(month ?? '')) {
    const [y, m] = parts(`${month}-01`);
    const end = monthEnd(y, m);
    range = [`${month}-01`, end > today && `${month}-01` <= today ? today : end];
    key = 'month';
  } else {
    key = PERIODS.includes(period) ? period : 'this_month';
    const [y, m] = parts(today);
    const quarterStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
    const saturday = shift(today, -((weekday(today) + 1) % 7));
    switch (key) {
      case 'today': range = [today, today]; break;
      case 'yesterday': range = [shift(today, -1), shift(today, -1)]; break;
      case 'this_week': range = [saturday, today]; break;
      case 'last_week': range = [shift(saturday, -7), shift(saturday, -1)]; break;
      case 'last_7_days': range = [shift(today, -6), today]; break;
      case 'last_30_days': range = [shift(today, -29), today]; break;
      case 'this_month': range = [monthStart(today), today]; break;
      case 'last_month': {
        const start = iso(y, m - 1, 1);
        range = [start, monthEnd(...parts(start).slice(0, 2))];
        break;
      }
      case 'this_quarter': range = [iso(y, quarterStartMonth, 1), today]; break;
      case 'last_quarter': {
        const start = iso(y, quarterStartMonth - 3, 1);
        const [sy, sm] = parts(start);
        range = [start, monthEnd(sy, sm + 2)];
        break;
      }
      case 'this_year': range = [`${y}-01-01`, today]; break;
      case 'last_year': range = [`${y - 1}-01-01`, `${y - 1}-12-31`]; break;
      case 'all': range = [null, null]; break;
    }
  }
  const [ar, en] = LABELS[key];
  const [start, end] = range;
  const span = start ? (start === end ? arabicDate(start) : `من ${arabicDate(start)} لحد ${arabicDate(end)}`) : '';
  return {
    key,
    from: start,
    to: end,
    label: key === 'month' ? `شهر ${AR_MONTHS[parts(start)[1] - 1]} ${parts(start)[0]} (${span})` : span ? `${ar} (${span})` : ar,
    labelEn: start ? `${en} (${start} → ${end})` : en,
  };
}

/** The calendar the agent reads, so it never computes a date itself. */
export function calendarFacts(today = cairoToday()) {
  const keys = ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'this_quarter', 'this_year'];
  return keys.map((key) => {
    const p = resolvePeriod({ period: key }, today);
    return `- ${key}: ${p.from} → ${p.to} («${LABELS[key][0]}»)`;
  });
}
