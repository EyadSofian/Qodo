/**
 * Why people land on the «مساعد» login screen.
 *
 * Every sign-in, every session the server refuses (and why: no cookie at
 * all, a cookie it cannot read, an expired one, a password reset, a disabled
 * account), every sign-out and every "the app just dropped me" report from a
 * phone is written to `qodo_chat.session_events` and logged as one
 * `[session] …` line. Railway keeps only the current deployment's logs, so
 * the table is what answers «فلان بيخرج كل شوية» a week later: which device
 * (iPhone Home Screen app, iPhone Safari, Android app, desktop), how often,
 * and the reason.
 *
 * Refusals come in bursts (a phone fires five requests at once), so one
 * account and reason is written at most once every ten minutes.
 */

const REFUSE_EVERY_MS = 10 * 60_000;
const KEEP_DAYS = 90;

/** «iphone-app», «iphone-browser», «android-app», «android-browser», «desktop». */
export function deviceOf(req) {
  const ua = String(req?.get?.('user-agent') ?? req?.headers?.['user-agent'] ?? '');
  const display = String(req?.get?.('x-qc-display') ?? req?.headers?.['x-qc-display'] ?? '').toLowerCase();
  const app = display === 'standalone' || display === 'twa' || display === 'fullscreen';
  const known = app || display === 'browser';
  if (/iPhone|iPad|iPod/i.test(ua)) return known ? (app ? 'iphone-app' : 'iphone-browser') : 'iphone';
  if (/Android/i.test(ua)) return known ? (app ? 'android-app' : 'android-browser') : 'android';
  if (/Macintosh|Windows|Linux|CrOS/i.test(ua)) return 'desktop';
  return ua ? 'other' : 'unknown';
}

const clean = (value, max) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, max);

export function createSessionEvents({ db, log = console, now = () => Date.now() } = {}) {
  const lastRefusal = new Map();

  /**
   * Write one event. Never throws: tracking must not break signing in.
   * kind: 'sign_in' | 'refused' | 'sign_out' | 'dropped'.
   */
  async function record(kind, { accountId = null, reason = '', req = null, device = null, detail = '' } = {}) {
    const where = device ?? deviceOf(req);
    if (kind === 'refused') {
      const key = `${accountId ?? req?.ip ?? '?'}|${reason}|${where}`;
      const last = lastRefusal.get(key);
      if (last !== undefined && now() - last < REFUSE_EVERY_MS) return false;
      lastRefusal.set(key, now());
      if (lastRefusal.size > 5000) lastRefusal.clear();
    }
    log.info?.(`[session] ${kind} ${reason || '-'} account=${accountId ?? '-'} device=${where}${detail ? ` ${clean(detail, 160)}` : ''}`);
    if (!db) return false;
    try {
      await db.query(
        `INSERT INTO qodo_chat.session_events (account_id, kind, reason, device, detail) VALUES ($1, $2, $3, $4, $5)`,
        [accountId, kind, clean(reason, 40), where, clean(detail, 300)]
      );
      return true;
    } catch (error) {
      log.warn?.('[session] could not record —', error?.message);
      return false;
    }
  }

  /**
   * The last `days` days per person: sign-ins by device, refusals and drops by
   * reason, and the latest events — for the admin page and for Mosaed.
   */
  async function summary({ days = 7, accountId = null } = {}) {
    const span = Math.min(Math.max(Number(days) || 7, 1), KEEP_DAYS);
    const rows = await db.rows(
      `SELECT e.at, e.account_id, e.kind, e.reason, e.device, e.detail, a.name, a.email
         FROM qodo_chat.session_events e
         LEFT JOIN qodo_chat.accounts a ON a.id = e.account_id
        WHERE e.at > now() - make_interval(days => $1::int)
          AND ($2::text IS NULL OR e.account_id = $2::text)
        ORDER BY e.at DESC
        LIMIT 5000`,
      [span, accountId]
    );
    const people = new Map();
    const totals = { signIns: 0, refused: {}, dropped: {}, signOuts: 0, byDevice: {} };
    for (const row of rows) {
      const key = row.account_id ?? 'unknown';
      if (!people.has(key)) people.set(key, { accountId: row.account_id, name: row.name ?? null, email: row.email ?? null, signIns: 0, devices: {}, refused: {}, dropped: {}, signOuts: 0, last: [] });
      const person = people.get(key);
      if (row.kind === 'sign_in') {
        person.signIns += 1;
        totals.signIns += 1;
        person.devices[row.device] = (person.devices[row.device] ?? 0) + 1;
        totals.byDevice[row.device] = (totals.byDevice[row.device] ?? 0) + 1;
      } else if (row.kind === 'refused') {
        person.refused[row.reason] = (person.refused[row.reason] ?? 0) + 1;
        totals.refused[row.reason] = (totals.refused[row.reason] ?? 0) + 1;
      } else if (row.kind === 'dropped') {
        person.dropped[row.reason] = (person.dropped[row.reason] ?? 0) + 1;
        totals.dropped[row.reason] = (totals.dropped[row.reason] ?? 0) + 1;
      } else if (row.kind === 'sign_out') {
        person.signOuts += 1;
        totals.signOuts += 1;
      }
      if (person.last.length < 12) person.last.push({ at: new Date(row.at).toISOString(), kind: row.kind, reason: row.reason, device: row.device, detail: row.detail || undefined });
    }
    const list = [...people.values()].sort((a, b) => b.signIns + Object.values(b.dropped).reduce((s, n) => s + n, 0) - (a.signIns + Object.values(a.dropped).reduce((s, n) => s + n, 0)));
    return { days: span, totals, people: list };
  }

  async function sweep() {
    if (!db) return 0;
    const result = await db.query(`DELETE FROM qodo_chat.session_events WHERE at < now() - make_interval(days => $1::int)`, [KEEP_DAYS]);
    return result.rowCount ?? 0;
  }

  return { record, summary, sweep };
}
