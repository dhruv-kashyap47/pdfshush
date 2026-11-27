/**
 * D1 access for the sign workflow.
 *
 * All time checks are explicit in the queries, not only in the Cron sweep: an
 * expired link must be inert the moment it expires, even if the hourly sweep
 * has not run yet.
 */

import type { D1Database } from '../env.js';
import { appendEvent } from './chain.js';

export type SignStatus =
  | 'draft'
  | 'sent'
  | 'signed'
  | 'sealed'
  | 'declined'
  | 'void'
  | 'expired';

export interface SignDocumentRow {
  id: string;
  owner_key: string;
  title: string;
  file_name: string;
  page_count: number;
  original_key: string;
  document_hash: string;
  status: SignStatus;
  created_at: number;
  expires_at: number;
  retention_until: number;
  sealed_key: string | null;
  sealed_hash: string | null;
  sealed_at: number | null;
  voided_at: number | null;
  void_reason: string | null;
}

export interface SignSignerRow {
  id: string;
  document_id: string;
  name: string;
  email: string | null;
  token_hash: string;
  token_enc: string;
  status: 'pending' | 'signed' | 'declined';
  created_at: number;
  signed_at: number | null;
  declined_at: number | null;
  decline_reason: string | null;
  /** The R2 key committed with the signature; null for pre-0008 rows. */
  signature_key: string | null;
}

export interface SignFieldRow {
  id: string;
  document_id: string;
  signer_id: string;
  page_index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  kind: string;
}

export interface SignEventRow {
  id: string;
  document_id: string;
  signer_id: string | null;
  kind: string;
  at: number;
  ip_hash: string | null;
  detail: string | null;
  document_hash: string | null;
  /** Null for rows written before 0009 or while SIGN_TOKEN_KEY was absent. */
  prev_hash: string | null;
  chain_hash: string | null;
}

export interface SignOutboxRow {
  id: string;
  document_id: string;
  signer_id: string | null;
  kind: string;
  payload: string;
  created_at: number;
  sent_at: number | null;
  attempts: number;
  last_error: string | null;
}

export interface SignerWithDocument extends SignSignerRow {
  doc_status: SignStatus;
  doc_title: string;
  doc_file_name: string;
  doc_page_count: number;
  doc_expires_at: number;
  doc_sealed_key: string | null;
  doc_document_hash: string;
}

export async function createDocument(db: D1Database, row: SignDocumentRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sign_documents
         (id, owner_key, title, file_name, page_count, original_key, document_hash, status,
          created_at, expires_at, retention_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.owner_key,
      row.title,
      row.file_name,
      row.page_count,
      row.original_key,
      row.document_hash,
      row.status,
      row.created_at,
      row.expires_at,
      row.retention_until,
    )
    .run();
}

export async function insertSigner(db: D1Database, row: SignSignerRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sign_signers
         (id, document_id, name, email, token_hash, token_enc, status, created_at, signature_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.document_id,
      row.name,
      row.email,
      row.token_hash,
      row.token_enc,
      row.status,
      row.created_at,
      row.signature_key,
    )
    .run();
}

export async function insertField(db: D1Database, row: SignFieldRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sign_fields
         (id, document_id, signer_id, page_index, x, y, width, height, kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.document_id,
      row.signer_id,
      row.page_index,
      row.x,
      row.y,
      row.width,
      row.height,
      row.kind,
    )
    .run();
}

export async function insertEvent(
  db: D1Database,
  row: {
    id: string;
    documentId: string;
    signerId?: string | null;
    kind: string;
    at: number;
    ipHash?: string | null;
    detail?: unknown;
    documentHash?: string | null;
  },
  signTokenKey?: string,
): Promise<void> {
  await appendEvent(
    db,
    {
      id: row.id,
      documentId: row.documentId,
      signerId: row.signerId ?? null,
      kind: row.kind,
      at: row.at,
      ipHash: row.ipHash ?? null,
      // Sign the exact text stored, not a later re-serialization of it.
      detail: row.detail === undefined ? null : JSON.stringify(row.detail),
      documentHash: row.documentHash ?? null,
    },
    signTokenKey,
  );
}

