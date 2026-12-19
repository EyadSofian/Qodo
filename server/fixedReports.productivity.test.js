import test from 'node:test';
import assert from 'node:assert/strict';
import { attendedHours, compose, idleBetween, placeBibo, reportDay } from './agent/fixedReports/productivity.js';
import { buildNameDirectory } from './agent/names.js';
import { cleanReport } from './agent/reportFile.js';

// One hour of BiBo's bibo_employee_day `hourly`, as it answers.
const hour = (h, idle, attended = 0, background = 0, active = 60 - idle) => ({ hour: h, idle_min: idle, attended_idle_min: attended, background_work_min: background, active_min: active, top_app: null, top_site: null });

// A real day (Shahinda, 2026-12-14): BiBo's whole-day idle 8.46 h, of which 4.66 h between her punches 09:50–17:05.
const SHAHINDA = [hour(7, 30), hour(8, 53), hour(9, 52), hour(10, 33, 15), hour(11, 58, 14), hour(12, 47, 18), hour(13, 47, 4), hour(14, 49), hour(15, 49, 26), hour(16, 60), hour(17, 60), hour(18, 45)];
// A computer left on all night: 11 idle hours before the person arrived.
const NIGHT = [...Array.from({ length: 11 }, (_, h) => hour(h, 60, 0, 0, 0)), hour(11, 12), hour(12, 12), hour(13, 0), hour(14, 2), hour(15, 21), hour(16, 0), hour(17, 6), hour(18, 0), hour(19, 0)];

const att = (code, name, group, firstIn, lastOut, timeOff = null, department = 'Sales B2C Department') => ({ code, name, department, group, firstIn, lastOut, lateMinutes: 0, timeOff });
const bibo = (code, name, active, idle, idlePct, hourly) => ({ biboId: `b-${code ?? name}`, code, name, department: 'Sales B2C Department', active, idle, idlePct, verdict: 'on_track', hourly });

function fixture(overrides = {}) {
  return {
    day: '2026-12-14',
    today: '2026-12-15',
    skipped: [],
    attendance: {
      ok: true,
      timeOffConnected: true,
      dayType: 'work',
      rows: [
        att('101', 'شهندا سمير شعبان محمد', 'late', '09:50', '17:05'),
        att('102', 'محمد عطية محمد عثمان', 'ontime', '11:13', '19:20'),
        att('103', 'سلاف على مصطفى كمال', 'ontime', '11:00', '19:00'),
        att('104', 'منى إجازة سنوية', 'leave', null, null, { type: 'Annual Leave', away: false }),
        att('105', 'كريم في مأمورية', 'late', '13:00', '15:00', { type: 'Mission', away: true }),
        att('106', 'دينا غائبة', 'absent', null, null),
        att('107', 'الأمين بدون بيبو', 'ontime', '10:12', '19:21', null, 'Adminstration Department'),
        att('108', 'نادر بصمة واحدة', 'incomplete', '20:05', null),
      ],
    },
    bibo: {
      ok: true,
      average: { active_hours: 5.52, idle_pct: 21.96 },
      hourlyMissing: 0,
      rows: [
        bibo('101', 'Shahinda', 1.53, 8.46, 75, SHAHINDA),
        bibo('102', 'Mohamed Attya', 5.07, 11.46, 68, NIGHT),
        bibo('103', 'Solaf', 7.33, 0.12, 2, [hour(11, 3, 3), hour(12, 7, 7), hour(14, 2), hour(16, 5), hour(17, 12, 12)]),
        bibo('104', 'Mona', 2, 0.5, 20, null),
        bibo('105', 'Karim', 0.5, 1.5, 75, [hour(13, 50), hour(14, 40)]),
        bibo('106', 'Dina', 1.2, 0.3, 20, null),
        bibo('108', 'Nader', 2.92, 2.05, 41, null),
        bibo(null, 'Mohamed Magdy Ali', 7, 1.8, 21, null),
      ],
    },
    tasks: {
      ok: true,
      items: [
        { assignees: ['u101'], type: 'open', dueDate: '2026-12-10', completedDay: null },
        { assignees: ['u101', 'u102'], type: 'active', dueDate: '2026-12-20', completedDay: null },
        { assignees: ['u101'], type: 'done', dueDate: '2026-12-14', completedDay: '2026-12-14' },
        { assignees: ['u101'], type: 'done', dueDate: '2026-12-01', completedDay: '2026-12-01' },
        { assignees: ['u102'], type: 'review', dueDate: '2026-12-14', completedDay: null },
      ],
    },
    userByCode: { '101': 'u101', '102': 'u102', '108': 'u108' },
    ...overrides,
  };
}

