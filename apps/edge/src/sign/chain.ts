/**
 * HMAC hash chain for the sign audit trail.
 *
 * Each row commits to the previous row, so a database edit without the server
 * key is detectable:
 *
 *   chain_hash = HMAC-SHA256(SIGN_TOKEN_KEY, prev_hash || canonical fields)
 *
 * Canonical means one fixed JSON array, including the exact `detail` text that
 * was stored. The HMAC is keyed, so an attacker with database access but no key
 * cannot recompute a matching hash after editing a row.
 *
 * The chain is a tamper *detector*, not a signature: it does not prove who
 * signed, and it is not a qualified electronic signature or a certificate.
 */

import type { D1Database } from '../env.js';

export const GENESIS_PREV_HASH = '';

export interface EventChainFields {
  id: string;
  documentId: string;
  signerId: string | null;
  kind: string;
  at: number;
  ipHash: string | null;
  /** The exact JSON text stored in `sign_events.detail`. */
  detail: string | null;
  documentHash: string | null;
}

export interface ChainRow extends EventChainFields {
  prev_hash: string | null;
  chain_hash: string | null;
}

export interface ChainVerification {
  state: 'intact' | 'broken' | 'unchained' | 'unverifiable';
  /** Rows that carry a chain hash and were checked. */
  chained: number;
  /** Rows written before chaining existed (both hash columns NULL). */
  legacy: number;
  /** 1-based position in the audit list of the first row that fails. */
  brokenAt?: number;
  brokenEventId?: string;
  /** False when SIGN_TOKEN_KEY is absent or malformed, so nothing can be checked. */
  keyed: boolean;
}

const encoder = new TextEncoder();

async function hmacKey(hexKey: string | undefined): Promise<CryptoKey | null> {
  const hex = hexKey?.trim() ?? '';
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/**
 * The signed bytes. A fixed tag and an explicit array keep the field order
 * unambiguous; `detail` is signed exactly as stored rather than re-serialized.
 */
export function canonicalEvent(fields: EventChainFields, prevHash: string): string {
  return JSON.stringify([
    'sign-event-v1',
    prevHash,
    fields.id,
    fields.documentId,
    fields.signerId ?? null,
    fields.kind,
    fields.at,
    fields.ipHash ?? null,
    fields.detail ?? null,
    fields.documentHash ?? null,
  ]);
}

async function chainHash(
  key: CryptoKey,
  fields: EventChainFields,
  prevHash: string,
): Promise<string> {
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(canonicalEvent(fields, prevHash))),
  );
  let hex = '';
  for (const byte of signature) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

function insertEventSql(): string {
  return `INSERT INTO sign_events
            (id, document_id, signer_id, kind, at, ip_hash, detail, document_hash,
             prev_hash, chain_hash)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
}

function bindInsert(
  db: D1Database,
  fields: EventChainFields,
  prevHash: string | null,
  hash: string | null,
) {
  return db
    .prepare(insertEventSql())
    .bind(
      fields.id,
      fields.documentId,
      fields.signerId,
      fields.kind,
      fields.at,
      fields.ipHash,
      fields.detail,
      fields.documentHash,
      prevHash,
      hash,
    );
}

/** Latest event in chain order, or null for the first event of a document. */
async function latestChainedHash(db: D1Database, documentId: string): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT chain_hash FROM sign_events
       WHERE document_id = ? AND chain_hash IS NOT NULL
       ORDER BY at DESC, rowid DESC LIMIT 1`,
    )
    .bind(documentId)
    .first<{ chain_hash: string }>();
  return row?.chain_hash ?? null;
}

/**
 * Appends one event and its HMAC.
 *
 * Without a usable key the row is still recorded, with NULL chain columns,
 * exactly like a pre-0009 row. That degrades the audit trail to "unchained"
 * instead of rejecting the signing action.
 *
 * A unique (document_id, prev_hash) index turns a lost race into a constraint
 * error. We re-read the winner and retry, which keeps two signers signing at
 * once from forking the chain.
 */
export async function appendEvent(
  db: D1Database,
  fields: EventChainFields,
  hexKey: string | undefined,
): Promise<void> {
  const key = await hmacKey(hexKey);
  if (!key) {
    await bindInsert(db, fields, null, null).run();
    return;
  }

  for (let attempt = 0; ; attempt += 1) {
    const previous = await latestChainedHash(db, fields.documentId);
    const prevHash = previous ?? GENESIS_PREV_HASH;
    const hash = await chainHash(key, fields, prevHash);
    try {
      await bindInsert(db, fields, prevHash, hash).run();
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= 2 || !/UNIQUE constraint/i.test(message)) throw error;
    }
  }
}

interface StoredChainRow {
  id: string;
  document_id: string;
  signer_id: string | null;
  kind: string;
  at: number;
  ip_hash: string | null;
  detail: string | null;
  document_hash: string | null;
  prev_hash: string | null;
  chain_hash: string | null;
}

/**
 * Recomputes the whole chain for one document, in the same order the audit
 * list shows: `at` ascending, insertion order as the tie-breaker.
 *
 * - `unchained`: every row predates chaining, or the key was absent while the
 *   rows were written. Nothing to prove, no error.
 * - `unverifiable`: rows have hashes but this deployment has no key.
 * - `broken`: a row's previous link or its HMAC does not match.
 * - `intact`: every chained row verifies; `legacy` counts older rows outside it.
 */
export async function verifyEventChain(
  db: D1Database,
  documentId: string,
  hexKey: string | undefined,
): Promise<ChainVerification> {
  const result = await db
    .prepare(
      `SELECT id, document_id, signer_id, kind, at, ip_hash, detail, document_hash,
              prev_hash, chain_hash
       FROM sign_events
       WHERE document_id = ?
       ORDER BY at ASC, rowid ASC`,
    )
    .bind(documentId)
    .all<StoredChainRow>();
  const rows = result.results;
  const chained = rows.filter((row) => row.chain_hash !== null).length;
  const legacy = rows.length - chained;
  const key = await hmacKey(hexKey);

  if (chained === 0) return { state: 'unchained', chained, legacy, keyed: Boolean(key) };
  if (!key) return { state: 'unverifiable', chained, legacy, keyed: false };

  let expectedPrev = GENESIS_PREV_HASH;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.chain_hash === null) continue;
    const fields: EventChainFields = {
      id: row.id,
      documentId: row.document_id,
      signerId: row.signer_id,
      kind: row.kind,
      at: row.at,
      ipHash: row.ip_hash,
      detail: row.detail,
      documentHash: row.document_hash,
    };
    const expected = await chainHash(key, fields, expectedPrev);
    if (row.prev_hash !== expectedPrev || row.chain_hash !== expected) {
      return {
        state: 'broken',
        chained,
        legacy,
        brokenAt: index + 1,
        brokenEventId: row.id,
        keyed: true,
      };
    }
    expectedPrev = row.chain_hash;
  }

  return { state: 'intact', chained, legacy, keyed: true };
}
