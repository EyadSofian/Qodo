/**
 * Mosaed asks Odoo's CRM AI (engo_crm_ai) about customers and follow-ups, as the person asking.
 *
 * Odoo answers by e-mail: it finds that person's Odoo account and computes the answer with their own access, so a
 * salesperson sees their own opportunities only, and never scores or weak points (those are for management and the
 * Quality team). Nothing here can change anything in Odoo.
 *
 *   ODOO_CRM_ASK_URL   https://<odoo>/engo_crm_ai/mosaed/ask/<database>
 *   CRM_BRIDGE_SECRET  shared with Odoo (engo_crm_ai.mosaed_secret); also signs Odoo's events (../crmBridge.js)
 */

import { signCrm } from '../crmBridge.js';

export function crmAskConfig(env = process.env) {
  const url = String(env.ODOO_CRM_ASK_URL || '').trim();
  const secret = String(env.CRM_BRIDGE_SECRET || '').trim();
  return { enabled: Boolean(url && secret), url, secret };
}

export async function askCrm(user, op, args = {}, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const config = crmAskConfig(env);
  if (!config.enabled) return { error: 'The CRM link is not configured (ODOO_CRM_ASK_URL / CRM_BRIDGE_SECRET).' };
  if (!user?.email) return { error: 'Your Qodo account has no e-mail to find you in Odoo.' };
  const url = new URL(config.url);
  const body = Buffer.from(JSON.stringify({ email: user.email, op, args }));
  const ts = String(Math.floor(Date.now() / 1000));
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Engo-Timestamp': ts, 'X-Engo-Signature': signCrm(config.secret, ts, Buffer.concat([Buffer.from(url.pathname), body])) },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return { error: `Odoo answered HTTP ${response.status}` };
  return response.json();
}

export function crmTools({ ask = askCrm } = {}) {
  if (!crmAskConfig().enabled) return [];
  return [
    {
      name: 'crm_my_followups_today',
      title: 'My customer follow-ups today',
      description:
        "The signed-in salesperson's customer follow-ups for today from Odoo CRM: times agreed with customers, follow-up plan calls (and late ones), reminders. Use for «عندي إيه النهارده؟», «مين المفروض أكلمه النهارده», «مواعيدي مع العملاء».",
      inputSchema: { type: 'object', properties: {} },
      run: (_args, { user }) => ask(user, 'my_today'),
    },
    {
      name: 'crm_customer_brief',
      title: 'What happened with a customer',
      description:
        'What happened with one customer in Odoo CRM, from the AI call summaries: the 3-line summary, goals and agreed activities, what happens next, the last calls, follow-up state. Search by customer name, phone or opportunity name. Use for «إيه آخر حاجة مع العميل فلان؟», «العميل ده قال إيه؟».',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Customer name, phone number or opportunity name.' } },
        required: ['query'],
      },
      run: (args, { user }) => ask(user, 'lead_brief', { query: String(args?.query || '').slice(0, 120) }),
    },
    {
      name: 'crm_missed_followups',
      title: 'Missed customer follow-ups',
      description:
        'Management and Quality only: customer follow-ups that were missed or never booked, with the salesperson, customer and what was expected. Use for «مين فاته متابعات؟», «المتابعات المتأخرة».',
      inputSchema: { type: 'object', properties: {} },
      run: (_args, { user }) => ask(user, 'missed_followups'),
    },
    {
      name: 'crm_call_quality',
      title: 'Call quality by salesperson',
      description:
        "Management and Quality only: quality reviews of sales calls (accuracy, Critical / Needs Coaching count, most failed criteria) per salesperson over the last N days. Use for «أداء فلان في المكالمات», «مين محتاج كوتشينج».",
      inputSchema: {
        type: 'object',
        properties: {
          salesperson: { type: 'string', description: 'Part of the salesperson name; empty = everyone.' },
          days: { type: 'integer', minimum: 1, maximum: 180 },
        },
      },
      run: (args, { user }) => ask(user, 'quality_summary', { salesperson: args?.salesperson || '', days: args?.days || 30 }),
    },
  ];
}