const table = (page, prefix) => page.blocks.find((block) => block.type === 'table' && block.title.startsWith(prefix));

test('hours attended and idle between the punches, the edge hours in proportion', () => {
  assert.equal(attendedHours('09:50', '17:05'), 7.25);
  assert.equal(attendedHours('20:05', null), null);
  assert.equal(attendedHours('18:00', '09:00'), null);
  assert.equal(idleBetween(SHAHINDA, '09:50', '17:05'), 4.66);
  // The whole day sums to BiBo's own idle_hours (8.46 there; whole minutes per hour here).
  assert.equal(idleBetween(SHAHINDA, '00:00', '23:59'), 8.43);
  // Overnight idle is outside the punches: 11.46 h for BiBo, ~0.8 h while attended.
  assert.equal(idleBetween(NIGHT, '11:14', '19:14'), 0.84);
  assert.equal(idleBetween(null, '09:00', '17:00'), null);
});

test('the day: yesterday, stepping back over Friday and Saturday', () => {
  assert.deepEqual(reportDay(new Date('2026-12-15T08:00:00Z')), { day: '2026-12-14', skipped: [] });
  const sunday = reportDay(new Date('2026-12-13T08:00:00Z'));
  assert.equal(sunday.day, '2026-12-10');
  assert.deepEqual(sunday.skipped.map((s) => s.day), ['2026-12-12', '2026-12-11']);
  assert.equal(reportDay(new Date('2026-12-12T08:00:00Z')).day, '2026-12-10');
  // Cairo's calendar: 23:30 UTC on the 14th is already the 15th in Cairo.
  assert.equal(reportDay(new Date('2026-12-14T23:30:00Z')).day, '2026-12-14');
  assert.deepEqual(reportDay(new Date('2026-12-15T08:00:00Z'), '2026-12-11'), { day: '2026-12-11', skipped: [] });
});

test('classification: least active and most idle among those who punched in, leave and away never judged', () => {
  const out = compose(fixture());
  const { facts } = out;
  assert.equal(facts.attendedCount, 6); // late, ontime×3, incomplete + the mission (attended, but excused)
  assert.equal(facts.judged, 4); // 101, 102, 103, 108 — 105 is on a mission, 107 has no BiBo
  assert.deepEqual(facts.leastActive, ['101', '108']); // 1.53 h, 2.92 h (< 4 h), lowest first
  assert.deepEqual(facts.mostIdle, ['101']); // 4.66 h of 7.25 h = 64.3%
  assert.deepEqual(facts.away.sort(), ['104', '105']);
  assert.deepEqual(facts.absent, ['106']);
  // Idle between punches over hours attended (people with both): 101, 102, 103.
  const idle = 4.66 + idleBetween(NIGHT, '11:13', '19:20') + idleBetween([hour(11, 3, 3), hour(12, 7, 7), hour(14, 2), hour(16, 5), hour(17, 12, 12)], '11:00', '19:00');
  const span = 7.25 + attendedHours('11:13', '19:20') + 8;
  assert.equal(facts.idleShareAll, Math.round((idle / span) * 1000) / 10);
});

