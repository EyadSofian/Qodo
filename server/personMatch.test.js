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

test('«عبد الله» with a space is «عبدالله», in Arabic and in English', () => {
  const staff = [
    { id: 'zaki', names: ['Abdullah Mohamed Fathy Zaki'] },
    { id: 'zaki-ar', names: ['عبدالله محمد فتحي زكى'] },
    { id: 'rahman', names: ['Abdelrahman Hassan'] },
    { id: 'sayed', names: ['El-Sayed Ali'] },
  ];
  const found = (query) => matchPeople(query, staff).matches.map((m) => m.id);
  assert.deepEqual(found('عبد الله زكي').sort(), ['zaki', 'zaki-ar'].sort());
  assert.deepEqual(found('Abdallah Zaky').sort(), ['zaki', 'zaki-ar'].sort());
  assert.deepEqual(found('abd el rahman'), ['rahman']);
  assert.deepEqual(found('Sayed'), ['sayed']);
});

test('ة/ه and spelling variants match; محمد is not محمود', () => {
  const staff = [
    { id: 'attia', names: ['محمد أحمد عطية', 'Mohamed Ahmed Attia'] },
    { id: 'mahmoud', names: ['محمود عطية', 'Mahmoud Atia'] },
  ];
  const found = (query) => matchPeople(query, staff).matches.map((m) => m.id);
  assert.deepEqual(found('محمد عطيه'), ['attia']);
  assert.deepEqual(found('Mohammed Atia'), ['attia']);
  assert.deepEqual(found('محمود عطيه'), ['mahmoud']);
  assert.equal(matchPeople('محمد عطيه', staff).ambiguous, false);
});

test('a name typed as first and father’s name picks the one whose name opens with it', () => {
  // Production, 2026-12-09: «محمد عطيه» matched both, and the HR half of the brief went blank.
  const staff = [
    { id: '545', names: ['محمد عطية محمد عثمان', 'Mohamed Attya Mohamed Osaman'] },
    { id: '324', names: ['محمد الشبراوي عطيه محمد', 'Muhammad Al-Shabrawi Attia Muhammad'] },
  ];
  const result = matchPeople('محمد عطيه', staff);
  assert.deepEqual(result.matches.map((m) => m.id), ['545']);
  assert.equal(result.ambiguous, false);
  assert.deepEqual(matchPeople('Mohamed Attia', staff).matches.map((m) => m.id), ['545']);
  // Both words somewhere in both names, neither opening with them: still a question.
  assert.equal(matchPeople('محمد محمد', staff).ambiguous, true);
});
