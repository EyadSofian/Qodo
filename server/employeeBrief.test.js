/**
 * «تفاصيل إياد» for the owner: BiBo's ready analysis first, then attendance
 * and leave, written from a template with no model — and only for a name it
 * can place; anything else still goes to the agent.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-brief-'));
delete process.env.DATABASE_URL;

const { bareName, briefIntent, employeeBrief, offOn, payrollPart } = await import('./agent/employeeBrief.js');
const { biboPersonFor, __test } = await import('./biboAi.js');
const { wallClock } = await import('./agent/checkins.js');

test('asking about one person is recognised, with the spelling typed; other questions are not', () => {
  assert.deepEqual(briefIntent('تفاصيل إياد'), { name: 'اياد', raw: 'إياد', day: 'today' });
  assert.deepEqual(briefIntent('سلاف بتعمل إيه النهارده؟'), { name: 'سلاف', raw: 'سلاف', day: 'today', loose: true });
  assert.equal(briefIntent('ملخص مي امبارح').day, 'yesterday');
  assert.equal(briefIntent('ايه اخبار عمر حسن').raw, 'عمر حسن');
  // However the owner asks for someone's news (production, 2026-12-09: «اي اخبار محمد عطيه اليوم» reached the agent).
  for (const text of ['اي اخبار محمد عطيه اليوم', 'إيه الأخبار مع محمد عطيه؟', 'محمد عطيه اخباره ايه', 'محمد عطيه ايه اخباره النهارده', 'اخبار محمد عطيه ايه', 'طمني على محمد عطيه', 'عايز اعرف اخبار محمد عطيه']) {
    assert.equal(briefIntent(text)?.raw, 'محمد عطيه', text);
  }
  for (const text of ['ايه اخبار الشغل', 'اخبارك ايه', 'ايه الاخبار', 'اي اخبار الفريق النهارده']) assert.equal(briefIntent(text), null, text);
  for (const text of ['تفاصيل المشروع الجديد', 'مهامي', 'المبيعات عاملة ايه', 'تفاصيل الحملة دي', 'اعمل مهمة لعمر']) assert.equal(briefIntent(text), null, text);
  // Production, 2026-12-13: «إزيك يا مساعد، عامل إيه؟» was answered «مش لاقي حد اسمه "إزيك يا مساعد"».
  for (const text of ['إزيك يا مساعد، عامل إيه؟', 'انت عامل ايه', 'الدنيا عاملة ايه النهارده', 'يا عمر عامل ايه', 'صباح الخير يا مساعد', 'حضرتك عامل ايه']) assert.equal(briefIntent(text), null, text);
  assert.equal(briefIntent('تفاصيل إياد سفيان').loose, undefined, '«تفاصيل X» is explicit');
  assert.equal(briefIntent('محمد عطيه عامل ايه').loose, true);
});

const owner = { id: 'o1', role: 'admin', name: 'Owner' };
const omar = { id: 'u-omar', name: 'عمر حسن', email: 'omar@engosoft.test', title: 'Backend Developer' };
const biboDay = {
  // «today» on the day the tests run, as BiBo reports it (it was pinned to 2026-12-09 and failed after that day).
  day: wallClock().day,
  final: false,
  employee: { user_id: 'b-1', name_ar: 'عمر حسن', job: 'Backend Developer', department: 'IT', manager: 'Hany' },
  metrics: { verdict: 'on_track', score: 82, active_hours: 4.2, focus_pct: 91, idle_pct: 18, core_hours: 3.1, non_work_hours: 0.1, first_activity: '09:10', last_activity: '14:02' },
  analysis: { summary: 'شغال على الـAPI أغلب اليوم.', highlights: ['خلّص endpoint الدفع.'], concerns: ['ساعة كاملة على يوتيوب بعد الضهر.'] },
  work: { match: 'matches', tasks: [{ title: 'تطوير API الدفع', minutes: 150, first: '09:20', last: '13:40', relation: 'core', detail: 'بنى endpoint الدفع واختبره.', evidence: [{ kind: 'site', source: 'github.com', title: 'PR #12', minutes: 40, url: 'https://github.com/x/pull/12' }, { kind: 'app', source: 'VS Code', title: 'VS Code', minutes: 110 }, { kind: 'site', source: 'evil', title: 'x', url: 'javascript:alert(1)' }] }, { title: 'مراجعة كود', minutes: 40 }, { title: 'اجتماع', minutes: 20 }] },
  behavior: { pattern: 'deep_focus' },
};
const snapshot = {
  attendance: { today: { effective: 'late', first: '10:12:00', last: '14:00:00', late: 42 }, presentDays: 6, lateDays: 2, unexcusedAbsences: 1, leaveDays: 0 },
  timeOff: { onLeaveToday: null, balances: [{ type: 'Paid Time Off', allocated: 21, remaining: 12.5 }], upcoming: [{ type: 'Paid Time Off', from: '2026-12-24', to: '2026-12-25' }], pending: [] },
};
const deps = (over = {}) => ({
  findPeople: async () => ({ matches: [{ user: omar }], ambiguous: false }),
  hrCodeFor: async () => '0101',
  employeeSnapshot: async () => snapshot,
  bibo: { config: { enabled: true }, personFor: async () => ({ user_id: 'b-1' }), day: async () => biboDay },
  ...over,
});

test('the brief puts BiBo first — cards, then what they worked on, coloured by kind, then the concern — then attendance and leave', async () => {
  const out = await employeeBrief(owner, 'تفاصيل عمر', { deps: deps() });
  const [first, hr] = out.text.split('\n\n');
  // The first paragraph is short — the chat draws the cards right under it.
  assert.equal(first, '**عمر حسن** — Backend Developer · IT\nBiBo النهارده (لحد دلوقتي) · من 09:10 لـ 14:02 — **ماشي كويس**');
  assert.match(hr, /^\*\*الحضور والإجازات:\*\*/);
  assert.match(hr, /• المدير المباشر: Hany$/);
  assert.match(hr, /النهارده: \*\*حاضر ومتأخر\*\* — أول بصمة 10:12، آخر بصمة 14:00 \(متأخر 42 د\)/);
  assert.match(hr, /حضر 6 يوم، اتأخر 2، غياب من غير إذن 1/);
  assert.match(hr, /رصيد الإجازات: Paid Time Off 12.5/);
  assert.match(hr, /إجازات جاية: Paid Time Off 2026-12-24 → 2026-12-25/);
  assert.deepEqual(out.blocks.map((block) => block.type), ['stats', 'work', 'note']);
  assert.equal(out.blocks[0].items[0].value, '82/100');
  assert.equal(out.blocks[0].items.length, 4, 'four cards: two rows on a phone');
  const work = out.blocks[1];
  assert.equal(work.title, 'اشتغل على إيه النهارده');
  assert.equal(work.summary, 'شغال على الـAPI أغلب اليوم.');
  assert.deepEqual(work.tags, ['شغله مطابق لوظيفته', 'نمط اليوم: تركيز عميق', 'شغل أساسي 3.1 س']);
  assert.deepEqual(work.highlights, ['خلّص endpoint الدفع.']);
  assert.deepEqual(work.items[0], { title: 'تطوير API الدفع', minutes: 150, kind: 'core', from: '09:20', to: '13:40', detail: 'بنى endpoint الدفع واختبره.', apps: ['VS Code'] });
  assert.deepEqual(work.items.map((item) => item.minutes), [150, 40, 20]);
  // What they worked on only: no page, link or screenshot anywhere in the brief.
  assert.doesNotMatch(JSON.stringify(out), /https?:|github\.com|PR #12|javascript:/);
  assert.equal(out.blocks[2].tone, 'warning');
  // And the chat keeps it as it is: the block survives the chat's own check, kinds and all.
  const { cleanBlocks, blocksAsText } = await import('../shared/chat/blocks.js');
  const [kept] = cleanBlocks([work]);
  assert.deepEqual(kept.mix, [{ kind: 'core', minutes: 150 }, { kind: 'unclear', minutes: 60 }]);
  assert.match(blocksAsText([work]), /• تطوير API الدفع: 2 س 30 د \(09:20–13:40\) — بنى endpoint الدفع واختبره\./);
});

