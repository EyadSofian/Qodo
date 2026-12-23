/**
 * Qodo Chat — documents and images.
 *
 * Upload first, send second: the composer uploads each file as a draft that
 * only its uploader can see, and the message claims the drafts it carries in
 * the same transaction that stores it. A draft nobody sent is swept after a
 * day. Bytes live in PostgreSQL beside the metadata, so the standalone
 * deployment needs nothing but its database; the storage boundary is this
 * file if object storage is ever wanted.
 *
 * Serving is where uploads become dangerous. Only raster images and PDF are
 * ever rendered inline; everything else — HTML and SVG included — is sent as
 * an opaque download under a sandboxing CSP, which is what keeps an uploaded
 * file from running script on this origin.
 */

import crypto from 'node:crypto';
import { CHAT_LIMITS, INLINE_IMAGE_TYPES } from '../../shared/chat/protocol.js';
import { canPost, fail, isActive } from './policy.js';
import { publicFile } from './serialize.js';
import { isUuid } from './service.js';

const S = 'qodo_chat';
// MP4 is played in the chat: files people send, and the report videos Mosaed sent until 2026-12-23.
const INLINE = new Set([...INLINE_IMAGE_TYPES, 'application/pdf', 'video/mp4']);
const DRAFT_TTL_HOURS = 24;
const MAX_DRAFTS = 20;

export function safeName(raw) {
  let name = String(raw || '');
  try {
    name = decodeURIComponent(name);
  } catch {
    /* not percent-encoded — take it literally */
  }
  const flattened = [...name]
    .map((character) => {
      const code = character.codePointAt(0);
      return character === '"' || character === '/' || character === '\\' || code < 0x20 || code === 0x7f ? ' ' : character;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return (flattened || 'file').slice(0, 180);
}

export function cleanType(raw) {
  const type = String(raw || '').split(';')[0].trim().toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(type) ? type : 'application/octet-stream';
}

/** The first bytes of a file, checked against what it claims to be. */
function sniffMatches(type, bytes) {
  const head = bytes.subarray(0, 12);
  const starts = (...signature) => signature.every((byte, index) => head[index] === byte);
  switch (type) {
    case 'image/png':
      return starts(0x89, 0x50, 0x4e, 0x47);
    case 'image/jpeg':
      return starts(0xff, 0xd8, 0xff);
    case 'image/gif':
      return starts(0x47, 0x49, 0x46, 0x38);
    case 'image/webp':
      return starts(0x52, 0x49, 0x46, 0x46) && head.subarray(8, 12).toString('latin1') === 'WEBP';
    case 'application/pdf':
      return starts(0x25, 0x50, 0x44, 0x46);
    case 'video/mp4':
      return head.subarray(4, 8).toString('latin1') === 'ftyp';
    default:
      return true;
  }
}

export function createFileService({ db, service }) {
  async function upload(user, conversationId, { bytes, name, type }) {
    const { conversation, member } = await service.readable(user, conversationId);
    if (!canPost(conversation, member)) fail('read_only', 403);
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) fail('empty_file');
    if (bytes.length > CHAT_LIMITS.fileBytes) fail('file_too_large', 413);
    let mime = cleanType(type);
    // A file claiming to be an image or PDF is rendered inline, so it has to
    // actually be one. A mismatch is stored as an opaque download instead.
    if (INLINE.has(mime) && !sniffMatches(mime, bytes)) mime = 'application/octet-stream';
    const drafts = await db.row(
      `SELECT count(*) AS n FROM ${S}.files WHERE uploader_id = $1 AND org_id = $2 AND message_id IS NULL`,
      [user.id, user.orgId]
    );
    if (drafts.n >= MAX_DRAFTS) fail('too_many_drafts');
    const id = crypto.randomUUID();
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const row = await db.transaction(async (tx) => {
      const inserted = await tx.row(
        `INSERT INTO ${S}.files (id, org_id, conversation_id, uploader_id, name, mime, size, sha256)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [id, user.orgId, conversation.id, user.id, safeName(name), mime, bytes.length, sha256]
      );
      await tx.query(`INSERT INTO ${S}.file_blobs (file_id, bytes) VALUES ($1, $2)`, [id, bytes]);
      return inserted;
    });
    return publicFile(row);
  }

  /**
   * A file is readable by its uploader while it is a draft, and afterwards by
   * whoever can read its message — which stops the moment the message is
   * deleted or the reader leaves the room.
   */
  async function readable(user, fileId) {
    if (!isUuid(fileId)) fail('not_found', 404);
    const file = await db.row(`SELECT * FROM ${S}.files WHERE id = $1 AND org_id = $2`, [fileId, user.orgId]);
    if (!file) fail('not_found', 404);
    if (!file.message_id) {
      if (file.uploader_id !== user.id) fail('not_found', 404);
      return file;
    }
    const message = await db.row(`SELECT seq, deleted_at FROM ${S}.messages WHERE id = $1`, [file.message_id]);
    if (!message || message.deleted_at) fail('not_found', 404);
    const member = await service.loadMember(file.conversation_id, user.id);
    if (!isActive(member) || message.seq <= member.cleared_seq) fail('not_found', 404);
    return file;
  }

  async function download(user, fileId) {
    const file = await readable(user, fileId);
    const blob = await db.row(`SELECT bytes FROM ${S}.file_blobs WHERE file_id = $1`, [file.id]);
    if (!blob) fail('not_found', 404);
    return { file, bytes: blob.bytes };
  }

  async function removeDraft(user, fileId) {
    if (!isUuid(fileId)) fail('not_found', 404);
    const removed = await db.row(
      `DELETE FROM ${S}.files WHERE id = $1 AND org_id = $2 AND uploader_id = $3 AND message_id IS NULL RETURNING id`,
      [fileId, user.orgId, user.id]
    );
    if (!removed) fail('not_found', 404);
    return { ok: true };
  }

  async function sweepDrafts() {
    const result = await db.query(
      `DELETE FROM ${S}.files WHERE message_id IS NULL AND created_at < now() - make_interval(hours => $1)`,
      [DRAFT_TTL_HOURS]
    );
    return result.rowCount;
  }

  return { upload, download, removeDraft, sweepDrafts };
}

/**
 * Writes stored bytes under headers that are safe for any of them. `range`
 * (the request's Range header) answers one byte range with 206 — the iPhone
 * plays a video only when it can fetch it in ranges.
 */
export function sendFile(res, file, bytes, { download = false, range = null } = {}) {
  const inline = !download && INLINE.has(file.mime);
  const match = inline && file.mime.startsWith('video/') ? /^bytes=(\d*)-(\d*)$/.exec(String(range || '').trim()) : null;
  if (match && (match[1] || match[2])) {
    const size = bytes.length;
    let start = match[1] ? Number(match[1]) : size - Number(match[2]);
    let end = match[1] && match[2] ? Number(match[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      res.status(416).set({ 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    res.status(206).set({
      'Content-Type': file.mime,
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=600',
    });
    res.send(bytes.subarray(start, end + 1));
    return;
  }
  res.set({
    'Content-Type': inline ? file.mime : 'application/octet-stream',
    'Content-Length': String(bytes.length),
    ...(inline && file.mime.startsWith('video/') ? { 'Accept-Ranges': 'bytes' } : {}),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=600',
    ETag: `"${file.sha256}"`,
  });
  res.send(bytes);
}
