/**
 * What the admin screen «محادثات مساعد» reads from one chat database.
 *
 * Only conversations with Mosaed: `kind = 'assistant'`, plus the channels that
 * are not chat rooms (Telegram, the panel inside Qodo). People's own direct
 * chats, groups and channels are never selected here.
 *
 * The same code runs in the workspace (its own database) and in the standalone
 * app (reached over the signed bridge, agentLink.js); who may ask is decided by
 * the workspace (server/agent/conversations.js).
 *
 * Recording never throws: it must not break a page load or an answer.
 */

import { ASSISTANT_ID, plainText } from '../../shared/chat/protocol.js';
import { blocksAsText } from '../../shared/chat/blocks.js';

const S = 'qodo_chat';
const ZONE = 'Africa/Cairo';
const SEEN_EVERY_MS = 5 * 60_000;
export const VISIBLE_HEADER = 'x-qodo-visible';

export const cairoDay = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(date);

export function createOversight({ db, adapter = null, log = console, now = () => new Date() }) {
  const seenAt = new Map();

  /** This person has the app in front of them now. Written at most every five minutes. */
  async function seen(user) {
    if (!db.isAvailable() || !user?.id || !user.orgId) return false;
    const at = now();
    const day = cairoDay(at);
    const key = `${user.orgId}|${user.id}|${day}`;
    if (at.getTime() - (seenAt.get(key) ?? 0) < SEEN_EVERY_MS) return false;
    if (seenAt.size > 5000) seenAt.clear();
    seenAt.set(key, at.getTime());
    try {
      await db.query(
        `INSERT INTO ${S}.presence_days (org_id, user_id, day, first_at, last_at) VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT (org_id, user_id, day) DO UPDATE SET last_at = GREATEST(${S}.presence_days.last_at, EXCLUDED.last_at)`,
        [user.orgId, user.id, day, at]
      );
      return true;
    } catch (error) {
      seenAt.delete(key);
      log.warn?.('[oversight] presence not recorded —', error?.message);
      return false;
    }
  }

  /** One message on a channel that is not a chat room. `user` = { id, orgId }. */
  async function record(user, channel, { fromPerson = false, text = '', meta = {} } = {}) {
    if (!db.isAvailable()) return false;
    try {
      await db.query(
        `INSERT INTO ${S}.channel_messages (org_id, user_id, channel, from_person, body, meta) VALUES ($1, $2, $3, $4, $5, $6)`,
        [user.orgId, user.id, channel, fromPerson, String(text ?? '').slice(0, 16_000), meta]
      );
      return true;
    } catch (error) {
      log.warn?.(`[oversight] ${channel} message not recorded —`, error?.message);
      return false;
    }
  }

  /** The days each person opened the app, and since when that is recorded. */
  async function presence({ orgId, day }) {
    const [rows, since] = await Promise.all([
      db.rows(`SELECT user_id, first_at, last_at FROM ${S}.presence_days WHERE org_id = $1 AND day = $2`, [orgId, day]),
      db.row(`SELECT min(day) AS day FROM ${S}.presence_days WHERE org_id = $1`, [orgId]),
    ]);
    return {
      since: since?.day ?? null,
      people: rows.map((row) => ({ userId: row.user_id, first: new Date(row.first_at).toISOString(), last: new Date(row.last_at).toISOString() })),
    };
  }

  /**
   * Messages with Mosaed between two Cairo days (inclusive), oldest first; the
   * newest `limit` when there are more. `source` names this database's rooms.
   */
  async function messages({ orgId, from, to, userId = null, source, limit = 1500, textLimit = 16_000 }) {
    const range = `>= ($2::date)::timestamp AT TIME ZONE '${ZONE}'`;
    const before = `< ($3::date + 1)::timestamp AT TIME ZONE '${ZONE}'`;
    const [rooms, channels, directory] = await Promise.all([
      db.rows(
        `SELECT mem.user_id, m.sender_id, m.body, m.meta, m.created_at, m.seq, m.deleted_at, mem.last_read_seq, COALESCE(us.read_receipts, true) AS receipts,
                ARRAY(SELECT f.name FROM ${S}.files f WHERE f.message_id = m.id ORDER BY f.created_at) AS files
           FROM ${S}.messages m
           JOIN ${S}.conversations c ON c.id = m.conversation_id AND c.kind = 'assistant'
           JOIN ${S}.members mem ON mem.conversation_id = c.id
           LEFT JOIN ${S}.user_settings us ON us.org_id = m.org_id AND us.user_id = mem.user_id
          WHERE m.org_id = $1 AND m.created_at ${range} AND m.created_at ${before}
            AND ($4::text IS NULL OR mem.user_id = $4)
          ORDER BY m.created_at DESC, m.seq DESC LIMIT $5`,
        [orgId, from, to, userId, limit + 1]
      ),
      db.rows(
        `SELECT user_id, channel, from_person, body, meta, created_at FROM ${S}.channel_messages m
          WHERE org_id = $1 AND created_at ${range} AND created_at ${before} AND ($4::text IS NULL OR user_id = $4)
          ORDER BY created_at DESC, id DESC LIMIT $5`,
        [orgId, from, to, userId, limit + 1]
      ),
      adapter?.directory ? adapter.directory(orgId) : [],
    ]);
    const names = new Map(directory.map((person) => [person.id, person.name]));
    const shape = (row, extra) => {
      const meta = row.meta ?? {};
      const deleted = Boolean(row.deleted_at);
      return {
        userId: row.user_id,
        at: new Date(row.created_at).toISOString(),
        text: deleted ? '' : plainText(row.body, (id) => names.get(id) ?? id).slice(0, textLimit),
        cards: deleted || !meta.blocks ? '' : blocksAsText(meta.blocks).slice(0, textLimit),
        files: deleted ? [] : row.files ?? (Array.isArray(meta.files) ? meta.files.map(String) : []),
        template: meta.template ? String(meta.template) : null,
        checkin: meta.checkin ? String(meta.checkin) : null,
        voice: Boolean(meta.voice),
        deleted,
        ...extra,
      };
    };
    // Reversed to oldest first before the (stable) sort, so two messages in one millisecond keep their order.
    const all = [
      ...rooms.slice(0, limit).reverse().map((row) => {
        const fromPerson = row.sender_id !== ASSISTANT_ID;
        return shape(row, { source, fromPerson, pushed: !fromPerson && !row.meta?.assistantReply, read: fromPerson || !row.receipts ? null : row.last_read_seq >= row.seq });
      }),
      ...channels.slice(0, limit).reverse().map((row) => shape(row, { source: row.channel, fromPerson: row.from_person, pushed: !row.from_person && Boolean(row.meta?.pushed), read: null })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    return { messages: all, truncated: rooms.length > limit || channels.length > limit };
  }

  /** When a channel's first message was recorded (Telegram history starts there). */
  async function channelSince(orgId, channel) {
    const row = await db.row(`SELECT min(created_at) AS at FROM ${S}.channel_messages WHERE org_id = $1 AND channel = $2`, [orgId, channel]);
    return row?.at ? cairoDay(new Date(row.at)) : null;
  }

  return { seen, record, presence, messages, channelSince };
}