export async function insertOutbox(
  db: D1Database,
  row: {
    id: string;
    documentId: string;
    signerId?: string | null;
    kind: string;
    payload: unknown;
    createdAt: number;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sign_outbox (id, document_id, signer_id, kind, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.documentId,
      row.signerId ?? null,
      row.kind,
      JSON.stringify(row.payload),
      row.createdAt,
    )
    .run();
}

export async function listDocuments(db: D1Database, ownerKeyValue: string) {
  return db
    .prepare(
      `SELECT d.*,
              (SELECT COUNT(*) FROM sign_signers s WHERE s.document_id = d.id) AS signer_count,
              (SELECT COUNT(*) FROM sign_signers s WHERE s.document_id = d.id AND s.status = 'signed') AS signed_count
       FROM sign_documents d
       WHERE d.owner_key = ? AND d.status != 'expired'
       ORDER BY d.created_at DESC
       LIMIT 50`,
    )
    .bind(ownerKeyValue)
    .all<SignDocumentRow & { signer_count: number; signed_count: number }>()
    .then((result) => result.results);
}

export async function getDocument(
  db: D1Database,
  id: string,
  ownerKeyValue?: string,
): Promise<SignDocumentRow | null> {
  return ownerKeyValue
    ? db
        .prepare(`SELECT * FROM sign_documents WHERE id = ? AND owner_key = ?`)
        .bind(id, ownerKeyValue)
        .first<SignDocumentRow>()
    : db.prepare(`SELECT * FROM sign_documents WHERE id = ?`).bind(id).first<SignDocumentRow>();
}

export async function getSigners(db: D1Database, documentId: string): Promise<SignSignerRow[]> {
  const result = await db
    .prepare(`SELECT * FROM sign_signers WHERE document_id = ? ORDER BY created_at ASC`)
    .bind(documentId)
    .all<SignSignerRow>();
  return result.results;
}

export async function getFields(db: D1Database, documentId: string): Promise<SignFieldRow[]> {
  const result = await db
    .prepare(`SELECT * FROM sign_fields WHERE document_id = ? ORDER BY page_index, y, x`)
    .bind(documentId)
    .all<SignFieldRow>();
  return result.results;
}

export async function getEvents(db: D1Database, documentId: string): Promise<SignEventRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM sign_events WHERE document_id = ? ORDER BY at ASC, rowid ASC`,
    )
    .bind(documentId)
    .all<SignEventRow>();
  return result.results;
}

export async function getSignerByTokenHash(
  db: D1Database,
  tokenHashValue: string,
): Promise<SignerWithDocument | null> {
  return db
    .prepare(
      `SELECT s.*,
              d.status AS doc_status,
              d.title AS doc_title,
              d.file_name AS doc_file_name,
              d.page_count AS doc_page_count,
              d.expires_at AS doc_expires_at,
              d.sealed_key AS doc_sealed_key,
              d.document_hash AS doc_document_hash
       FROM sign_signers s
       JOIN sign_documents d ON d.id = s.document_id
       WHERE s.token_hash = ?`,
    )
    .bind(tokenHashValue)
    .first<SignerWithDocument>();
}

/**
 * Commits one signature, but only while the document is still open.
 *
 * The signer update and the "all signed" transition are one D1 batch. The first
 * statement refuses to sign a document that was voided or expired after the
 * route read it; the second promotes the document only when no signer is still
 * pending or declined. Without the conditional update a sign/void race could
 * resurrect a voided document.
 */
export async function commitSignature(
  db: D1Database,
  documentId: string,
  signerId: string,
  at: number,
  signatureKey: string,
): Promise<{ signed: boolean; allSigned: boolean; docStatus: SignStatus }> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE sign_signers SET status = 'signed', signed_at = ?, signature_key = ?
         WHERE id = ? AND status = 'pending'
           AND EXISTS (
             SELECT 1 FROM sign_documents
             WHERE id = ? AND status = 'sent' AND expires_at > ?
           )`,
      )
      .bind(at, signatureKey, signerId, documentId, at),
    db
      .prepare(
        `UPDATE sign_documents SET status = 'signed'
         WHERE id = ? AND status = 'sent'
           AND NOT EXISTS (
             SELECT 1 FROM sign_signers
             WHERE document_id = ? AND status IN ('pending', 'declined')
           )`,
      )
      .bind(documentId, documentId),
  ]);
  const doc = await db
    .prepare(`SELECT status FROM sign_documents WHERE id = ?`)
    .bind(documentId)
    .first<{ status: SignStatus }>();
  return {
    signed: (results[0]?.meta.changes ?? 0) > 0,
    allSigned: (results[1]?.meta.changes ?? 0) > 0,
    docStatus: doc?.status ?? 'expired',
  };
}

