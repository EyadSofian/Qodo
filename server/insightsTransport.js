import { createHmac } from 'node:crypto';

const INSIGHTS_ORIGIN = 'https://engosoft-insights-hub-production.up.railway.app';

/** Do not forward this internal credential to app-registry URLs or redirects. */
export function insightsTransport(url) {
  const secret = process.env.INSIGHTS_SSO_SECRET?.trim();
  if (!secret || new URL(url).origin !== INSIGHTS_ORIGIN) return {};
  return {
    'x-qodo-insights-service': createHmac('sha256', secret).update('qodo-insights-service-v1').digest('hex'),
  };
}