test('no BiBo activity, on leave today, or BiBo down — each said plainly; and only the owner gets it', async () => {
  const quietBibo = { config: { enabled: true }, personFor: async () => ({ user_id: 'b-1' }), day: async () => ({ ...biboDay, metrics: { verdict: 'insufficient_data', active_hours: 0 } }) };
  const today = wallClock().day;
  const onLeave = async () => ({ ...snapshot, timeOff: { ...snapshot.timeOff, onLeaveToday: { type: 'Sick Time Off', from: today, to: today } } });
  const quiet = await employeeBrief(owner, 'تفاصيل عمر', { deps: deps({ bibo: quietBibo, employeeSnapshot: onLeave }) });
  assert.match(quiet.text, /BiBo النهارده: .*في إجازة النهارده/);
  assert.match(quiet.text, /النهارده: \*\*في إجازة\*\* \(Sick Time Off\)/);
  assert.deepEqual(quiet.blocks, []);
  const down = await employeeBrief(owner, 'تفاصيل عمر', { log: { warn() {} }, deps: deps({ bibo: { config: { enabled: true }, personFor: async () => { throw new Error('timeout'); }, day: async () => null } }) });
  assert.match(down.text, /BiBo مش بيرد دلوقتي/);
  assert.match(down.text, /حاضر ومتأخر/, 'HR still answers');
  assert.equal(await employeeBrief({ ...owner, role: 'manager' }, 'تفاصيل عمر', { deps: deps() }), null);
});