/** Declines a request only while the document is still open. */
export async function commitDecline(
  db: D1Database,
  documentId: string,
  signerId: string,
  at: number,
  reason: string,
): Promise<{ declined: boolean; docStatus: SignStatus }> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE sign_signers SET status = 'declined', declined_at = ?, decline_reason = ?
         WHERE id = ? AND status = 'pending'
           AND EXISTS (
             SELECT 1 FROM sign_documents
             WHERE id = ? AND status = 'sent' AND expires_at > ?
           )`,
      )
      .bind(at, reason || null, signerId, documentId, at),
    db
      .prepare(
        `UPDATE sign_documents SET status = 'declined'
         WHERE id = ? AND status = 'sent'`,
      )
      .bind(documentId),
  ]);
  const doc = await db
    .prepare(`SELECT status FROM sign_documents WHERE id = ?`)
    .bind(documentId)
    .first<{ status: SignStatus }>();
  return {
    declined: (results[0]?.meta.changes ?? 0) > 0,
    docStatus: doc?.status ?? 'expired',
  };
}

/** Voids a sent draft in one conditional write; a sealed document cannot win. */
export async function voidDocumentRecord(
  db: D1Database,
  id: string,
  ownerKeyValue: string,
  at: number,
  reason: string,
): Promise<{ voided: boolean; docStatus: SignStatus }> {
  const result = await db
    .prepare(
      `UPDATE sign_documents SET status = 'void', voided_at = ?, void_reason = ?
       WHERE id = ? AND owner_key = ? AND status IN ('draft', 'sent', 'declined')`,
    )
    .bind(at, reason || null, id, ownerKeyValue)
    .run();
  const doc = await db
    .prepare(`SELECT status FROM sign_documents WHERE id = ?`)
    .bind(id)
    .first<{ status: SignStatus }>();
  return {
    voided: result.meta.changes > 0,
    docStatus: doc?.status ?? 'expired',
  };
}

/**
 * Stores the sealed file only from `signed`, and treats an identical retry as
 * idempotent. A different hash on an already-sealed document is refused: the
 * audit page and the bytes must not be replaceable.
 */
export async function markSealedRecord(
  db: D1Database,
  id: string,
  ownerKeyValue: string,
  sealedKey: string,
  sealedHash: string,
  at: number,
): Promise<{ sealed: boolean; mismatch: boolean; doc: SignDocumentRow | null }> {
  const result = await db
    .prepare(
      `UPDATE sign_documents
       SET status = 'sealed', sealed_key = ?, sealed_hash = ?, sealed_at = ?
       WHERE id = ? AND owner_key = ? AND status = 'signed'`,
    )
    .bind(sealedKey, sealedHash, at, id, ownerKeyValue)
    .run();
  const doc = await getDocument(db, id, ownerKeyValue);
  if (result.meta.changes > 0) return { sealed: true, mismatch: false, doc };
  if (doc?.status === 'sealed' && doc.sealed_hash === sealedHash) {
    return { sealed: true, mismatch: false, doc };
  }
  return { sealed: false, mismatch: doc?.status === 'sealed', doc };
}

/** Records "viewed" at most once per signer, so refreshing does not spam events. */
export async function recordViewedOnce(
  db: D1Database,
  documentId: string,
  signerId: string,
  at: number,
  ipHash: string,
  userAgent: string | undefined,
  signTokenKey?: string,
): Promise<void> {
  const existing = await db
    .prepare(
      `SELECT 1 AS hit FROM sign_events WHERE document_id = ? AND signer_id = ? AND kind = 'viewed' LIMIT 1`,
    )
    .bind(documentId, signerId)
    .first<{ hit: number }>();
  if (existing) return;
  await insertEvent(
    db,
    {
      id: crypto.randomUUID(),
      documentId,
      signerId,
      kind: 'viewed',
      at,
      ipHash,
      detail: userAgent ? { userAgent: userAgent.slice(0, 300) } : undefined,
    },
    signTokenKey,
  );
}

export async function getOutbox(db: D1Database, id: string): Promise<SignOutboxRow | null> {
  return db.prepare(`SELECT * FROM sign_outbox WHERE id = ?`).bind(id).first<SignOutboxRow>();
}

export async function markOutboxSent(db: D1Database, id: string, at: number): Promise<void> {
  await db
    .prepare(`UPDATE sign_outbox SET sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?`)
    .bind(at, id)
    .run();
}

export async function markOutboxError(
  db: D1Database,
  id: string,
  message: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE sign_outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?`,
    )
    .bind(message.slice(0, 500), id)
    .run();
}

