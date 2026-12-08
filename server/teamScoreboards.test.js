/**
 * Team scoreboards: the Quality team read from a stand-in Odoo shaped like the
 * real one (no manager set on the department; the Quality Manager is the one
 * the two specialists report to), the manager's own KPI items, and who may
 * read or write.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-team-scoreboards-'));
process.env.DATA_DIR = dataDirectory;
delete process.env.DATABASE_URL;

const { PERMISSIONS: P } = await import('../shared/permissions.js');
const { __test: people } = await import('./hr/odooPeople.js');
const rules = await import('../shared/teamScoreboards.js');
const service = await import('./teamScoreboards.js');

after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

const department = (id, name, parent = null, manager = null) => ({ id, name, active: true, parent_id: parent ? [parent, 'Parent'] : false, manager_id: manager ? [manager, 'Manager'] : false });
const row = (id, code, name, departmentId, parent, extra = {}) => ({
  id, name, active: true, registration_number: code, work_email: `${name.split(' ')[0].toLowerCase()}@example.test`,
  job_title: 'Quality Control Specialist', department_id: departmentId ? [departmentId, 'Dept'] : false, parent_id: parent ? [parent, 'Manager'] : false, ...extra,
});
function indexOf(rows, departments) {
  return {
    rows,
    byId: new Map(rows.map((r) => [r.id, r])),
    byCode: people.uniqueMap(rows, (r) => r.registration_number),
    byEmail: people.uniqueMap(rows, (r) => r.work_email),
    byName: people.uniqueMap(rows, (r) => people.comparableName(r.name)),
    departments: new Map(departments.map((d) => [d.id, d])),
    departmentsLoaded: true,
  };
}

const departments = [department(2108, 'CEO'), department(2288, 'Quality Sector', 2108), department(2300, 'Quality Management Department', 2288), department(3000, 'Sales')];
const rows = [
  row(1, '1', 'Taha Aref', 2108, null, { job_title: 'CEO' }),
  row(3565, '659', 'Mohamed Magdy', 2300, 1, { job_title: 'Quality Manager' }),
  row(4099, '591', 'Martin Isaac', 2300, 3565),
  row(4150, '622', 'Seif Khaled', 2300, 3565),
  row(5000, '700', 'Old Quality', 2300, 3565, { active: false }),
  row(6000, '800', 'Sales Person', 3000, 1),
];
const index = indexOf(rows, departments);
const quality = rules.performanceTeamById('quality');
const user = (id, email, permissions, extra = {}) => ({ id, email, name: id, organizationId: 'org', status: 'active', role: 'member', permissions: [P.APPS_VIEW, ...permissions], ...extra });
const manager = user('magdy', 'mohamed@example.test', [P.HR_PERFORMANCE_TEAM_VIEW]);
const ceo = user('taha', 'taha@example.test', [P.HR_PERFORMANCE_TEAM_VIEW]);
const martin = user('martin', 'martin@example.test', []);
const outsider = user('sales', 'sales@example.test', [P.HR_PERFORMANCE_TEAM_VIEW]);
const hr = user('hr', 'hr@example.test', [P.HR_VIEW, P.HR_PERFORMANCE_REVIEW]);
const deps = { index, profiles: [] };

test('the Quality team comes from Odoo: the manager is the one the department reports to', () => {
  const ids = service.resolveTeamIds(quality, index);
  assert.equal(ids.managerId, 3565);
  assert.deepEqual([...ids.memberIds].sort(), [4099, 4150], 'inactive people and other departments stay out');
  const withManager = indexOf(rows, departments.map((d) => (d.id === 2300 ? { ...d, manager_id: [4099, 'Martin'] } : d)));
  assert.equal(service.resolveTeamIds(quality, withManager).managerId, 4099, "Odoo's own department manager wins when set");
  assert.equal(service.resolveTeamIds(quality, indexOf(rows, [department(3000, 'Sales')])), null);
  assert.equal(service.resolveTeamIds(quality, null), null);
});

test('who may read and write the team', async () => {
  const ids = service.resolveTeamIds(quality, index);
  const own = (email) => rows.find((r) => r.work_email === email);
  assert.deepEqual(service.teamAccess(manager, ids, own(manager.email), index), { view: true, edit: true, as: 'manager' });
  assert.deepEqual(service.teamAccess(ceo, ids, own(ceo.email), index), { view: true, edit: false, as: 'above' });
  assert.equal(service.teamAccess(martin, ids, own(martin.email), index).view, false, 'a member does not open the team board');
  assert.equal(service.teamAccess(outsider, ids, own(outsider.email), index).view, false);
  assert.deepEqual(service.teamAccess(hr, ids, null, index), { view: true, edit: true, as: 'hr' });
  assert.deepEqual(service.teamAccess(user('viewer', 'v@example.test', [P.HR_VIEW]), ids, null, index), { view: true, edit: false, as: 'hr' });
  assert.equal(service.teamAccess(user('admin', 'a@example.test', [], { role: 'admin' }), ids, null, index).edit, true);

  assert.deepEqual((await service.teamsFor(manager, deps)).map((team) => [team.id, team.canEdit, team.members]), [['quality', true, 2]]);
  assert.deepEqual(await service.teamsFor(outsider, deps), []);
  await assert.rejects(service.teamBoard(outsider, 'quality', {}, deps), { code: 'forbidden' });
  await assert.rejects(service.teamBoard(manager, 'nope', {}, deps), { code: 'team_not_found' });
  await assert.rejects(service.teamBoard(manager, 'quality', { month: '2099-01' }, deps), { code: 'team_scoreboard_month_invalid' });
});

test('items: cleaned, scored by hand or from actual ÷ target, never blank as zero', () => {
  const items = rules.cleanTeamItems([
    { id: 'audit', title: '  عدد المراجعات  ', details: 'مراجعة كورس\nكل أسبوع', weight: '40', target: '8', actual: '6', score: '' },
    { id: 'errors', title: 'أخطاء بعد المراجعة', weight: 30, target: '2', actual: '4', direction: 'lower', score: null },
    { id: 'report', title: 'تقرير شهري', weight: 30, target: 'في الميعاد', actual: '', score: '' },
  ]);
  assert.equal(items[0].title, 'عدد المراجعات');
  assert.equal(items[0].details, 'مراجعة كورس\nكل أسبوع');
  let scored = rules.scoreTeamScoreboard({ items });
  assert.deepEqual(scored.items.map((item) => [item.effective, item.source]), [[75, 'auto'], [50, 'auto'], [null, null]]);
  assert.equal(scored.percent, Math.round(((40 * 75 + 30 * 50) / 70) * 10) / 10, 'an unanswered item is left out, not counted as zero');
  assert.equal(scored.complete, false);
  items[2].score = 100;
  items[0].score = 90;
  scored = rules.scoreTeamScoreboard({ items });
  assert.equal(scored.items[0].source, 'manual', "the manager's score wins over the automatic one");
  assert.equal(scored.percent, 81);
  assert.equal(scored.rating.id, 'very_good');
  assert.equal(scored.complete, true);
  assert.equal(rules.scoreTeamScoreboard({ items: items.map((item) => ({ ...item, weight: 20 })) }).complete, false, 'weights must add up to 100');

  assert.throws(() => rules.cleanTeamItems([{ title: '', weight: 10 }]), { code: 'team_scoreboard_item_title_required' });
  assert.throws(() => rules.cleanTeamItems([{ title: 'x', weight: 120 }]), { code: 'team_scoreboard_item_weight_invalid' });
  assert.throws(() => rules.cleanTeamItems([{ title: 'x', weight: 10, score: 'ممتاز' }]), { code: 'team_scoreboard_item_score_invalid' });
  assert.throws(() => rules.cleanTeamItems([{ title: 'x', weight: 10, score: 101 }]), { code: 'team_scoreboard_item_score_invalid' });
  assert.throws(() => rules.cleanTeamItems('x'), { code: 'team_scoreboard_items_invalid' });
});

test('the manager writes, finalises and reopens a month; the next month starts from his items', async () => {
  const month = '2026-11';
  const items = [
    { id: 'audit', title: 'عدد المراجعات', details: 'كل كورس قبل النشر', weight: 60, target: '10', actual: '9', score: '' },
    { id: 'report', title: 'تقرير الجودة', weight: 40, target: 'قبل يوم 5', actual: 'يوم 3', score: 100 },
  ];
  await assert.rejects(service.saveTeamScoreboard(ceo, 'quality', 4099, month, { items }, deps), { code: 'forbidden' }, 'above the manager reads only');
  await assert.rejects(service.saveTeamScoreboard(manager, 'quality', 6000, month, { items }, deps), { code: 'team_member_not_found' });
  await assert.rejects(service.saveTeamScoreboard(manager, 'quality', 3565, month, { items }, deps), { code: 'team_member_not_found' }, 'the manager does not score himself');

  const saved = await service.saveTeamScoreboard(manager, 'quality', 4099, month, { items, summary: 'شهر كويس' }, deps);
  assert.equal(saved.status, 'draft');
  assert.equal(saved.percent, 94);
  assert.equal(saved.complete, true);

  await assert.rejects(service.saveTeamScoreboard(manager, 'quality', 4099, month, { items, expectedUpdatedAt: '2000-01-01' }, deps), { code: 'team_scoreboard_conflict' });
  const final = await service.setTeamScoreboardStatus(manager, 'quality', 4099, month, 'final', deps);
  assert.equal(final.status, 'final');
  await assert.rejects(service.saveTeamScoreboard(manager, 'quality', 4099, month, { items }, deps), { code: 'team_scoreboard_final' });
  await assert.rejects(service.deleteTeamScoreboard(manager, 'quality', 4099, month, deps), { code: 'team_scoreboard_final' });

  await service.saveTeamScoreboard(manager, 'quality', 4150, month, { items: [{ title: 'x', weight: 50 }] }, deps);
  await assert.rejects(service.setTeamScoreboardStatus(manager, 'quality', 4150, month, 'final', deps), { code: 'team_scoreboard_incomplete' });

  const board = await service.teamBoard(ceo, 'quality', { month: '2026-12' }, deps);
  assert.equal(board.canEdit, false);
  assert.equal(board.manager.odooId, 3565);
  const martinRow = board.members.find((member) => member.person.odooId === 4099);
  assert.equal(martinRow.scoreboard, null);
  assert.equal(martinRow.startFrom.month, month);
  assert.deepEqual(martinRow.startFrom.items.map((item) => [item.title, item.weight, item.target, item.actual, item.score]), [['عدد المراجعات', 60, '10', '', null], ['تقرير الجودة', 40, 'قبل يوم 5', '', null]]);
  assert.deepEqual(martinRow.history, [{ month, status: 'final', percent: 94 }]);

  const november = await service.teamBoard(manager, 'quality', { month }, deps);
  assert.deepEqual(november.summary, { people: 2, started: 2, final: 1, average: 94 });

  const reopened = await service.setTeamScoreboardStatus(manager, 'quality', 4099, month, 'draft', deps);
  assert.equal(reopened.status, 'draft');
  await service.deleteTeamScoreboard(hr, 'quality', 4150, month, deps);
  assert.equal((await service.teamBoard(hr, 'quality', { month }, deps)).summary.started, 1);
});