test('picture 1: thresholds printed, flagged rows carry their figures and tasks', () => {
  const [page1] = compose(fixture()).pages;
  assert.equal(page1.title, 'تقرير الإنتاجية — الاثنين 14 ديسمبر 2026');
  assert.match(page1.subtitle, /اليوم السابق/);
  const stats = page1.blocks.find((block) => block.type === 'stats').items;
  assert.deepEqual(
    stats.map((item) => [item.label, item.value]).slice(0, 7),
    [
      ['حضروا بالبصمة', '6'],
      ['منهم لهم بيانات BiBo', '4'],
      ['نشاط أقل من 4 س', '2'],
      ['خمول 30% فأكثر من الحضور', '1'],
      ['إجازة / خارج المكتب', '2'],
      ['غياب بدون إجازة', '1'],
      ['متوسط نشاط الفريق (BiBo)', '5.5 س'],
    ]
  );
  const rules = page1.blocks.find((block) => block.type === 'note' && block.tone === 'info').text;
  assert.match(rules, /أقل من 4 ساعات/);
  assert.match(rules, /30% أو أكثر/);
  const least = table(page1, 'الأقل نشاطًا');
  assert.deepEqual(least.rows[0], ['شهندا سمير شعبان', '09:50-17:05 · 7.3', '1.5', '4.7 · 64%', '1 لم تبدأ · 1 تنفيذ', '1 · 1']);
  assert.deepEqual(least.rows[1], ['نادر بصمة واحدة', '20:05 (بصمة واحدة)', '2.9', '—', 'لا مهام مفتوحة', '0 · 0']);
  const away = table(page1, 'إجازة وخارج المكتب');
  assert.deepEqual(away.rows.map((row) => row[1]), ['Annual Leave', 'Mission (خارج المكتب)']);
  assert.equal(table(page1, 'غياب').rows[0][2], '1.2');
  assert.ok(!page1.blocks.some((block) => block.tone === 'bad'), 'no warning when every source answered');
});

test('picture 2: everyone else judged, those without BiBo, BiBo without a punch', () => {
  const [, page2] = compose(fixture()).pages;
  assert.equal(page2.title, 'تفاصيل كل موظف — 14 ديسمبر');
  const rest = table(page2, 'باقي من حضر');
  // 102 and 103 are within the limits; ordered by active hours, lowest first. 101 and 108 are on picture 1.
  assert.deepEqual(rest.rows.map((row) => row[0]), ['محمد عطية محمد', 'سلاف على مصطفى']);
  assert.deepEqual(rest.rows[0], ['محمد عطية محمد', '11:13-19:20', '8.1', '5.1', '0.8 · 10%', '11.5 · 68%', '2 · 1 · 0']);
  assert.equal(rest.rows[1][6], 'لا حساب Qodo');
  assert.deepEqual(table(page2, 'حضروا بدون بيانات BiBo').rows, [['الأمين بدون بيبو', 'Adminstration', '10:12-19:21 · 9.2', 'لا حساب Qodo']]);
  const loose = table(page2, 'نشاط على BiBo بدون حضور');
  assert.deepEqual(loose.rows, [['Mohamed Magdy Ali', 'Sales B2C', '7', '1.8 · 21%', 'غير مربوط بملف HR']]);
});

test('every page passes the renderer, and the chat text names the day and the reading', () => {
  const out = compose(fixture());
  for (const page of out.pages) {
    const clean = cleanReport(page);
    assert.ok(clean.blocks.length <= 12);
    for (const block of clean.blocks.filter((b) => b.type === 'table')) assert.ok(block.rows.length <= 40 && block.columns.length <= 7);
  }
  const lines = out.text.split('\n');
  assert.ok(lines.length >= 2 && lines.length <= 4);
  assert.match(lines[0], /الاثنين 14 ديسمبر 2026/);
  assert.match(lines.at(-1), /^قراءتي: أقل نشاط شهندا سمير شعبان \(1\.5 س نشاط من 7\.3 س حضور\)/);
});

test('Odoo leave unreadable: classification marked provisional', () => {
  const data = fixture();
  data.attendance.timeOffConnected = false;
  const out = compose(data);
  assert.match(table(out.pages[0], 'الأقل نشاطًا').title, /مبدئي/);
  assert.ok(out.pages[0].blocks.some((block) => block.type === 'note' && block.tone === 'bad' && /إجازات Odoo/.test(block.text)));
  assert.match(out.text, /مبدئي/);
});

