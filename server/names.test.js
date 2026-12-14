/**
 * Names in Arabic and English (2026-12-14): «بيطلّع أسامي غلط، زي شاهندة».
 * One directory per person — HR's spelling, the Qodo account, BiBo, and the
 * owner's corrections — so Mosaed never spells a name on its own.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qodo-names-'));
delete process.env.DATABASE_URL;

const { buildNameDirectory, personByName, withPersonNames, annotateToolOutput, nameGaps, setNameSpelling, resetNames, arabicNameOf } = await import('./agent/names.js');

const profiles = [
  { employeeCode: '0101', nameArabic: 'شاهندة محمد علي', nameEnglish: 'Shahenda Mohamed Ali', companyEmail: 'shahenda.m@engosoft.com', linkedUserId: 'u-sh' },
  { employeeCode: '0102', nameArabic: 'سلاف أحمد', nameEnglish: '', companyEmail: '', linkedUserId: null },
  { employeeCode: '0103', nameArabic: 'محمد عطية محمد عثمان', nameEnglish: 'Mohamed Attia', companyEmail: 'm.attia@engosoft.com', linkedUserId: null },
];
const users = [
  { id: 'u-sh', name: 'Shahenda Mohamed', email: 'shahenda.m@engosoft.com' },
  { id: 'u-om', name: 'Omar Hassan', email: 'omar@engosoft.com' },
];
const bibo = [
  // BiBo's Arabic is a guess, and here a wrong one.
  { user_id: 'b-1', name: 'Shahenda Mohamed', name_ar: 'شاهيندا محمد', email: 'shahenda.m@engosoft.com' },
  { user_id: 'b-2', name: 'Sulaf Ahmed', name_ar: 'سولاف احمد' },
  { user_id: 'b-3', name: 'Karim Adel', name_ar: 'كريم عادل' },
];

test('HR\'s Arabic spelling wins over BiBo\'s guess; each person has both names', () => {
  const directory = buildNameDirectory({ profiles, users, bibo });
  const shahenda = personByName(directory, { biboId: 'b-1' });
  assert.equal(shahenda.ar, 'شاهندة محمد علي');
  assert.equal(shahenda.en, 'Shahenda Mohamed Ali');
  assert.equal(personByName(directory, { name: 'Shahenda Mohamed' }), shahenda);
  assert.equal(personByName(directory, { name: 'شاهيندا محمد' }), shahenda, 'BiBo\'s wrong spelling still finds her');
  // BiBo row without e-mail joined by the name: «Sulaf Ahmed» is «سلاف أحمد».
  const sulaf = personByName(directory, { biboId: 'b-2' });
  assert.equal(sulaf.ar, 'سلاف أحمد');
  assert.equal(sulaf.en, 'Sulaf Ahmed');
  // Only in BiBo: its Arabic is all there is, and it is marked a guess.
  assert.equal(personByName(directory, { biboId: 'b-3' }).arSource, 'bibo');
  // An English-only account and no HR file: no Arabic is invented.
  assert.equal(personByName(directory, { userId: 'u-om' }).ar, '');
  assert.equal(arabicNameOf(directory, { userId: 'u-om' }), 'Omar Hassan');
});

test('every name in a BiBo answer gets the right Arabic and English beside it', () => {
  const directory = buildNameDirectory({ profiles, users, bibo });
  const answer = { day: '2026-12-14', employees: [{ user_id: 'b-1', name: 'Shahenda Mohamed', name_ar: 'شاهيندا محمد', idle_pct: 90 }, { user_id: 'b-9', name: 'Nobody Known' }] };
  const out = withPersonNames(answer, directory);
  assert.equal(out.employees[0].name_ar, 'شاهندة محمد علي');
  assert.equal(out.employees[0].name_en, 'Shahenda Mohamed Ali');
  assert.equal(out.employees[0].idle_pct, 90);
  assert.equal(out.employees[1].name_ar, undefined, 'someone unknown is left as BiBo wrote them');
  assert.equal(annotateToolOutput(JSON.stringify(answer), directory).employees[0].name_ar, 'شاهندة محمد علي');
  assert.equal(annotateToolOutput('plain text', directory), 'plain text');
});

test('the people to check: no Arabic name, or only BiBo\'s guess', () => {
  const gaps = nameGaps(buildNameDirectory({ profiles, users, bibo }));
  assert.deepEqual(gaps.map((gap) => gap.english), ['Karim Adel', 'Omar Hassan']);
});

test('the owner corrects a spelling and it sticks; others may not', async () => {
  resetNames();
  const deps = {
    organizationState: async () => ({ profiles: new Map(profiles.map((profile) => [profile.employeeCode, profile])) }),
    users: async () => users,
    bibo: async () => bibo,
  };
  const saved = [];
  const owner = { id: 'o1', role: 'admin' };
  const write = { ...deps, overrides: async () => saved, find: async () => [], create: async (_collection, doc) => saved.push(doc), store: { update: async () => {} } };
  const out = await setNameSpelling(owner, { name: 'Karim Adel', arabic: 'كريم عادل حسين' }, { deps: write });
  assert.equal(out.saved, true);
  assert.equal(saved[0].ar, 'كريم عادل حسين');
  resetNames();
  const directory = buildNameDirectory({ profiles, users, bibo, overrides: saved });
  assert.equal(personByName(directory, { biboId: 'b-3' }).ar, 'كريم عادل حسين');
  assert.equal(personByName(directory, { biboId: 'b-3' }).arSource, 'corrected');

  const member = { id: 'm1', role: 'member', permissions: [] };
  assert.equal((await setNameSpelling(member, { name: 'Karim Adel', arabic: 'كريم' }, { deps: write })).saved, false);
  assert.equal((await setNameSpelling(owner, { name: 'Karim Adel', arabic: 'Kareem' }, { deps: write })).saved, false, 'Arabic must be Arabic');
  assert.match((await setNameSpelling(owner, { name: 'Zed Nobody', arabic: 'زيد' }, { deps: write })).error, /Nobody/);
});
