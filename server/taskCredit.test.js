import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  creditShareOf,
  equalCreditShares,
  isCreditSplit,
  parseCreditShares,
  resolveCreditShares,
  sameCreditShares,
} from '../shared/taskCredit.js';

test('an equal split is whole percents that add up to exactly 100', () => {
  assert.deepEqual(equalCreditShares(['a', 'b']), { a: 50, b: 50 });
  assert.deepEqual(equalCreditShares(['a', 'b', 'c']), { a: 34, b: 33, c: 33 });
  assert.deepEqual(equalCreditShares([]), {});
  for (let n = 1; n <= 8; n += 1) {
    const ids = Array.from({ length: n }, (_, index) => `u${index}`);
    const total = Object.values(equalCreditShares(ids)).reduce((sum, share) => sum + share, 0);
    assert.equal(total, 100, `${n} people`);
  }
});

test('a submitted split must name exactly the owners, each 1%+, together 100%', () => {
  assert.deepEqual(parseCreditShares({ a: 70, b: 30 }, ['a', 'b']).value, { a: 70, b: 30 });
  assert.equal(parseCreditShares({ a: 70, b: 20 }, ['a', 'b']).error, 'credit_shares_total');
  assert.equal(parseCreditShares({ a: 100, b: 0 }, ['a', 'b']).error, 'invalid_credit_share');
  assert.equal(parseCreditShares({ a: 50.5, b: 49.5 }, ['a', 'b']).error, 'invalid_credit_share');
  assert.equal(parseCreditShares({ a: 50, c: 50 }, ['a', 'b']).error, 'credit_shares_owner_mismatch');
  assert.equal(parseCreditShares({ a: 50 }, ['a', 'b']).error, 'credit_shares_owner_mismatch');
  assert.equal(parseCreditShares([50, 50], ['a', 'b']).error, 'invalid_credit_shares');
});

test('only marketing splits, and only when two or more people share the task', () => {
  assert.deepEqual(
    resolveCreditShares({ department: 'marketing', assigneeIds: ['a', 'b'] }).value,
    { a: 50, b: 50 }
  );
  assert.equal(resolveCreditShares({ department: 'marketing', assigneeIds: ['a'] }).value, null);
  assert.equal(resolveCreditShares({ department: 'hr', assigneeIds: ['a', 'b'] }).value, null);
  assert.equal(
    resolveCreditShares({ department: 'hr', assigneeIds: ['a', 'b'], requested: { a: 50, b: 50 } }).error,
    'credit_split_unsupported'
  );
});

test('a stored split is kept while the people stay, and re-split equally when they change', () => {
  const kept = resolveCreditShares({
    department: 'marketing',
    assigneeIds: ['b', 'a'],
    current: { a: 70, b: 30 },
    currentAssignees: ['a', 'b'],
  });
  assert.deepEqual(kept.value, { a: 70, b: 30 });

  const changed = resolveCreditShares({
    department: 'marketing',
    assigneeIds: ['a', 'c'],
    current: { a: 70, b: 30 },
    currentAssignees: ['a', 'b'],
  });
  assert.deepEqual(changed.value, { a: 50, c: 50 }, 'a newcomer never inherits a split nobody chose');

  const asked = resolveCreditShares({
    department: 'marketing',
    assigneeIds: ['a', 'b'],
    requested: { a: 60, b: 40 },
    current: { a: 70, b: 30 },
    currentAssignees: ['a', 'b'],
  });
  assert.deepEqual(asked.value, { a: 60, b: 40 });
});

test('a share is a fraction of the task; legacy and non-split tasks credit in full', () => {
  const split = { assigneeIds: ['a', 'b'], creditShares: { a: 70, b: 30 } };
  assert.equal(creditShareOf(split, 'a'), 0.7);
  assert.equal(creditShareOf(split, 'b'), 0.3);
  assert.equal(creditShareOf(split, 'z'), 0);
  assert.equal(isCreditSplit(split), true);

  const legacy = { assigneeIds: ['a', 'b'] };
  assert.equal(creditShareOf(legacy, 'a'), 1);
  assert.equal(isCreditSplit(legacy), false);
  assert.equal(creditShareOf({ assigneeId: 'a' }, 'a'), 1);
});

test('two splits are the same regardless of key order', () => {
  assert.equal(sameCreditShares({ a: 50, b: 50 }, { b: 50, a: 50 }), true);
  assert.equal(sameCreditShares({ a: 60, b: 40 }, { a: 50, b: 50 }), false);
  assert.equal(sameCreditShares(null, null), true);
  assert.equal(sameCreditShares(null, { a: 100 }), false);
});
