/**
 * Names across Arabic and English (shared/personMatch.js): «مي» is Mai, May
 * and «مي حسن»; several of them is a question, never a guess.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchPeople, nameSkeleton } from '../shared/personMatch.js';

const people = [
  { id: 'mai-a', names: ['Mai Ahmed', 'mai.ahmed@engosoft.com'] },
  { id: 'mai-h', names: ['Mai Hassan', 'مي حسن'] },
  { id: 'may-f', names: ['May Fathy'] },
  { id: 'mayar', names: ['Mayar Adel'] },
  { id: 'mohamed', names: ['Mohamed Khaled'] },
  { id: 'ahmed', names: ['Ahmed Fathi'] },
  { id: 'eyad', names: ['Eyad Sofian', 'eyad@engosoft.com'] },
  { id: 'sara', names: ['سارة أحمد'] },
];
const ids = (query) => matchPeople(query, people).matches.map((match) => match.id);

test('Arabic and English spellings share one skeleton', () => {
  for (const group of [['مي', 'مَي', 'Mai', 'May'], ['محمد', 'Mohamed', 'Mohammed'], ['إياد', 'Eyad'], ['سارة', 'Sara', 'Sarah'], ['يوسف', 'Youssef', 'Yousef'], ['خالد', 'Khaled']]) {
    assert.equal(new Set(group.map(nameSkeleton)).size, 1, group.join(' / '));
  }
});

test('«مي» finds every Mai and May, and says it is ambiguous', () => {
  const found = matchPeople('مي', people);
  assert.equal(found.ambiguous, true);
  assert.deepEqual(new Set(found.matches.map((m) => m.id)), new Set(['mai-a', 'mai-h', 'may-f']));
  assert.ok(!found.matches.some((m) => m.id === 'mayar'), 'Mayar is a different name');
});

test('a full name settles it, in either script', () => {
  assert.deepEqual(ids('مي حسن'), ['mai-h']);
  assert.deepEqual(ids('Mai Ahmed'), ['mai-a']);
  assert.deepEqual(ids('مي فتحي'), ['may-f'], '"th" may be ت+ح');
  assert.equal(matchPeople('مي حسن', people).ambiguous, false);
});

test('one name means a first name: «أحمد» is Ahmed, not Mai Ahmed', () => {
  assert.deepEqual(ids('أحمد'), ['ahmed']);
  assert.deepEqual(ids('محمد'), ['mohamed']);
  assert.deepEqual(ids('خالد'), ['mohamed'], 'a family name still finds someone when no first name matches');
});

test('English to Arabic too, and e-mail exactly', () => {
  assert.deepEqual(ids('Sara'), ['sara']);
  assert.deepEqual(ids('eyad@engosoft.com'), ['eyad']);
  assert.deepEqual(ids('nobody'), []);
});
