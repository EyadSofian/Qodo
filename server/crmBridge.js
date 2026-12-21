/**
 * POST /api/crm-bridge/event — Odoo's CRM AI (module engo_crm_ai) telling «مساعد» what happened with a customer,
 * so Mosaed tells the right people: the salesperson (an agreed follow-up, the morning list, "your appointment is in
 * 30 minutes", a call that ended with nothing booked, a customer who did not answer, a customer who decided, a missed
 * follow-up) and management — Quality, Sales Admin, Sales Managers, the team leader (a missed follow-up, nothing
 * booked after a call, "no follow-up needed", contacted after the alert, the morning summary, a quality review that
 * needs coaching). Odoo decides who; this only delivers. The full map: engo_crm_ai docs/MOSAED_CRM_MAP.md.
 *
 * Each person gets it three ways at once, like Mosaed's own reminders: a message from Mosaed in their Qodo Assistant
 * chat (and so on Telegram when linked), a bell notification, and a push to the phone. `type` is `crm.<event>`, so
 * the person's «العملاء والمتابعات» setting (server/notificationPrefs.js) applies.
 *
 * Signed by Odoo with CRM_BRIDGE_SECRET (the same value as Odoo's engo_crm_ai.mosaed_secret):
 *   X-Engo-Timestamp: unix seconds        X-Engo-Signature: hex HMAC-SHA256(secret, `${ts}.${path}${raw body}`)
 *   body  { id, event, to: [emails], title, text, link, level }
 *   200   { ok, delivered: [emails], unknown: [emails] }   · 401 bad signature · 503 not configured
 * `id` makes it idempotent: the same event for the same person is delivered once, whatever Odoo retries.
 */

import crypto from 'node:crypto';
import express, { Router } from 'express';
import { createIfAbsent, findOne } from './store.js';
import { hrWorkspaceOnly, isActiveUser } from '../shared/permissions.js';
import { deliverNotification } from './notify.js';

export const SENDS = 'crmBridgeSends';
const SKEW_SECONDS = 300;

export function crmBridgeSecret(env = process.env) {
  return String(env.CRM_BRIDGE_SECRET || '').trim();
}

export function signCrm(secret, ts, message) {
  return crypto.createHmac('sha256', secret).update(`${ts}.`).update(message).digest('hex');
}

/** A fresh, valid signature over path + raw body. */
export function verifyCrm(secret, { ts, signature, path, rawBody, now = Date.now() }) {
  if (!secret || !ts || !signature || !/^\d+$/.test(String(ts)) || !/^[0-9a-f]{64}$/i.test(String(signature))) return false;
  if (Math.abs(now / 1000 - Number(ts)) > SKEW_SECONDS) return false;
  const want = Buffer.from(signCrm(secret, ts, Buffer.concat([Buffer.from(path), rawBody || Buffer.alloc(0)])), 'hex');
  const got = Buffer.from(String(signature), 'hex');
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** Mosaed's chat keeps **bold**; the bell and the phone get plain text. */
const plain = (text) => String(text || '').replace(/\*\*([^*]+)\*\*/g, '$1');

export function createCrmBridgeRouter({ deliverAssistant, notifyImpl = deliverNotification, log = console } = {}) {
  const router = Router();
  const keepRaw = (req, _res, buffer) => {
    req.rawBody = Buffer.from(buffer);
  };
  router.post('/event', express.json({ limit: '64kb', verify: keepRaw }), async (req, res) => {
    const secret = crmBridgeSecret();
    if (!secret) return res.status(503).json({ error: 'crm_bridge_not_configured' });
    const ok = verifyCrm(secret, {
      ts: req.get('x-engo-timestamp'),
      signature: req.get('x-engo-signature'),
      path: req.originalUrl,
      rawBody: req.rawBody,
    });
    if (!ok) return res.status(401).json({ error: 'unauthorized' });
    const body = req.body ?? {};
    const event = String(body.event || '').replace(/[^\w.-]/g, '').slice(0, 60);
    const id = String(body.id || '').slice(0, 160);
    const title = String(body.title || '').slice(0, 200);
    const text = String(body.text || '').slice(0, 3500);
    const link = typeof body.link === 'string' && /^https?:\/\//.test(body.link) ? body.link : '/';
    const to = (Array.isArray(body.to) ? body.to : []).map((email) => String(email || '').trim().toLowerCase()).filter(Boolean).slice(0, 100);
    if (!event || !id || !text || !to.length) return res.status(400).json({ error: 'bad_event' });

    const delivered = [];
    const unknown = [];
    for (const email of to) {
      const user = await findOne('users', (candidate) => String(candidate.email || '').toLowerCase() === email);
      if (!user || !isActiveUser(user) || hrWorkspaceOnly(user)) {
        unknown.push(email);
        continue;
      }
      // once per event and person, whatever Odoo or the network retries
      const { created } = await createIfAbsent(SENDS, { id: `${id}:${user.id}`, userId: user.id, event });
      if (!created) {
        delivered.push(email);
        continue;
      }
      const results = await Promise.allSettled([
        (deliverAssistant ? deliverAssistant(user, text, { crmEvent: event, link }) : Promise.resolve()),
        notifyImpl({ userId: user.id, type: `crm.${event}`, title, body: plain(text).slice(0, 400), link, id: `crm:${id}:${user.id}` }),
      ]);
      for (const result of results) if (result.status === 'rejected') log.warn('[crm-bridge]', event, email, '—', result.reason?.message);
      delivered.push(email);
    }
    if (unknown.length) log.warn('[crm-bridge]', event, 'no active Qodo account for', unknown.join(', '));
    res.json({ ok: true, delivered, unknown });
  });
  return router;
}
