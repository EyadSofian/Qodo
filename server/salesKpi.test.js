import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SALES_KPI_RULES,
  adminKpi,
  buildSalesKpiBoard,
  callsPart,
  effectiveRoles,
  groupKpi,
  repKpi,
  salesKpiRange,
} from '../shared/salesKpi.js';
import { cleanRole, codeResolver, rosterMembers, salesKpiBoard } from './salesKpi.js';

const HOUR = 3600;

test('the rules are the ones the sales manager gave: 50/50, 2 hours a day, 80% settles the month', () => {
  assert.equal(SALES_KPI_RULES.callsWeight + SALES_KPI_RULES.targetWeight, 100);
  assert.equal(SALES_KPI_RULES.dailyCallHours, 2);
  assert.equal(SALES_KPI_RULES.fullScoreAt, 80);
});

test('a salesperson: calls half is talk hours per day at work against 2, target half is achievement', () => {
  // 1.5 h a day over 20 days, 65% of target → 37.5 + 32.5 = 70.
  const kpi = repKpi({ talkSeconds: 1.5 * HOUR * 20, presentDays: 20, target: 8000, achievement: 65 });
  assert.equal(kpi.callsPoints, 37.5);
  assert.equal(kpi.targetPoints, 32.5);
  assert.equal(kpi.percent, 70);
  assert.equal(kpi.averageDailyHours, 1.5);
  assert.equal(kpi.exception, false);
  assert.deepEqual(kpi.missing, []);
});

test('each half is capped: more than 2 hours or more than 100% earns no extra', () => {
  const kpi = repKpi({ talkSeconds: 3 * HOUR * 10, presentDays: 10, target: 5000, achievement: 79 });
  assert.equal(kpi.callsPoints, 50);
  assert.equal(kpi.targetPoints, 39.5);
  assert.equal(kpi.percent, 89.5);
});

test('80% of target or more is 100% of the KPI, whatever the calls', () => {
  for (const achievement of [80, 95, 130]) {
    const kpi = repKpi({ talkSeconds: 0, presentDays: 20, target: 8000, achievement });
    assert.equal(kpi.percent, 100, `${achievement}%`);
    assert.equal(kpi.exception, true);
  }
  // Even with no calls data at all: the exception settles the month.
  const noCalls = repKpi({ talkSeconds: null, presentDays: 0, target: 8000, achievement: 81 });
  assert.equal(noCalls.percent, 100);
  assert.deepEqual(noCalls.missing, []);
  // 79.99 is not 80.
  assert.notEqual(repKpi({ talkSeconds: 0, presentDays: 20, target: 8000, achievement: 79.99 }).percent, 100);
});

test('what cannot be measured is unknown, not zero', () => {
  assert.deepEqual(callsPart({ talkSeconds: null, presentDays: 10 }), { points: null, averageDailyHours: null, reason: 'no_calls_data' });
  assert.equal(callsPart({ talkSeconds: 5000, presentDays: 0 }).reason, 'no_attendance');
  const noQuota = repKpi({ talkSeconds: 2 * HOUR * 5, presentDays: 5, target: 0, achievement: null });
  assert.equal(noQuota.percent, null);
  assert.equal(noQuota.callsPoints, 50);
  assert.deepEqual(noQuota.missing, ['no_target']);
  // A real 0% achievement against a real quota is a measured zero.
  const zero = repKpi({ talkSeconds: 2 * HOUR * 5, presentDays: 5, target: 4500, achievement: 0 });
  assert.equal(zero.percent, 50);
});

test('leaders and supervisors take their group achievement, with the same 80% exception', () => {
  assert.deepEqual(groupKpi(63.4), { percent: 63.4, exception: false, missing: [] });
  assert.deepEqual(groupKpi(80), { percent: 100, exception: true, missing: [] });
  assert.equal(groupKpi(null).percent, null);
});

test('admins take the department total with no exception, capped at 100', () => {
  assert.deepEqual(adminKpi(85), { percent: 85, exception: false, missing: [] });
  assert.equal(adminKpi(120).percent, 100);
});

test('the month range stops at today while the month is running', () => {
  assert.deepEqual(salesKpiRange('2026-12', '2026-12-08'), { from: '2026-12-01', to: '2026-12-08', complete: false });
  assert.deepEqual(salesKpiRange('2026-11', '2026-12-08'), { from: '2026-11-01', to: '2026-11-30', complete: true });
  assert.equal(salesKpiRange('2027-01', '2026-12-08'), null);
  assert.equal(salesKpiRange('2026-13', '2026-12-08'), null);
});