test('two people by that name: it asks which one (in Qodo or in BiBo); nobody by that name anywhere: the agent answers', async () => {
  const biboMany = await employeeBrief(owner, 'تفاصيل محمد', { deps: deps({ findPeople: async () => ({ matches: [], ambiguous: false }), hrCodeFor: async () => null, bibo: { config: { enabled: true }, personFor: async () => ({ ambiguous: [{ name: 'Mohamed Ali', job: 'Sales' }, { name: 'Mohamed Saad', job: 'IT' }] }), day: async () => null } }) });
  assert.match(biboMany.text, /تقصد مين؟\n• Mohamed Ali — Sales\n• Mohamed Saad — IT/);
  const two = await employeeBrief(owner, 'تفاصيل مي', { deps: deps({ findPeople: async () => ({ ambiguous: true, matches: [{ user: { name: 'مي أحمد', title: 'QA' } }, { user: { name: 'مي حسن', title: 'UI' } }] }) }) });
  assert.match(two.text, /تقصد مين؟\n• مي أحمد — QA\n• مي حسن — UI/);
  const fullName = await employeeBrief(owner, 'تفاصيل سعد عبد الله زكي', { deps: deps({ findPeople: async () => ({ matches: [], ambiguous: false }), hrCodeFor: async () => null, bibo: { config: { enabled: true }, personFor: async () => null, day: async () => null }, suggest: async () => ['عبد الله محمد فتحي زكي'] }) });
  assert.equal(fullName.text, 'مش لاقي حد اسمه «سعد عبد الله زكي» في BiBo ولا في ملفات HR.\nيمكن تقصد:\n• عبد الله محمد فتحي زكي', 'a full name nobody has: said at once, with the closest names');
  const nobody = await employeeBrief(owner, 'تفاصيل زياد', { deps: deps({ findPeople: async () => ({ matches: [], ambiguous: false }), hrCodeFor: async () => null, bibo: { config: { enabled: true }, personFor: async () => null, day: async () => null } }) });
  assert.equal(nobody, null);
  const loose = await employeeBrief(owner, 'سعد عبد الله زكي عامل ايه', { deps: deps({ findPeople: async () => ({ matches: [], ambiguous: false }), hrCodeFor: async () => null, bibo: { config: { enabled: true }, personFor: async () => null, day: async () => null }, suggest: async () => ['x'] }) });
  assert.equal(loose, null, '«X عامل ايه» with no such person: the agent answers, not «مش لاقي حد»');
});

