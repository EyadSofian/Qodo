/**
 * The daily attendance report (server/agent/fixedReports/attendance.js): the
 * fingerprint day as Qodo's HR screen serves it, split into no punch and no
 * request / pending request / approved leave / away / late, from a fixture in
 * the shape of a real attendanceOverview answer and Odoo time off.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-fixed-attendance-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

// The registry first: the templates sit in an import cycle with the agent's tools.
await import('./agent/fixedReports/index.js');
const { compose, clock, lateText, typeName } = await import('./agent/fixedReports/attendance.js');
const { cleanReport } = await import('./agent/reportFile.js');

after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

const DAY = '2026-12-15';

let nextOdooId = 4000;
/** One row as attendanceOverview returns it (withPerson + policy). */
function person(code, nameArabic, department, extra = {}) {
  const odooId = extra.odooId === undefined ? nextOdooId++ : extra.odooId;
  return {
    code: String(code),
    department: `${department} Department`,
    first: extra.first ?? null,
    in_office: Boolean(extra.first),
    last: null,
    late: extra.late ?? 0,
    name: nameArabic,
    hr: { hrCode: String(code), inHrFile: true, odooId, nameArabic, nameEnglish: '', department: `${department} Department`, sector: '', organizationSource: 'odoo', title: '' },
    sector: '',
    deviceDepartment: extra.deviceDepartment ?? 'المبيعات',
    policy: { start: extra.start ?? null, graceMinutes: 15, exempt: false },
    timeOff: extra.timeOff ?? null,
    effective: extra.effective ?? 'pending',
  };
}

const leave = (odooEmployeeId, typeName, state, extra = {}) => ({
  id: Math.floor(Math.random() * 1e6),
  odooEmployeeId,
  employeeName: 'x',
  type: { id: 1, name: typeName, color: 0, away: Boolean(extra.away) },
  from: extra.from ?? DAY,
  to: extra.to ?? DAY,
  days: 1,
  duration: extra.duration ?? '1 days',
  hours: Boolean(extra.hours),
  half: Boolean(extra.half),
  durationHours: extra.durationHours ?? 8,
  state,
});

function fixture({ type = 'work', timeOffConnected = true } = {}) {
  const inRows = [
    person(64, 'احمد محمد علي حسن', 'Sales B2C', { first: '11:20:40', effective: 'in' }),
    person(330, 'منى سامي عبد الله', 'LMS', { first: '10:13:19', effective: 'in' }),
    person(600, 'كريم عادل فؤاد', 'Finance & Account', { first: '11:15:14', effective: 'in' }),
  ];
  const ontime = [person(261, 'هالة يوسف', 'Operation', { first: '10:50:00', effective: 'ontime' })];
  const late = [
    person(213, 'محمد سيد احمد محمود', 'Adminstration', { first: '11:38:44', late: 38.7, effective: 'late' }),
    person(303, 'احمد هشام عبدالقادر محمد', 'Operation', { first: '14:08:44', late: 188.7, effective: 'late', odooId: 3125 }),
    person(622, 'سيف خالد السيد', 'Quality Management', { first: '11:17:52', late: 17.9, effective: 'late' }),
  ];
  const pending = [
    person(652, 'عبدالرحمن عبدالحميد نصر', 'Sales B2C', { odooId: 4266 }), // no request at all
    person(607, 'محمد احمد عبدالفتاح', 'Finance & Account', { odooId: 4128 }), // refused request only
    person(645, 'سالم إبراهيم سالم', 'Information Technology', { odooId: 4249, start: 600 }), // pending Paid Time Off
    person(529, 'محمود عبدالناصر سيد', 'Operation', { odooId: 4018 }), // validate1
    person(667, 'زينب خليفة مرشد', 'LMS', { odooId: 4289, deviceDepartment: 'الوردية المسائية' }), // shift starts 16:00
  ];
  const absent = [person(541, 'ابوالعلا نصر ابومسلم', 'Graphic Designer', { odooId: null, effective: 'absent' })];
  const onLeave = [person(423, 'دينا شريف محمد', 'Sales B2C', { odooId: 3366, effective: 'leave', timeOff: { type: 'Paid Time Off', away: false, from: DAY, to: '2026-12-17' } })];
  const away = [person(253, 'احمد محمد صديق', 'Marketing', { odooId: 3108, effective: 'away', timeOff: { type: 'WFH', away: true, from: DAY, to: DAY } })];
  const extra = [person(654, 'سلاف على مصطفى', 'Sales B2C', { first: '09:21:00', effective: 'extra' })];
  const people = type === 'work'
    ? { in: inRows, ontime, late, pending, absent, leave: onLeave, away }
    : { extra, leave: [], away: [] };
  const overview = {
    connected: true,
    range: { data_until: `${DAY}T14:52:10`, snapshot: DAY, today: DAY, unsynced_days: 0 },
    settings: { shift_start: '11:00', grace_minutes: 15, departments: { 'الوردية المسائية': { schedule: 'fixed', shift_start: '16:00' }, العمليات: { schedule: 'flexible' } } },
    snapshot: { type, people },
    timeOff: { connected: timeOffConnected },
  };
  const timeOff = {
    leaves: [
      leave(3366, 'Paid Time Off', 'validate', { to: '2026-12-17' }),
      leave(3108, 'WFH', 'validate', { away: true }),
      leave(4249, 'Paid Time Off', 'confirm'),
      leave(4018, 'الاجازات الرسمية', 'validate1'),
      leave(4128, 'Sick Time Off', 'refuse'), // refused: not a request any more
      leave(4266, 'Paid Time Off', 'confirm', { from: '2026-12-17', to: '2026-12-17' }), // another day
      leave(3125, 'اذن انصراف/تاخير', 'confirm', { away: true, hours: true, durationHours: 2, duration: '2 hours' }),
    ],
  };
  return { overview, timeOff };
}