test('no-punch rows with pending, partial or unverified leave go to review', () => {
  const data = fixture();
  const sample = data.attendance.rows.find((row) => row.group === 'absent');
  data.attendance.rows.push(
    { ...sample, code: '901', name: 'Pending employee', pendingTimeOff: { type: 'Annual leave' } },
    { ...sample, code: '902', name: 'Partial employee', timeOff: { type: 'Half day', partial: true } },
    { ...sample, code: '903', name: 'Unlinked employee', leaveCheck: 'unlinked' },
  );
  const out = compose(data);
  assert.deepEqual(out.facts.absent, [sample.code]);
  assert.equal(table(out.pages[0], 'بدون بصمة · حالة الإجازة تحتاج مراجعة').rows.length, 3);
});

test('a source down: the rest still shows, no one is classified, the gap is named', () => {
  const out = compose(fixture({ bibo: { ok: false, error: 'timeout' } }));
  const [page1, page2] = out.pages;
  assert.equal(page1.blocks.find((b) => b.type === 'stats').items[1].value, '—');
  assert.ok(!table(page1, 'الأقل نشاطًا'));
  assert.ok(page1.blocks.some((block) => block.tone === 'bad' && /BiBo \(timeout\)/.test(block.text)));
  assert.equal(table(page2, 'حضروا بدون بيانات BiBo').rows.length, 5); // nobody judged without BiBo
  assert.match(out.text, /ناقص مصدر/);
  for (const page of out.pages) cleanReport(page);

  const noTasks = compose(fixture({ tasks: { ok: false, error: 'db' } }));
  assert.equal(table(noTasks.pages[0], 'الأقل نشاطًا').rows[0][4], '—');
  assert.ok(noTasks.pages[0].blocks.some((block) => block.tone === 'bad' && /مهام Qodo/.test(block.text)));
});

test('a day after a weekend says which day it reports', () => {
  const out = compose(fixture({ day: '2026-12-11', skipped: [{ day: '2026-12-13', reason: 'off' }] }));
  assert.match(out.pages[0].summary[0], /13 ديسمبر/);
  assert.match(out.pages[0].subtitle, /آخر يوم عمل/);
  assert.match(out.text, /آخر يوم عمل/);
});

test('more than 40 people split into even tables', () => {
  const rows = Array.from({ length: 45 }, (_, i) => att(String(200 + i), `موظف رقم ${i}`, 'ontime', '10:00', '18:00'));
  const biboRows = rows.map((row) => bibo(row.code, row.name, 6, 0.5, 8, [hour(11, 30)]));
  const out = compose(fixture({ attendance: { ok: true, timeOffConnected: true, dayType: 'work', rows }, bibo: { ok: true, average: null, hourlyMissing: 0, rows: biboRows } }));
  const parts = out.pages[1].blocks.filter((block) => block.title.startsWith('باقي من حضر'));
  assert.deepEqual(parts.map((block) => block.rows.length), [23, 22]);
  assert.match(parts[0].title, /1 من 2/);
});

test('a BiBo row is placed through the name directory, never by a loose guess', () => {
  const directory = buildNameDirectory({
    profiles: [
      { employeeCode: '654', nameArabic: 'سلاف على مصطفى كمال', nameEnglish: 'Sulaf Ali Mostafa Kamal', linkedUserId: 'u654' },
      { employeeCode: '659', nameArabic: 'محمد مجدى على سالم', nameEnglish: '' },
    ],
    users: [{ id: 'u654', name: 'Sulaf Ali', email: 'sulaf@engosoft.com' }],
    bibo: [],
  });
  assert.equal(placeBibo(directory, { user_id: 'x', name: 'Solaf Ali Mostafa Kamal', name_ar: 'سلاف على مصطفى كمال' })?.code, '654');
  assert.equal(placeBibo(directory, { user_id: 'y', name: 'Somebody Else Entirely' }), null);
});