test('BiBo person: exact e-mail first, then the name in each alef spelling', async () => {
  __test.reset();
  const asked = [];
  const fetchImpl = async (url) => {
    const q = decodeURIComponent(new URL(url).searchParams.get('q'));
    asked.push(q);
    const matches = q === 'eyad@engosoft.test' ? [{ user_id: 'x', email: 'other@x' }] : q === 'إياد' ? [{ user_id: 'p1', name: 'A', email: 'a@x' }, { user_id: 'p2', name: 'B', email: 'eyad@engosoft.test' }] : [];
    return new Response(JSON.stringify({ matches }), { status: 200 });
  };
  const options = { config: { enabled: true, base: 'https://bibo.test', key: 'k' }, fetchImpl };
  const found = await biboPersonFor({ email: 'eyad@engosoft.test', names: ['اياد'] }, options);
  assert.equal(found.user_id, 'p2', 'the record with their e-mail among the name matches');
  assert.deepEqual(asked, ['eyad@engosoft.test', 'اياد', 'أياد', 'إياد']);
  // Two records for one person (two devices, same name): one person, not a question.
  const twoDevices = async (url) => new Response(JSON.stringify({ matches: [{ user_id: 'p1', name: 'Eyad Sofian', email: 'eyad@gmail.test' }, { user_id: 'p2', name: 'Eyad Sofian', email: 'eyad@engosoft.test' }] }), { status: 200 });
  assert.equal((await biboPersonFor({ names: ['إياد'] }, { ...options, fetchImpl: twoDevices })).user_id, 'p2', 'the company e-mail record');
  // Different people by that name: a question, never a guess — with or without a known e-mail.
  const many = async () => new Response(JSON.stringify({ matches: [{ user_id: 'm1', name: 'Mohamed Ali', match: 0.8 }, { user_id: 'm2', name: 'Mohamed Saad', match: 0.8 }] }), { status: 200 });
  assert.deepEqual((await biboPersonFor({ names: ['محمد'] }, { ...options, fetchImpl: many })).ambiguous.map((row) => row.user_id), ['m1', 'm2']);
  assert.ok((await biboPersonFor({ email: 'nobody@engosoft.test', names: ['محمد'] }, { ...options, fetchImpl: many })).ambiguous);
});

test('a bare name is a brief only when Qodo knows exactly one such person', async () => {
  assert.deepEqual(bareName('Abdel-Rahman Tarek'), { name: 'Abdel-Rahman Tarek', raw: 'Abdel-Rahman Tarek', day: 'today', bare: true });
  assert.equal(bareName('عايز أعرف المبيعات عاملة إيه النهارده'), null);
  assert.equal(bareName('بعنا بكام 2026'), null);
  const one = await employeeBrief(owner, 'Omar Hassan', { deps: deps() });
  assert.match(one.text, /^\*\*عمر حسن\*\*/);
  assert.equal(await employeeBrief(owner, 'تمام', { deps: deps({ findPeople: async () => ({ matches: [], ambiguous: false }) }) }), null);
  assert.equal(await employeeBrief(owner, 'مي', { deps: deps({ findPeople: async () => ({ matches: [{ user: { name: 'مي أحمد' } }, { user: { name: 'مي حسن' } }], ambiguous: true }) }) }), null, 'a bare shared name goes to the agent, not a question');
});

test('screenshots come from the BiBo backend with the same key; without it, none', async () => {
  const { biboScreenshots, __test: biboTest } = await import('./biboAi.js');
  biboTest.reset();
  assert.deepEqual(await biboScreenshots('u1', { from: 1, to: 2 }, { env: { BIBO_AI_KEY: 'k' } }), [], 'no BIBO_WEB_URL: no images, no error');
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push({ url, auth: init.headers.Authorization });
    return new Response(JSON.stringify({ screenshots: [{ ts: 5, image_url: 'https://bibo.test/v1/agent/shots/a?sig=x' }, { ts: 6, image_url: 'http://insecure.test/b' }] }), { status: 200 });
  };
  const shots = await biboScreenshots('u1', { from: 100, to: 200 }, { env: { BIBO_WEB_URL: 'https://bibo.test/', BIBO_AI_KEY: 'k' }, fetchImpl });
  assert.equal(shots.length, 1, 'https image links only');
  assert.equal(asked[0].url, 'https://bibo.test/v1/agent/screenshots?user_id=u1&from=100&to=200&limit=500');
  assert.equal(asked[0].auth, 'Bearer k');
  const missing = await biboScreenshots('u2', { from: 1, to: 2 }, { env: { BIBO_WEB_URL: 'https://bibo.test', BIBO_AI_KEY: 'k' }, fetchImpl: async () => new Response('{"error":"not found"}', { status: 404 }) });
  assert.deepEqual(missing, [], 'a backend without the route yet: no images');
});

