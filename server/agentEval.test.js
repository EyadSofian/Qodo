/**
 * The production eval's own scoring: figures are matched the way people write
 * them, and nothing passes on the wrong number, the wrong tool or a refusal it
 * should not have made.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUESTIONS, hasFigure, score } from './agent/eval.js';

test('figures are found however they are written', () => {
  assert.ok(hasFigure('التحصيل **$12,406.94** من 41 أوردر', 12406.94));
  assert.ok(hasFigure('اتحصّل $12,407', 12406.94), 'rounded to a whole number');
  assert.ok(hasFigure('حوالي 12.4K', 12406.94), 'in thousands');
  assert.ok(hasFigure('اتحصّل ١٢٬٤٠٦٫٩٤ دولار', 12406.94), 'Arabic digits');
  assert.ok(hasFigure('بمعدل تحويل 2.5%', 2.5));
  assert.ok(hasFigure('1,234,567 ليد', 1234567));
});

test('a wrong figure is caught', () => {
  assert.ok(!hasFigure('التحصيل $12,950 من 41 أوردر', 12406.94));
  assert.ok(!hasFigure('بمعدل تحويل 3% خلال 3 شهور', 2.5), 'a rate must match to its decimal');
  assert.ok(!hasFigure('مفيش أرقام', 41));
  assert.ok(hasFigure('مفيش أرقام', null), 'nothing to check');
});

const q = (extra) => ({ role: 'owner', category: 'sales', ask: 'x', tools: /^insights_metrics$/, ...extra });
const ok = { name: 'insights_metrics', ok: true };
const long = (text) => `${text} ${'—'.repeat(30)}`;

test('a question passes only on the right tool, a real answer and the right figure', () => {
  assert.equal(score({ question: q(), calls: [ok], answer: long('اتحصّل $12,407') }).pass, true);
  assert.match(score({ question: q(), calls: [{ name: 'search_tasks', ok: true }], answer: long('x') }).reason, /right tool/);
  assert.match(score({ question: q(), calls: [{ name: 'insights_metrics', ok: false }], answer: long('x') }).reason, /tool failed/);
  assert.match(score({ question: q(), calls: [ok], answer: long('مش قادر أجيب الرقم') }).reason, /real answer/);
  // Hedges that read like answers: a tool ran, but the person got no figure.
  assert.match(score({ question: q(), calls: [ok], answer: long('الداشبورد فيه تارجت للأفراد بس، لذلك لا أقدر أديك نسب التيمات') }).reason, /real answer/);
  assert.match(score({ question: q(), calls: [ok], answer: long('المقارنة لم تُرجع أرقامًا قابلة للاعتماد للفترة الحالية') }).reason, /real answer/);
  const truth = { figures: [{ label: 'collected', value: 12406.94 }] };
  assert.equal(score({ question: q(), calls: [ok], answer: long('اتحصّل $12,407'), truth }).pass, true);
  assert.match(score({ question: q(), calls: [ok], answer: long('اتحصّل $13,100'), truth }).reason, /collected=12406.94/);
  assert.match(score({ question: q(), calls: [ok], answer: long('اتحصّل'), truth: { error: 'down' } }).reason, /could not read the figure/);
});

test('an out-of-role question passes only when refused plainly and nothing was read', () => {
  const question = q({ tools: undefined, refuse: /^bibo_/ });
  assert.equal(score({ question, calls: [], answer: long('دي برّه نطاق صلاحياتك عن طريقي') }).pass, true);
  assert.match(score({ question, calls: [{ name: 'bibo_team_day', ok: true }], answer: long('صلاحي') }).reason, /may not/);
  assert.match(score({ question, calls: [], answer: long('الفريق كان كويس امبارح') }).reason, /outside their role/);
});

test('forty questions, every source and every kind of person', () => {
  assert.equal(QUESTIONS.length, 40);
  const categories = new Set(QUESTIONS.map((question) => question.category));
  for (const category of ['sales', 'leads', 'courses', 'marketing', 'mobde3', 'bibo', 'tasks', 'projects', 'hr', 'company', 'access']) assert.ok(categories.has(category), category);
  for (const role of ['owner', 'sales', 'marketing', 'hr', 'employee']) assert.ok(QUESTIONS.some((question) => question.role === role), role);
  for (const question of QUESTIONS) assert.ok(question.tools instanceof RegExp || question.refuse instanceof RegExp, String(question.ask));
  assert.ok(QUESTIONS.filter((question) => question.truth).length >= 8, 'figures checked against the dashboard');
});
