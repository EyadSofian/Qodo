/**
 * Files a tool made during a Wakeelk turn (make_report_file → PNG/PDF), kept
 * here by the turn's credential until the bridge sends the reply with them —
 * the in-house graph keeps them on `graph.outbox` the same way.
 */
const files = new Map(); // jti → { until, files[] }
const TTL_MS = 20 * 60_000;

export function outboxFor(jti) {
  const now = Date.now();
  for (const [key, entry] of files) if (entry.until <= now) files.delete(key);
  let entry = files.get(jti);
  if (!entry) {
    entry = { until: now + TTL_MS, files: [] };
    files.set(jti, entry);
  }
  return entry.files;
}

/** The turn's files, once; the entry is gone afterwards. */
export function takeTurnFiles(jti) {
  const entry = files.get(jti);
  files.delete(jti);
  return entry ? entry.files.slice(0, 3) : [];
}

/** Writes a turn's tools made, so a failed Wakeelk turn is never re-run locally after it changed something. */
const writes = new Map(); // jti → { until, count }

export function noteWrite(jti) {
  const now = Date.now();
  for (const [key, entry] of writes) if (entry.until <= now) writes.delete(key);
  const entry = writes.get(jti) ?? { until: now + TTL_MS, count: 0 };
  entry.count += 1;
  writes.set(jti, entry);
}

/** How many writes ran in this turn, once. */
export function takeTurnWrites(jti) {
  const entry = writes.get(jti);
  writes.delete(jti);
  return entry?.count ?? 0;
}
