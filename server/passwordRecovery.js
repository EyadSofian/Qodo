import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isActiveUser } from '../shared/permissions.js';
import { organizationOf } from '../shared/organization.js';
import { hashPassword, logActivity } from './auth.js';
import { mailConfigured, sendMail } from './mail.js';
import { findOne, getStore } from './store.js';

const RESET_LIFETIME = 60 * 60_000;

function digest(token, { email, passwordHash }) {
  return createHash('sha256').update(JSON.stringify([token, email, passwordHash])).digest();
}

/** Only called by an operator from the workspace server. */
export async function emailPasswordReset(email, workspaceOrigin) {
  if (!mailConfigured()) return { sent: false, reason: 'not_configured' };
  const url = new URL('/reset-password', workspaceOrigin);
  if (url.protocol !== 'https:') throw new Error('Password recovery needs an HTTPS workspace URL.');
  const user = await findOne('users', (candidate) => candidate.email === email);
  if (!isActiveUser(user)) return { sent: false, reason: 'account_unavailable' };

  const token = randomBytes(32).toString('base64url');
  const store = await getStore();
  const saved = await store.update('users', user.id, {
    passwordRecovery: { digest: digest(token, user).toString('hex'), expiresAt: Date.now() + RESET_LIFETIME },
  }, user);
  if (!saved) return { sent: false, reason: 'account_changed' };

  // The fragment stays in the browser and is omitted from HTTP access logs.
  url.hash = new URLSearchParams({ token: user.id + '.' + token }).toString();
  const result = await sendMail({
    to: user.email,
    subject: 'تعيين كلمة مرور جديدة لحساب Qodo',
    text: `مرحبًا،\n\nلتعيين كلمة مرور جديدة لحسابك في Qodo، افتح الرابط التالي:\n\n${url.href}\n\nالرابط صالح لمدة ساعة ويُستخدم مرة واحدة. لو لم تطلب التغيير، تجاهل الرسالة.\n\nفريق Qodo`,
  });
  return { sent: result.sent, messageId: result.messageId };
}

export async function completePasswordReset(token, password) {
  const match = typeof token === 'string' && /^([a-zA-Z0-9_-]{1,80})\.([a-zA-Z0-9_-]{43})$/.exec(token);
  if (!match) return false;

  const [, userId, secret] = match;
  const store = await getStore();
  const user = await store.get('users', userId);
  const recovery = user?.passwordRecovery;
  if (!isActiveUser(user) || !recovery || recovery.expiresAt <= Date.now()) return false;

  const stored = Buffer.from(recovery.digest, 'hex');
  const expected = digest(secret, user);
  if (stored.length !== expected.length || !timingSafeEqual(stored, expected)) return false;

  const passwordHash = await hashPassword(password);
  if (recovery.expiresAt <= Date.now()) return false;

  const updated = await store.update('users', userId, {
    passwordHash,
    passwordRecovery: null,
    passwordResetVersion: randomUUID(),
  }, user);
  if (!updated) return false;

  await logActivity({
    actorId: userId,
    organizationId: organizationOf(user),
    action: 'password.reset',
    subject: 'user',
    subjectId: userId,
  }).catch((error) => console.warn('[auth] password reset audit failed:', error.code));
  return true;
}
