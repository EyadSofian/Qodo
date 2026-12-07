/**
 * Qodo Chat — storage.
 *
 * The module owns one PostgreSQL schema, `qodo_chat`, and nothing outside it.
 * Same shape as the other database-backed modules (pooled client,
 * forward-only checksummed migrations, one transaction helper), but built as a
 * factory instead of a module-level singleton: the same code runs inside the
 * Qodo workspace, as a standalone server, and once per integration test, and
 * each of those owns its own pool.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

export const SCHEMA = 'qodo_chat';

/** The connection string this deployment should use, if any. */
export function chatDatabaseUrl(env = process.env) {
  return env.CHAT_DATABASE_URL || env.DATABASE_URL || '';
}

/**
 * Type parsing for this pool only. `pg.types.setTypeParser` is process-wide
 * and the workspace's other modules share the `pg` package, so changing how
 * they read a bigint behind their back is not this module's call.
 */
async function chatTypes() {
  const { default: pg } = await import('pg');
  return {
    getTypeParser(oid, format) {
      // A `date` is a calendar day; parsed into a Date it becomes local
      // midnight and can arrive a day early in the browser.
      if (oid === 1082) return (value) => value;
      // Sequence numbers and counts fit a double for any conversation that
      // will ever exist; strings would leak into every comparison.
      if (oid === 20) return (value) => (value === null ? null : Number(value));
      return pg.types.getTypeParser(oid, format);
    },
  };
}

export function createDatabase({ url, max = 10, log = console } = {}) {
  let pool = null;
  let ready = null;
  let unavailableReason = url ? null : 'DATABASE_URL is not set.';

  async function init() {
    if (ready) return ready;
    if (!url) return null;

    ready = (async () => {
      const { default: pg } = await import('pg');
      pool = new pg.Pool({
        connectionString: url,
        types: await chatTypes(),
        ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
        max,
        idleTimeoutMillis: 30_000,
      });
      pool.on('error', (error) => log.error('[chat] idle database client errored —', error.message));

      await pool.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ${SCHEMA}.schema_migrations (
          filename   text PRIMARY KEY,
          checksum   text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await migrate();
      return pool;
    })();

    try {
      return await ready;
    } catch (error) {
      ready = null;
      if (pool) await pool.end().catch(() => {});
      pool = null;
      unavailableReason = error.message;
      throw error;
    }
  }

  /**
   * Apply each migration not yet applied, in filename order, one transaction
   * each. A migration edited after it was applied is a hard error: production
   * would keep the old shape while every fresh database got the new one.
   */
  async function migrate() {
    const files = (await fs.readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith('.sql')).sort();
    const { rows: appliedRows } = await pool.query(`SELECT filename, checksum FROM ${SCHEMA}.schema_migrations`);
    const applied = new Map(appliedRows.map((entry) => [entry.filename, entry.checksum]));

    for (const filename of files) {
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, filename), 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');
      const previous = applied.get(filename);
      if (previous) {
        if (previous !== checksum) {
          throw new Error(`[chat] migration ${filename} changed after it was applied. Add a new migration instead.`);
        }
        continue;
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Two instances booting together must not both apply the same file.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('qodo_chat_migrations'))`);
        const already = await client.query(`SELECT 1 FROM ${SCHEMA}.schema_migrations WHERE filename = $1`, [filename]);
        if (already.rowCount === 0) {
          await client.query(sql);
          await client.query(`INSERT INTO ${SCHEMA}.schema_migrations (filename, checksum) VALUES ($1, $2)`, [
            filename,
            checksum,
          ]);
          log.log(`[chat] applied ${filename}`);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`[chat] migration ${filename} failed: ${error.message}`);
      } finally {
        client.release();
      }
    }
  }

  function storageError() {
    return Object.assign(new Error('chat_storage_unavailable'), { code: 'chat_storage_unavailable', status: 503 });
  }

  async function query(text, params = []) {
    const client = await init();
    if (!client) throw storageError();
    return client.query(text, params);
  }

  const rows = async (text, params = []) => (await query(text, params)).rows;
  const row = async (text, params = []) => (await query(text, params)).rows[0] ?? null;

  /** Multi-statement changes go through here; half a message is corrupt data. */
  async function transaction(fn) {
    const client = await init();
    if (!client) throw storageError();
    const connection = await client.connect();
    try {
      await connection.query('BEGIN');
      let tail = Promise.resolve();
      const run = (text, params) => {
        const next = tail.then(() => connection.query(text, params));
        tail = next.catch(() => {});
        return next;
      };
      const tx = {
        query: (text, params = []) => run(text, params),
        rows: async (text, params = []) => (await run(text, params)).rows,
        row: async (text, params = []) => (await run(text, params)).rows[0] ?? null,
      };
      const result = await fn(tx);
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  }

  /** A dedicated client for LISTEN; the pool would hand it back mid-listen. */
  async function listenClient() {
    if (!url) return null;
    const { default: pg } = await import('pg');
    const client = new pg.Client({
      connectionString: url,
      types: await chatTypes(),
      ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    });
    await client.connect();
    return client;
  }

  async function close() {
    if (pool) await pool.end().catch(() => {});
    pool = null;
    ready = null;
  }

  return {
    url,
    init,
    query,
    rows,
    row,
    transaction,
    listenClient,
    close,
    isAvailable: () => Boolean(url),
    unavailableReason: () => unavailableReason,
  };
}
