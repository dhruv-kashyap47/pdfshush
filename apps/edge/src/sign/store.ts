/**
 * D1 access for the sign workflow.
 *
 * All time checks are explicit in the queries, not only in the Cron sweep: an
 * expired link must be inert the moment it expires, even if the hourly sweep
 * has not run yet.
 */

import type { D1Database } from '../env.js';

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
         (id, document_id, name, email, token_hash, token_enc, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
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
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sign_events (id, document_id, signer_id, kind, at, ip_hash, detail, document_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.documentId,
      row.signerId ?? null,
      row.kind,
      row.at,
      row.ipHash ?? null,
      row.detail === undefined ? null : JSON.stringify(row.detail),
      row.documentHash ?? null,
    )
    .run();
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
    .prepare(`SELECT * FROM sign_events WHERE document_id = ? ORDER BY at ASC`)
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

export async function updateSignerStatus(
  db: D1Database,
  signerId: string,
  status: 'signed' | 'declined',
  at: number,
  reason?: string,
): Promise<void> {
  await db
    .prepare(
      status === 'signed'
        ? `UPDATE sign_signers SET status = 'signed', signed_at = ? WHERE id = ?`
        : `UPDATE sign_signers SET status = 'declined', declined_at = ?, decline_reason = ? WHERE id = ?`,
    )
    .bind(...(status === 'signed' ? [at, signerId] : [at, reason ?? null, signerId]))
    .run();
}

export async function updateDocumentStatus(
  db: D1Database,
  id: string,
  status: SignStatus,
  extra: { sealedKey?: string; sealedHash?: string; sealedAt?: number; voidedAt?: number; voidReason?: string } = {},
): Promise<void> {
  await db
    .prepare(
      `UPDATE sign_documents
       SET status = ?,
           sealed_key = COALESCE(?, sealed_key),
           sealed_hash = COALESCE(?, sealed_hash),
           sealed_at = COALESCE(?, sealed_at),
           voided_at = COALESCE(?, voided_at),
           void_reason = COALESCE(?, void_reason)
       WHERE id = ?`,
    )
    .bind(
      status,
      extra.sealedKey ?? null,
      extra.sealedHash ?? null,
      extra.sealedAt ?? null,
      extra.voidedAt ?? null,
      extra.voidReason ?? null,
      id,
    )
    .run();
}

export async function allSignersSigned(db: D1Database, documentId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'signed' THEN 1 ELSE 0 END) AS signed,
              SUM(CASE WHEN status = 'declined' THEN 1 ELSE 0 END) AS declined
       FROM sign_signers WHERE document_id = ?`,
    )
    .bind(documentId)
    .first<{ total: number; signed: number; declined: number }>();
  return Boolean(row && row.total > 0 && row.signed === row.total && row.declined === 0);
}

/** Records "viewed" at most once per signer, so refreshing does not spam events. */
export async function recordViewedOnce(
  db: D1Database,
  documentId: string,
  signerId: string,
  at: number,
  ipHash: string,
  userAgent: string | undefined,
): Promise<void> {
  const existing = await db
    .prepare(
      `SELECT 1 AS hit FROM sign_events WHERE document_id = ? AND signer_id = ? AND kind = 'viewed' LIMIT 1`,
    )
    .bind(documentId, signerId)
    .first<{ hit: number }>();
  if (existing) return;
  await insertEvent(db, {
    id: crypto.randomUUID(),
    documentId,
    signerId,
    kind: 'viewed',
    at,
    ipHash,
    detail: userAgent ? { userAgent: userAgent.slice(0, 300) } : undefined,
  });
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