export async function pendingOutbox(db: D1Database, limit: number): Promise<SignOutboxRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM sign_outbox
       WHERE sent_at IS NULL AND attempts < 3
       ORDER BY created_at ASC LIMIT ?`,
    )
    .bind(limit)
    .all<SignOutboxRow>();
  return result.results;
}

export async function pendingInvites(db: D1Database, documentId: string) {
  const result = await db
    .prepare(
      `SELECT id, signer_id, payload FROM sign_outbox
       WHERE document_id = ? AND kind = 'invite' AND sent_at IS NULL
       ORDER BY created_at ASC`,
    )
    .bind(documentId)
    .all<{ id: string; signer_id: string | null; payload: string }>();
  return result.results;
}

export async function dueReminderSigners(db: D1Database, now: number, windowMs: number) {
  const result = await db
    .prepare(
      `SELECT s.id, s.document_id, s.name, s.email, s.token_enc,
              d.title, d.expires_at
       FROM sign_signers s
       JOIN sign_documents d ON d.id = s.document_id
       WHERE s.status = 'pending'
         AND d.status = 'sent'
         AND d.expires_at > ?
         AND d.expires_at <= ?
         AND NOT EXISTS (
           SELECT 1 FROM sign_outbox o
           WHERE o.signer_id = s.id AND o.kind = 'reminder'
         )
       LIMIT 50`,
    )
    .bind(now, now + windowMs)
    .all<{
      id: string;
      document_id: string;
      name: string;
      email: string | null;
      token_enc: string;
      title: string;
      expires_at: number;
    }>();
  return result.results;
}

export async function dueRetention(db: D1Database, now: number) {
  const result = await db
    .prepare(`SELECT * FROM sign_documents WHERE retention_until <= ? LIMIT 20`)
    .bind(now)
    .all<SignDocumentRow>();
  return result.results;
}

export async function expireDueDocuments(db: D1Database, now: number): Promise<number> {
  const result = await db
    .prepare(
      `UPDATE sign_documents SET status = 'expired'
       WHERE expires_at <= ? AND status IN ('sent', 'draft')`,
    )
    .bind(now)
    .run();
  return result.meta.changes;
}

export async function deleteDocumentRow(db: D1Database, id: string): Promise<void> {
  await db.prepare(`DELETE FROM sign_documents WHERE id = ?`).bind(id).run();
}
