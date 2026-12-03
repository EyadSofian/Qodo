import assert from 'node:assert/strict';
import {test} from 'node:test';
import {matchesKpiSearch} from '../shared/kpiSearch.js';

test('KPI month and name filters combine and support Arabic names and workbook aliases', () => {
  const card = { period: '2026-11', subjectName: 'أحمد هِشام عبد القادر', subjectAliases: ['Ahmed Hesham'] };
  assert.equal(matchesKpiSearch(card, '2026-11', 'احمد قادر'), true);
  assert.equal(matchesKpiSearch(card, 'all', 'HESHAM Ahmed'), true);
  assert.equal(matchesKpiSearch(card, '2026-12', ''), false);
  assert.equal(matchesKpiSearch(card, '2026-11', 'Mahmoud'), false);
  assert.equal(matchesKpiSearch(card, 'all', ' '), true);
  assert.equal(matchesKpiSearch({period:'2025-11',subjectName:'Other'},'2026-11',''),false);
});
