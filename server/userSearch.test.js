import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesUserSearch } from '../shared/userSearch.js';

const ahmed = [
  'Ahmed seddiq',
  'ahmed.sediq@engosoft.com',
  'مسؤول حملات',
  'التسويق',
  'Marketing',
  'مدير',
  'Manager',
];

test('an empty or blank query matches everyone', () => {
  assert.equal(matchesUserSearch(ahmed, ''), true);
  assert.equal(matchesUserSearch(ahmed, '   '), true);
});

test('matches name, email, department and role, case-insensitively', () => {
  assert.equal(matchesUserSearch(ahmed, 'AHMED'), true);
  assert.equal(matchesUserSearch(ahmed, 'sediq@engo'), true);
  assert.equal(matchesUserSearch(ahmed, 'marketing'), true);
  assert.equal(matchesUserSearch(ahmed, 'manager'), true);
  assert.equal(matchesUserSearch(ahmed, 'Sales'), false);
});

test('each word may come from a different field', () => {
  assert.equal(matchesUserSearch(ahmed, 'marketing manager'), true);
  assert.equal(matchesUserSearch(ahmed, 'marketing administrator'), false);
});

test('Arabic is normalised: hamza, taa marbuta, alef maqsura, diacritics, digits', () => {
  const eyad = ['إياد', 'eyad@engosoft.com', 'مُدير المدرسة', 'مصطفى', 'غرفة ٣'];
  assert.equal(matchesUserSearch(eyad, 'اياد'), true);
  assert.equal(matchesUserSearch(eyad, 'مدير'), true);
  assert.equal(matchesUserSearch(eyad, 'المدرسه'), true);
  assert.equal(matchesUserSearch(eyad, 'مصطفي'), true);
  assert.equal(matchesUserSearch(eyad, 'غرفه 3'), true);
  assert.equal(matchesUserSearch(eyad, 'محمد'), false);
});

test('missing fields are ignored', () => {
  assert.equal(matchesUserSearch(['Taha', null, undefined, ''], 'taha'), true);
});