const block = (page, prefix) => page.blocks.find((item) => item.type === 'table' && item.title.startsWith(prefix));
const stat = (page, label) => page.blocks.find((item) => item.type === 'stats').items.find((item) => item.label === label)?.value;

test('at 15:00: no punch split by Odoo request, approved leave, away and late, every figure adding up', () => {
  const { overview, timeOff } = fixture();
  const out = compose({ day: DAY, today: DAY, time: '15:00', overview, timeOff });
  assert.equal(out.pages.length, 1, 'one picture');
  const page = out.pages[0];
  assert.equal(page.title, 'تقرير الحضور اليومي — 15 ديسمبر');
  assert.equal(page.subtitle, 'الثلاثاء 15 ديسمبر 2026 · حتى الساعة 3:00 م');

  // Seven punched in and six had no punch. Approved full-day leave and away are excluded.
  assert.equal(stat(page, 'حضروا (بصمة دخول)'), '7');
  assert.equal(stat(page, 'المطلوبون اليوم'), '13');
  assert.equal(stat(page, 'متأخرون'), '3');
  assert.equal(stat(page, 'غياب بلا أي طلب'), '2', 'no request and refused-only');
  assert.equal(stat(page, 'طلب إجازة معلّق'), '2');
  assert.equal(stat(page, 'إجازة معتمدة'), '1');
  assert.equal(stat(page, 'مأمورية / من المنزل'), '1');
  assert.equal(stat(page, 'لم تبدأ ورديتهم'), '1', 'the 16:00 shift has not started at 15:00');

  const none = block(page, '① بدون بصمة دخول ولا طلب إجازة (2)');
  assert.ok(none, 'the actionable list');
  assert.deepEqual(none.rows.map((row) => row[2]), ['607', '652'], 'by department');
  assert.equal(block(page, 'بدون بصمة · للمراجعة').rows[0][2], '541');
  assert.ok(!none.rows.some((row) => row[0].startsWith('زينب')), 'a shift that has not started is not counted absent');

  const pendingTable = block(page, '② طلب إجازة معلّق — لم يُعتمد (2)');
  assert.deepEqual(pendingTable.rows.map((row) => [row[0], row[2], row[3], row[4]]), [
    ['سالم إبراهيم سالم', 'إجازة اعتيادية', 'يوم', 'بانتظار الموافقة'],
    ['محمود عبدالناصر سيد', 'الاجازات الرسمية', 'يوم', 'موافقة أولى — لم يُعتمد نهائيًا'],
  ]);

  const approved = block(page, '③ في إجازة معتمدة (1)');
  assert.deepEqual(approved.rows, [['دينا شريف محمد', 'Sales B2C', 'إجازة اعتيادية', 'حتى 17 ديسمبر']]);
  const awayTable = block(page, '④');
  assert.deepEqual(awayTable.rows, [['احمد محمد صديق', 'Marketing', 'عمل من المنزل', 'يوم']]);

  const late = block(page, '⑤ المتأخرون (3)');
  assert.deepEqual(late.rows.map((row) => row[3]), ['3 س 9 د', '39 د', '18 د'], 'longest first');
  assert.deepEqual(late.rows[0], ['احمد هشام عبدالقادر', 'Operation', '2:08 م', '3 س 9 د', 'معلّق: اذن انصراف/تاخير']);
  assert.equal(late.rows[1][4], '—');

  assert.ok(page.blocks.some((item) => item.type === 'note' && item.text.includes('زينب خليفة مرشد')), 'not started yet, by name');
  assert.ok(page.blocks.some((item) => item.type === 'note' && item.text.startsWith('الأساس:') && item.text.includes('2:52 م')), 'basis and sync time stated');

  assert.match(out.text, /حضر 7 من 13، منهم 3 متأخر/);
  assert.match(out.text, /بدون بصمة ولا طلب إجازة: 2 — طلب معلّق \(لم يُعتمد\): 2 — إجازة معتمدة: 1 — مأمورية\/منزل: 1/);
  assert.match(out.text, /قراءتي: .*2 طلب إجازة لليوم مستني اعتماد المدير.*أطول تأخير احمد هشام عبدالقادر \(3 س 9 د\)/);
  assert.ok(out.text.split('\n').length <= 4);

  const clean = cleanReport(page);
  assert.equal(clean.blocks.length, page.blocks.length, 'the renderer keeps every block');
});