test('no Qodo account and the name fits two HR files: BiBo’s full name settles which HR file it is', async () => {
  const asked = [];
  const out = await employeeBrief(owner, 'اي اخبار محمد عطيه اليوم', { deps: deps({
    findPeople: async () => ({ matches: [], ambiguous: false }),
    hrCodeFor: async (_viewer, _person, name) => { asked.push(name); return name === 'محمد عطية محمد عثمان' ? '545' : null; },
    employeeSnapshot: async (_viewer, code) => ({ ...snapshot, employeeCode: code, name: { arabic: 'محمد عطية محمد عثمان' } }),
    payrollPart: async () => ({ lines: ['• المرتب في الشيت: **12,000 ج.م**.'], blocks: [] }),
    bibo: { config: { enabled: true }, personFor: async () => ({ user_id: 'b-9', name: 'Mohamed Attya Mohamed Osaman', name_ar: 'محمد عطية محمد عثمان' }), day: async () => null },
  }) });
  assert.deepEqual(asked, ['محمد عطيه', 'محمد عطية محمد عثمان']);
  assert.match(out.text, /حاضر ومتأخر/);
  assert.match(out.text, /\*\*المرتب:\*\*\n• المرتب في الشيت: \*\*12,000 ج\.م\*\*/);
});

test('salary: the payroll sheet and the latest closing, only for those who may see payroll', async () => {
  const profiles = new Map([['545', { employeeCode: '545', payroll: { baseSalary: 10000, kpiAmount: 2000, totalSalary: 12000, kpiContract: true } }]]);
  const runs = [
    { organizationId: 'org', period: '2026-11', status: 'approved', rows: [{ employeeCode: '545', lockedAmounts: { net: 11000, absence: 0, lateness: 500, overtime: 0, medical: 367, social: 297 } }] },
    { organizationId: 'org', period: '2026-12', status: 'draft', rows: [{ employeeCode: '545', baseSalary: 10000, payableDays: 30, absenceDays: 1, latePenaltyDays: 0, missingPunchDays: 0, shortMinutes: 0, medicalInsurance: 367, socialInsurance: 297 }] },
  ];
  const fakes = { organizationState: async () => ({ profiles }), find: async (_collection, keep) => runs.filter(keep) };
  const out = await payrollPart({ ...owner, organizationId: 'org' }, '545', { deps: fakes });
  assert.equal(out.lines[0], '• المرتب في الشيت: **12,000 ج.م** (أساسي 10,000 ج.م + KPI 2,000 ج.م) · عقده بـ KPI.');
  assert.match(out.lines[1], /^• تقفيل 2026-12 \(مسودة\): صافي \*\*9,003 ج\.م\*\* — خصومات: غياب 333 ج\.م، تأمين طبي 367 ج\.م، تأمينات 297 ج\.م\.$/);
  assert.deepEqual(out.blocks[0].items.map((item) => item.label), ['الأساسي', 'إجمالي المرتب', 'صافي 2026-12']);
  assert.equal(await payrollPart({ id: 'v', role: 'viewer', organizationId: 'org' }, '545', { deps: fakes }), null);
});

