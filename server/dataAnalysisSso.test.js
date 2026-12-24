import test from 'node:test';
import assert from 'node:assert/strict';
import { jwtVerify } from 'jose';
import { issueSsoToken, verifySsoToken } from './auth.js';
import { can, canOpenApp, PERMISSIONS } from '../shared/permissions.js';

test('Data Analysis has its own SSO key, which no other app shares', async () => {
  process.env.SSO_SECRET = 'test-shared-other-app-secret';
  process.env.INSIGHTS_SSO_SECRET = 'test-dedicated-insights-secret';
  process.env.DATA_ANALYSIS_SSO_SECRET = 'test-dedicated-data-analysis-secret';
  const user = { id: 'qodo-user', name: 'Test', email: 'test@example.invalid', role: 'admin' };
  const token = await issueSsoToken(user, 'data-analysis');
  assert.equal((await verifySsoToken(token, 'data-analysis')).email, user.email);
  for (const key of ['SSO_SECRET', 'INSIGHTS_SSO_SECRET']) await assert.rejects(() => jwtVerify(token, new TextEncoder().encode(process.env[key])));
  await assert.rejects(async () => verifySsoToken(await issueSsoToken(user, 'insights'), 'data-analysis'));
});

test('Data Analysis access requires a dashboard or legacy settings grant in Engosoft', () => {
  const member = { role: 'member', organizationId: 'engosoft', appIds: ['data-analysis'] };
  const viewer = { ...member, permissions: [PERMISSIONS.DATA_ANALYSIS_VIEW] };
  const settingsManager = { ...member, permissions: [PERMISSIONS.SETTINGS_MANAGE] };

  assert.equal(canOpenApp(member, 'data-analysis'), false);
  assert.equal(canOpenApp({ ...member, appIds: null }, 'data-analysis'), false);
  assert.equal(canOpenApp(viewer, 'data-analysis'), true);
  assert.equal(can(viewer, PERMISSIONS.SETTINGS_MANAGE), false);
  assert.equal(canOpenApp({ ...viewer, status: 'disabled' }, 'data-analysis'), false);
  assert.equal(canOpenApp({ ...viewer, organizationId: 'other' }, 'data-analysis'), false);
  assert.equal(canOpenApp({ ...viewer, appIds: ['tasks'] }, 'data-analysis'), false);
  assert.equal(canOpenApp(settingsManager, 'data-analysis'), true);
  assert.equal(canOpenApp({ ...member, role: 'admin' }, 'data-analysis'), true);
});