test('a past day counts everyone not in as no punch, whatever their shift', () => {
  const { overview, timeOff } = fixture();
  const out = compose({ day: DAY, today: '2026-12-16', time: '15:00', overview, timeOff });
  const page = out.pages[0];
  assert.equal(page.subtitle, 'الثلاثاء 15 ديسمبر 2026 · اليوم كاملًا');
  assert.equal(stat(page, 'غياب بلا أي طلب'), '3');
  assert.equal(stat(page, 'لم تبدأ ورديتهم'), undefined);
  assert.ok(page.summary[0].startsWith('في نهاية اليوم'));
  cleanReport(page);
});

test('when Odoo cannot be read nothing is called leave or "no request", and the page says so', () => {
  const { overview } = fixture({ timeOffConnected: false });
  const out = compose({ day: DAY, today: DAY, time: '15:00', overview, timeOff: null });
  const page = out.pages[0];
  assert.equal(stat(page, 'بدون بصمة دخول'), '5', '6 not in, less the 16:00 shift');
  assert.equal(stat(page, 'طلب إجازة معلّق'), '—');
  assert.equal(stat(page, 'إجازة معتمدة'), '—');
  assert.ok(block(page, '① بدون بصمة دخول (5) — لم تُفصل منها طلبات الإجازة'));
  assert.ok(!block(page, '②'));
  assert.equal(block(page, '⑤').columns.length, 4, 'no permission column without Odoo');
  assert.ok(page.blocks.some((item) => item.type === 'note' && item.tone === 'bad' && item.text.includes('Odoo')));
  assert.match(out.text, /تنبيه: إجازات Odoo/);
  cleanReport(page);
});

test('a day off for everyone says so and lists who worked anyway', () => {
  const { overview, timeOff } = fixture({ type: 'off' });
  const out = compose({ day: '2026-12-11', today: DAY, time: '15:00', overview: { ...overview, range: { ...overview.range, snapshot: '2026-12-11' } }, timeOff });
  const page = out.pages[0];
  assert.ok(page.blocks.some((item) => item.type === 'note' && item.text.includes('إجازة أسبوعية للجميع')));
  assert.deepEqual(block(page, 'اشتغلوا في يوم الإجازة (1)').rows, [['سلاف على مصطفى', 'Sales B2C', '9:21 ص', '654']]);
  assert.match(out.text, /إجازة أسبوعية للكل/);
  cleanReport(page);
});

test('when the fingerprint cannot be read the picture carries no figure', () => {
  const out = compose({ day: DAY, today: DAY, time: '15:00', overview: null, timeOff: null, errors: [{ part: 'fingerprint', message: 'لا تملك صلاحية عرض حضور الموظفين' }] });
  const page = out.pages[0];
  assert.deepEqual(page.blocks.map((item) => item.type), ['note']);
  assert.match(page.blocks[0].text, /صلاحية/);
  assert.match(out.text, /مفيش أرقام/);
  cleanReport(page);
});

test('stale device sync is flagged on today\'s report', () => {
  const { overview, timeOff } = fixture();
  overview.range.data_until = `${DAY}T13:40:00`;
  const page = compose({ day: DAY, today: DAY, time: '15:00', overview, timeOff }).pages[0];
  assert.ok(page.blocks.some((item) => item.type === 'note' && item.text.startsWith('آخر مزامنة لأجهزة البصمة 1:40 م')));
});

test('times, lateness and Odoo leave types read in Arabic', () => {
  assert.equal(clock('14:08:44'), '2:08 م');
  assert.equal(clock('00:05'), '12:05 ص');
  assert.equal(clock('12:00'), '12:00 م');
  assert.equal(clock(null), '—');
  assert.equal(lateText(38.7), '39 د');
  assert.equal(lateText(120), '2 س');
  assert.equal(lateText(75), '1 س 15 د');
  assert.equal(typeName('Sick Time Off'), 'إجازة مرضية');
  assert.equal(typeName('تبديل اجازة اسبوعية ( يرجى ذكر اليوم المبدل فى التعليق )'), 'تبديل اجازة اسبوعية');
  assert.equal(typeName(''), 'إجازة');
});
