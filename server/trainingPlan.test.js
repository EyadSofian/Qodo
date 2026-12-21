/**
 * The yearly plan: what a published file must look like, how the page reads it,
 * and — against a running server — who may read it and who may publish it.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterRounds, holidaysInMonth, movedCourses, packLanes, roundsByMonth, validatePlan, yearSpan } from '../shared/trainingPlan.js';

const round = (id, start, end, extra = {}) => ({
  id, series: 'PMP', family: 'Management', status: 'proposed', start, end, days: [5, 1], time: '19:00', instructor: 'First Person',
  gap: 35, registered: null, expected: 40, note: '', courses: [{ name: 'PMP Course', start, end, lectures: 12 }], ...extra,
});
const plan = (extra = {}) => ({
  version: 1, year: 2027, dataAsOf: '2026-12-22', series: ['PMP', 'CFM'],
  rounds: [
    round('E1', '2026-12-08', '2027-01-16', { status: 'existing', courses: [{ name: 'PMP Course', code: 'E1', start: '2026-12-08', end: '2027-01-16', lectures: 12, oldStart: '2026-12-01', oldEnd: '2027-01-16' }] }),
    round('PMP-01', '2027-01-10', '2027-02-20', { courses: [{ name: 'PMP Course', code: 'E2', start: '2027-01-10', end: '2027-02-20', lectures: 12, unscheduled: true }] }),
    round('CFM-01', '2027-03-01', '2027-04-01', { series: 'CFM', instructor: 'Second Person' }),
  ],
  holidays: [{ name: 'رمضان', start: '2027-02-08', end: '2027-03-08', country: null, closed: false }],
  instructors: [{ name: 'First Person', months: Array(12).fill(3), parallel: 2, usual: 2 }],
  clashes: [], gaps: [], notPlanned: [], ...extra,
});
const rejects = (input, detail) => assert.throws(() => validatePlan(input), (error) => error.status === 400 && error.detail === detail);

test('a plan is rebuilt from known fields; a malformed one names the field', () => {
  const clean = validatePlan({ ...plan(), secret: 'x', rounds: plan().rounds.map((r) => ({ ...r, html: '<b>' })) });
  assert.equal('secret' in clean, false);
  assert.equal('html' in clean.rounds[0], false);
  assert.equal(clean.rounds[1].note, null);
  rejects(null, 'version');
  rejects(plan({ version: 2 }), 'version');
  rejects(plan({ rounds: [] }), 'rounds');
  rejects(plan({ rounds: [round('A', '2027-02-30', '2027-03-01')] }), 'rounds[0].start');
  rejects(plan({ rounds: [round('A', '2027-03-02', '2027-03-01')] }), 'rounds[0].end');
  rejects(plan({ rounds: [round('A', '2027-03-01', '2027-03-02'), round('A', '2027-03-01', '2027-03-02')] }), 'rounds[1].id');
  rejects(plan({ rounds: [round('A', '2027-03-01', '2027-03-02', { days: [7] })] }), 'rounds[0].days');
  rejects(plan({ rounds: [round('A', '2027-03-01', '2027-03-02', { status: 'approved' })] }), 'rounds[0].status');
  rejects(plan({ instructors: [{ name: 'x', months: [1], parallel: 1, usual: 1 }] }), 'instructors[0].months');
});

test('no round is lost between the months, and the filters compose', () => {
  const rounds = plan().rounds;
  const months = roundsByMonth(rounds, 2027);
  assert.deepEqual(months.map((m) => m.length), [2, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(filterRounds(rounds, { q: 'pmp first' }).map((r) => r.id), ['E1', 'PMP-01']);
  assert.deepEqual(filterRounds(rounds, { series: 'CFM', instructor: 'First Person' }), []);
  assert.equal(holidaysInMonth(plan().holidays, 2027, 3).length, 1);
  assert.equal(holidaysInMonth(plan().holidays, 2027, 4).length, 0);
  assert.deepEqual(movedCourses(rounds).map((m) => m.course.code), ['E1', 'E2']);
});

test('the year view clips to the year and never stacks two bars', () => {
  const rounds = plan().rounds;
  assert.equal(yearSpan('2026-12-08', '2027-01-16', 2027).offset, 0);
  assert.equal(yearSpan('2027-01-01', '2027-12-31', 2027).width, 100);
  assert.equal(yearSpan('2026-01-01', '2026-02-01', 2027).width, 0);
  const lanes = packLanes(rounds);
  assert.equal(lanes.flat().length, rounds.length);
  for (const lane of lanes) for (let i = 1; i < lane.length; i += 1) assert.ok(lane[i - 1].end < lane[i].start);
});

/* ── the app ─────────────────────────────────────────────────────── */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 49_000 + Math.floor(Math.random() * 2_000);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let directory;
let server;

before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qodo-training-plan-test-'));
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env, DATA_DIR: directory, PORT: String(PORT), DATABASE_URL: '', ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'AdminPass123!',
      SESSION_SECRET: 'training-plan-test-session-secret-123456', SSO_SECRET: 'training-plan-test-sso-secret-1234567890',
      OPENAI_API_KEY: '', GOOGLE_CLIENT_ID: '', ODOO_URL: '', ODOO_DB: '', ODOO_LOGIN: '', ODOO_API_KEY: '',
    },
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await fetch(`${ORIGIN}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Training plan test server did not start.');
});

after(async () => {
  server?.kill();
  if (directory?.startsWith(os.tmpdir())) await fs.rm(directory, { recursive: true, force: true });
});

async function request(pathname, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(`${ORIGIN}/api${pathname}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, data: await response.json().catch(() => null), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

test('signed-in readers see it, only events.manage_layout publishes, and it needs no Odoo', async () => {
  const login = async (email, password) => (await request('/auth/login', { method: 'POST', body: { email, password } })).cookie;
  const admin = await login('admin@test.local', 'AdminPass123!');
  const created = await request('/users', { method: 'POST', cookie: admin, body: { name: 'Member', email: 'member@test.local', password: 'Member123!', role: 'member', department: 'sales' } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const member = await login('member@test.local', 'Member123!');

  assert.equal((await request('/events/plan')).status, 401);
  const empty = await request('/events/plan', { cookie: member });
  assert.deepEqual([empty.status, empty.data.plan, empty.data.canManage], [200, null, false]);
  assert.equal((await request('/events/plan', { method: 'PUT', body: plan(), cookie: member })).status, 403);

  const broken = await request('/events/plan', { method: 'PUT', body: plan({ year: 'x' }), cookie: admin });
  assert.deepEqual([broken.status, broken.data.error, broken.data.detail], [400, 'plan_invalid', 'year']);
  assert.equal((await request('/events/plan', { method: 'PUT', body: plan(), cookie: admin })).data.revision, 1);
  assert.equal((await request('/events/plan', { method: 'PUT', body: plan({ notPlanned: ['RMP'] }), cookie: admin })).data.revision, 2);
  assert.equal((await request('/events/plan', { method: 'PUT', body: plan({ year: 2026 }), cookie: admin })).data.revision, 1);

  const latest = await request('/events/plan', { cookie: member });
  assert.deepEqual([latest.data.plan.year, latest.data.plan.notPlanned, latest.data.years], [2027, ['RMP'], [2027, 2026]]);
  assert.equal((await request('/events/plan?year=2026', { cookie: member })).data.plan.year, 2026);
  assert.equal((await request('/events/plan?year=2030', { cookie: member })).data.plan, null);
});
