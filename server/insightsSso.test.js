import test from 'node:test';
import assert from 'node:assert/strict';
import { jwtVerify } from 'jose';
import { issueSsoToken, verifySsoToken } from './auth.js';
import { insightsTransport } from './insightsTransport.js';

test('Insights has its own SSO key and a fixed server-to-server destination', async () => {
  process.env.SSO_SECRET = 'test-shared-other-app-secret';
  process.env.INSIGHTS_SSO_SECRET = 'test-dedicated-insights-secret';
  const user = { id: 'qodo-user', name: 'Test', email: 'test@example.invalid', role: 'admin' };
  const insights = await issueSsoToken(user, 'insights');
  const qodo = await issueSsoToken(user, 'support');
  assert.equal((await verifySsoToken(insights, 'insights')).sub, user.id);
  assert.equal((await verifySsoToken(qodo, 'support')).sub, user.id);
  await assert.rejects(() => verifySsoToken(insights, 'support'));
  await assert.rejects(() => verifySsoToken(qodo, 'insights'));
  await assert.rejects(() => jwtVerify(insights, new TextEncoder().encode(process.env.SSO_SECRET)));
  assert.deepEqual(insightsTransport('https://not-engosoft.example/api/overview'), {});
  assert.match(insightsTransport('https://engosoft-insights-hub-production.up.railway.app/api/overview')['x-qodo-insights-service'], /^[a-f0-9]{64}$/);
});