test('roles: defaults, then sales admins by job title, then HR overrides win', () => {
  const people = [
    { code: '423', title: 'Sales Admin' },
    { code: '354', title: 'Sales Admin' },
    { code: '646', title: 'Telesales' },
  ];
  const roles = effectiveRoles({ '354': { role: 'none' }, '646': { role: 'leader', team: 'ahmed-saeed' } }, people);
  assert.equal(roles.get('64').role, 'supervisor');
  assert.equal(roles.get('64').unit, 'bahaa');
  assert.equal(roles.get('423').role, 'admin');
  assert.equal(roles.get('423').source, 'title');
  assert.equal(roles.get('354').role, 'none');
  assert.equal(roles.get('646').team, 'ahmed-saeed');
  assert.equal(roles.get('646').source, 'settings');
});

test('role overrides are validated', () => {
  assert.equal(cleanRole(null), null);
  assert.deepEqual(cleanRole({ role: 'admin' }), { role: 'admin' });
  assert.deepEqual(cleanRole({ role: 'leader', team: 'nader-aziz' }), { role: 'leader', team: 'nader-aziz' });
  assert.throws(() => cleanRole({ role: 'leader' }), /sales_kpi_team_required/);
  assert.throws(() => cleanRole({ role: 'supervisor', unit: 'Bad Unit!' }), /sales_kpi_unit_required/);
  assert.throws(() => cleanRole({ role: 'boss' }), /sales_kpi_role_invalid/);
});

function odooIndex(rows) {
  const byCode = new Map(rows.map((row) => [String(Number(row.registration_number)), row]));
  return {
    rows,
    byId: new Map(rows.map((row) => [row.id, row])),
    byCode,
    byEmail: new Map(rows.filter((row) => row.work_email).map((row) => [row.work_email.toLowerCase(), row])),
    byName: new Map(rows.map((row) => [row.name.toLowerCase(), row])),
  };
}

test('Hub ids resolve to employee codes: the code itself, an e-mail, an Odoo record id, an exact short name', () => {
  const index = odooIndex([
    { id: 1, name: 'Sara Abdullah Ahmed Ali', registration_number: '646', work_email: 'sara.abdullah@engosoft.com', active: true },
    { id: 4290, name: 'Ziad Ashraf Abdelwahab', registration_number: '666', work_email: '', active: true },
    { id: 7, name: 'Solaf Ali Mostafa Kamal', registration_number: '654', work_email: '', active: true },
    { id: 8, name: 'Mona Ali Hassan One', registration_number: '700', work_email: '', active: true },
    { id: 9, name: 'Mona Ali Hassan Two', registration_number: '701', work_email: '', active: true },
  ]);
  const resolve = codeResolver({ index, presentCodes: new Set(['338']) });
  assert.equal(resolve('338', 'Basma'), '338');
  assert.equal(resolve('0338', 'Basma'), '338');
  assert.equal(resolve('sara.abdullah@engosoft.com', 'Sara Abdullah Ahmed'), '646');
  assert.equal(resolve('4290', 'Ziad Ashraf Abdelwahab'), '666');
  assert.equal(resolve('workbook:solaf-ali', 'Solaf Ali Mostafa'), '654');
  // Two people share the short name: nobody is guessed.
  assert.equal(resolve('workbook:mona', 'Mona Ali Hassan'), null);
});

const UNITS = {
  target: 20000,
  paidRevenue: 9000,
  achievement: 45,
  standalone: [],
  unassigned: [{ employeeId: '900', name: 'Loose One', target: 1000, paidRevenue: 0, achievement: 0 }],
  units: [{
    key: 'bahaa', nameAr: 'وحدة بهاء', nameEn: "Bahaa's Unit", target: 19000, paidRevenue: 9000, achievement: 47.37,
    leaders: [
      { key: 'bahaa-ramadan', nameAr: 'فريق بهاء', nameEn: 'Bahaa team', target: 8000, paidRevenue: 7000, achievement: 87.5, members: [
        { employeeId: '338', name: 'Basma', target: 8000, paidRevenue: 7000, achievement: 87.5 },
      ] },
      { key: 'ahmed-saeed', nameAr: 'فريق أحمد سعيد', nameEn: 'Ahmed team', target: 11000, paidRevenue: 2000, achievement: 18.18, members: [
        { employeeId: '635', name: 'Mustafa', target: 6000, paidRevenue: 2000, achievement: 33.33 },
        { employeeId: 'workbook:x', name: 'Nobody Known', target: 5000, paidRevenue: 0, achievement: 0 },
        { employeeId: '595', name: 'Ahmed Saeed', target: null, paidRevenue: 500, achievement: null, leaderPersonalSales: true },
      ] },
    ],
  }],
};
const AGENTS = [
  { target: { employeeId: '338' }, talkSeconds: 2 * HOUR * 4 },
  { target: { employeeId: '635' }, talkSeconds: 1 * HOUR * 4 },
];