test('an idle BiBo day is read against Odoo first: on leave, a request waiting, a day off — or plainly not on leave', async () => {
  const today = wallClock().day;
  const shift = (days) => {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const idle = { config: { enabled: true }, personFor: async () => ({ user_id: 'b-1' }), day: async (_id, { date } = {}) => ({ ...biboDay, day: date ?? today, final: Boolean(date), metrics: { verdict: 'low', active_hours: 0.2, idle_pct: 96 }, work: { tasks: [] }, analysis: null }) };
  const withTimeOff = (timeOff, attendanceToday = { date: today, effective: 'absent' }) => async () => ({ ...snapshot, attendance: { ...snapshot.attendance, today: attendanceToday }, timeOff: { connected: true, balances: [], upcoming: [], pending: [], takenThisYear: [], onLeaveToday: null, ...timeOff } });

  // Approved leave in Odoo covering today: «إجازة», not idle, and no «ضعيف».
  const leave = await employeeBrief(owner, 'تفاصيل عمر', { deps: deps({ bibo: idle, employeeSnapshot: withTimeOff({ onLeaveToday: { type: 'Annual', from: today, to: shift(1), state: 'validate' } }) }) });
  assert.match(leave.text, /مفيش شغل على الجهاز — وده طبيعي: \*\*في إجازة النهارده\*\* \(Annual\)/);
  assert.ok(!leave.blocks.some((block) => block.tone === 'bad'));

  // Yesterday: a leave already taken covers it.
  const yesterday = await employeeBrief(owner, 'ملخص عمر امبارح', { deps: deps({ bibo: idle, employeeSnapshot: withTimeOff({ reportDay: shift(-1), onReportDay: { type: 'Sick', from: shift(-1), to: shift(-1), approved: true } }) }) });
  assert.match(yesterday.text, new RegExp(`\\*\\*في إجازة يوم ${shift(-1)}\\*\\* \\(Sick\\)`));

  // A request still waiting for approval.
  const pending = await employeeBrief(owner, 'تفاصيل عمر', { deps: deps({ bibo: idle, employeeSnapshot: withTimeOff({ pending: [{ type: 'Annual', from: today, to: today, state: 'confirm' }] }) }) });
  assert.match(pending.text, /طلب إجازة لليوم ده لسه مستني موافقة/);

  // Nothing in Odoo: said plainly that they are not on leave.
  const none = await employeeBrief(owner, 'تفاصيل عمر', { deps: deps({ bibo: idle, employeeSnapshot: withTimeOff({}) }) });
  assert.match(none.text, /مفيش نشاط كفاية على الجهاز — \*\*ومش متسجّل له إجازة النهارده في Odoo\*\*/);

  // Worked on a day of approved leave: noted, not scored «ضعيف».
  const worked = await employeeBrief(owner, 'تفاصيل عمر', { deps: deps({ employeeSnapshot: withTimeOff({ onLeaveToday: { type: 'Annual', from: today, to: today, state: 'validate' } }) }) });
  assert.ok(worked.blocks.some((block) => block.type === 'note' && /مسجّل له إجازة في Odoo/.test(block.text)));
});

test('offOn: leave beats a mission, then a pending request, then holiday and the Friday–Saturday weekend', () => {
  const base = { timeOff: { takenThisYear: [], upcoming: [], pending: [], onLeaveToday: null } };
  assert.equal(offOn(base, '2026-12-14', { today: '2026-12-14' }), null, 'a Monday with nothing');
  assert.equal(offOn(base, '2026-12-18', { today: '2026-12-14' }).kind, 'weekend', 'Friday');
  assert.equal(offOn(base, '2026-12-19', { today: '2026-12-14' }).kind, 'weekend', 'Saturday');
  assert.equal(offOn({ ...base, attendance: { today: { effective: 'holiday' } } }, '2026-12-14', { today: '2026-12-14' }).kind, 'holiday');
  const mission = { type: 'Mission', away: true, from: '2026-12-14', to: '2026-12-14' };
  assert.equal(offOn({ timeOff: { ...base.timeOff, upcoming: [mission] } }, '2026-12-14', { today: '2026-12-13' }).kind, 'away');
  const both = { timeOff: { ...base.timeOff, upcoming: [mission, { type: 'Annual', from: '2026-12-13', to: '2026-12-15' }] } };
  assert.deepEqual(offOn(both, '2026-12-14', { today: '2026-12-13' }), { kind: 'leave', type: 'Annual', from: '2026-12-13', to: '2026-12-15' });
});
