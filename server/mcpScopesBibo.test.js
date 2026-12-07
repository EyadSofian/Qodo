import test from 'node:test';
import assert from 'node:assert/strict';
import { appOfTool, callRefusal, cleanScopes, describeScopes, FULL_ACCESS, toolVisible } from './mcpScopes.js';

const day = { name: 'bibo_employee_day', annotations: { readOnlyHint: true } };

test('bibo_ tools belong to the BiBo dashboard', () => {
  assert.equal(appOfTool('bibo_employee_day'), 'bibo');
  assert.equal(FULL_ACCESS.bibo, null);
});

test('a key sees BiBo tools only when BiBo is granted', () => {
  assert.equal(toolVisible(cleanScopes({ qodo: null }), day), false);
  assert.match(callRefusal(cleanScopes({ qodo: null }), day, {}), /does not include bibo_employee_day/);
  assert.equal(toolVisible(cleanScopes({ bibo: null }), day), true);
  assert.equal(toolVisible(cleanScopes({ bibo: ['productivity'] }), day), true);
  assert.equal(callRefusal(cleanScopes({ bibo: ['productivity'] }), day, {}), null);
});

test('unknown BiBo sections are dropped and the scope is described', () => {
  assert.deepEqual(cleanScopes({ bibo: ['productivity', 'payroll'] }).bibo, ['productivity']);
  assert.match(describeScopes(cleanScopes({ bibo: null }), 'en').join(), /BiBo: all/);
});