test('the roster: every quota holder placed in their unit and team, with their talk time', () => {
  const members = rosterMembers({ agents: AGENTS, targetUnits: UNITS }, (id) => (/^\d+$/.test(id) ? id : null));
  assert.deepEqual(members.map((member) => [member.employeeId, member.unit, member.team, member.talkSeconds]), [
    ['338', 'bahaa', 'bahaa-ramadan', 8 * HOUR],
    ['635', 'bahaa', 'ahmed-saeed', 4 * HOUR],
    ['workbook:x', 'bahaa', 'ahmed-saeed', null],
    ['900', null, null, null],
  ]);
});

test('the board: reps, a leader on their team, a supervisor on their unit, admins on the department', () => {
  const members = rosterMembers({ agents: AGENTS, targetUnits: UNITS }, (id) => (/^\d+$/.test(id) ? id : null));
  const people = ['338', '635', '595', '64', '423', '900'].map((code) => ({ code, name: `P${code}`, title: code === '423' ? 'Sales Admin' : '', presentDays: 4 }));
  const board = buildSalesKpiBoard({ units: UNITS, members, people, roles: effectiveRoles({}, people) });
  const byCode = new Map(board.rows.map((row) => [row.code ?? row.employeeId, row]));
  assert.equal(byCode.get('338').percent, 100); // 87.5% ≥ 80
  assert.equal(byCode.get('635').percent, 25 + 16.67); // 1 h/day → 25; 33.33% → 16.67
  assert.equal(byCode.get('595').role, 'leader');
  assert.equal(byCode.get('595').percent, 18.18);
  assert.equal(byCode.get('64').role, 'supervisor');
  assert.equal(byCode.get('64').percent, 47.37);
  assert.equal(byCode.get('423').role, 'admin');
  assert.equal(byCode.get('423').percent, 45);
  assert.ok(byCode.get('workbook:x').missing.includes('no_employee_code'));
  // A leader's personal sales never make them a rep with a phantom quota.
  assert.equal(board.rows.filter((row) => row.code === '595').length, 1);
  assert.equal(board.rows[0].role, 'supervisor');
  assert.equal(board.summary.fullByException, 1);
});

test('the board endpoint narrows rows to who the viewer may see, and hides totals from a self-only viewer', async () => {
  const deps = {
    settings: { roles: {} },
    index: null,
    fetchTeams: async () => ({ agents: AGENTS, targetUnits: UNITS, fetchedAt: 'now' }),
    presence: async () => [{ code: '338', name: 'Basma', title: '', active: true, presentDays: 4 }],
  };
  const user = { id: 'u1', role: 'member', organizationId: 'org-x' };
  const all = await salesKpiBoard(user, { month: '2026-11' }, { ...deps, viewer: { all: true, selfOnly: false } });
  assert.ok(all.rows.length > 2);
  assert.equal(all.department.achievement, 45);
  const self = await salesKpiBoard(user, { month: '2026-11' }, { ...deps, viewer: { all: false, selfOnly: true, codes: new Set(['338']) } });
  assert.deepEqual(self.rows.map((row) => row.code), ['338']);
  assert.equal(self.department, null);
  assert.deepEqual(self.units, []);
  assert.deepEqual(self.unresolved, []);
  await assert.rejects(salesKpiBoard(user, { month: 'nope' }, deps), /sales_kpi_month_invalid/);
});

test('attendance being down does not take the board down', async () => {
  const board = await salesKpiBoard({ id: 'u', role: 'admin' }, { month: '2026-11' }, {
    viewer: { all: true, selfOnly: false },
    settings: { roles: {} },
    index: null,
    fetchTeams: async () => ({ agents: AGENTS, targetUnits: UNITS, fetchedAt: 'now' }),
    presence: async () => { throw new Error('down'); },
  });
  assert.equal(board.attendanceConnected, false);
  const basma = board.rows.find((row) => row.code === '338');
  assert.equal(basma.percent, 100); // the exception needs no attendance
  const mustafa = board.rows.find((row) => row.code === '635');
  assert.equal(mustafa.percent, null);
  assert.ok(mustafa.missing.includes('no_attendance'));
});
