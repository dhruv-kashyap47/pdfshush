/**
 * Sign & route.
 *
 * MVP: a sender uploads one PDF, places signature fields for named signers,
 * and each signer gets a single-use expiring link. The signer draws in the
 * browser; the PNG lands in R2 and a hashed-IP event lands in D1. When every
 * signer has signed, the sender's dashboard fetches the original and the
 * signatures, seals the PDF locally with the worker engine (pdf-lib never runs
 * in this Worker) and uploads the sealed file back.
 *
 * What is stored: the PDF and signatures in R2, state and the audit trail in D1.
 * The retention sweep deletes both. What is not stored: an email address beyond
 * the signer row, an unhashed IP, or a plaintext token (unless the optional
 * SIGN_TOKEN_KEY encrypts it for reminders).
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../app-env.js';
import type { Env } from '../env.js';
import {
  fail,
  readBytesLimited,
  readFormDataLimited,
  readJsonObjectResult,
  sameOriginRequest,
  webOrigin,
} from '../lib/http.js';
import { clientAddress, underWindowLimit } from '../lib/rate-limit.js';
import { dispatchOutbox } from '../sign/email.js';
import { verifyEventChain } from '../sign/chain.js';
import {
  commitDecline,
  commitSignature,
  createDocument,
  getDocument,
  getEvents,
  getFields,
  getOutbox,
  getSignerByTokenHash,
  getSigners,
  insertEvent,
  insertField,
  insertOutbox,
  insertSigner,
  listDocuments,
  markSealedRecord,
  pendingInvites,
  recordViewedOnce,
  voidDocumentRecord,
  type SignFieldRow,
  type SignSignerRow,
} from '../sign/store.js';
import {
  encryptToken,
  ipHashFor,
  newSignToken,
  ownerKey as hashOwnerToken,
  readOwnerToken,
  readSha256,
  tokenHash,
} from '../sign/tokens.js';

export const signRoutes = new Hono<AppEnv>();

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SIGNERS = 10;
const MAX_FIELDS = 40;
const MAX_PAGES = 80;
const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
/** Base64 expands by 4/3, plus the JSON envelope. */
const MAX_SIGNATURE_BODY_BYTES = 4 * 1024 * 1024;
const MAX_SEALED_BYTES = 30 * 1024 * 1024;
const SIGNER_SESSION_PER_MINUTE = 120;
/** Multipart headers, field names and the JSON signers/fields scrub. */
const FORM_OVERHEAD_BYTES = 1024 * 1024;
/** A link is a capability, but a flood of reads is still a cost we refuse. */
const SIGNER_DECLINE_PER_DAY = 20;

interface UploadSigner {
  name: string;
  email?: string;
}

interface UploadField {
  signerIndex: number;
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

function intFrom(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function config(env: Env) {
  return {
    linkTtlDays: intFrom(env.SIGN_LINK_TTL_DAYS, 14, 1, 60),
    retentionDays: intFrom(env.SIGN_RETENTION_DAYS, 30, 1, 180),
    dailyCap: intFrom(env.SIGN_DAILY_DOCS_PER_IP, 10, 1, 100),
    maxBytes: intFrom(env.SIGN_MAX_DOC_BYTES, 20 * 1024 * 1024, 1024 * 1024, 40 * 1024 * 1024),
  };
}

function emailConfigured(env: Env): boolean {
  return Boolean(env.EMAIL && env.SIGN_FROM_EMAIL?.trim());
}

function formString(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  return typeof value === 'string' ? value : undefined;
}

function jsonArray(value: string | undefined): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && new TextDecoder('latin1').decode(bytes.subarray(0, 5)) === '%PDF-';
}

function isPng(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function base64ToBytes(value: string): Uint8Array | undefined {
  const raw = value.replace(/^data:image\/png;base64,/i, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return undefined;
  try {
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return undefined;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

async function ownerFrom(c: Context<AppEnv>): Promise<{ token: string; key: string } | undefined> {
  const token = readOwnerToken(c.req.header('x-sign-owner'));
  if (!token) return undefined;
  return { token, key: await hashOwnerToken(token) };
}

function signLink(env: Env, requestUrl: string, token: string): string {
  return `${webOrigin(env, requestUrl)}/sign/${token}`;
}

async function event(
  c: Context<AppEnv>,
  documentId: string,
  kind: string,
  options: {
    signerId?: string;
    documentHash?: string;
    detail?: unknown;
  } = {},
): Promise<void> {
  await insertEvent(
    c.env.DB,
    {
      id: crypto.randomUUID(),
      documentId,
      signerId: options.signerId ?? null,
      kind,
      at: Date.now(),
      ipHash: await ipHashFor(clientAddress(c), documentId, c.env.SIGN_TOKEN_KEY),
      ...(options.detail !== undefined ? { detail: options.detail } : {}),
      documentHash: options.documentHash ?? null,
    },
    c.env.SIGN_TOKEN_KEY,
  );
}

function publicSigner(signer: SignSignerRow) {
  return {
    id: signer.id,
    name: signer.name,
    email: signer.email,
    status: signer.status,
    signedAt: signer.signed_at,
    declinedAt: signer.declined_at,
  };
}

function publicField(field: SignFieldRow) {
  return {
    id: field.id,
    signerId: field.signer_id,
    pageIndex: field.page_index,
    x: field.x,
    y: field.y,
    width: field.width,
    height: field.height,
    kind: field.kind,
  };
}

async function documentForSigner(c: Context<AppEnv>, token: string) {
  const hash = await tokenHash(token);
  const signer = await getSignerByTokenHash(c.env.DB, hash);
  if (!signer) return undefined;
  const now = Date.now();
  if (signer.doc_expires_at <= now || signer.doc_status === 'expired') {
    return { signer, expired: true as const };
  }
  return { signer, expired: false as const, hash };
}

/* -------------------------------------------------------------- sender API */

signRoutes.post('/api/sign/documents', async (c) => {
  if (!sameOriginRequest(c)) return fail(c, 403, 'origin', 'Same-origin requests only.');
  const owner = await ownerFrom(c);
  if (!owner) return fail(c, 401, 'owner_required', 'This browser has no signing-workspace key yet.');
  if (!c.env.DOCUMENTS) {
    return fail(c, 503, 'sign_storage_unavailable', 'Sign & route is not configured on this deployment.');
  }

  const limits = config(c.env);
  if (!(await underWindowLimit(c, 'sign:create-ip', limits.dailyCap, DAY_MS))) {
    const response = fail(
      c,
      429,
      'sign_daily_quota',
      'This browser has created its free documents for today. Try again after 00:00 UTC.',
    );
    response.headers.set(
      'Retry-After',
      String(Math.ceil(((Math.floor(Date.now() / DAY_MS) + 1) * DAY_MS - Date.now()) / 1000)),
    );
    return response;
  }

  const uploadCap = limits.maxBytes + FORM_OVERHEAD_BYTES;
  const declared = Number(c.req.header('content-length') ?? '');
  if (Number.isFinite(declared) && declared > uploadCap) {
    return fail(c, 413, 'file_too_large', `The upload must be under ${Math.round(uploadCap / 1024 / 1024)} MB.`);
  }
  // `c.req.formData()` buffers the whole body before `file.size` is checked, so
  // a chunked upload could allocate past the document limit. The helper counts
  // streamed bytes and rejects an oversized body before the parser sees it.
  const parsed = await readFormDataLimited(c.req.raw, uploadCap);
  if (!parsed.ok) {
    if (parsed.reason === 'too_large') {
      return fail(c, 413, 'file_too_large', `The upload must be under ${Math.round(uploadCap / 1024 / 1024)} MB.`);
    }
    return fail(c, 400, 'invalid_body', 'Upload a PDF with the document metadata.');
  }
  const form = parsed.form;

  const file = form.get('file');
  if (!(file instanceof File)) return fail(c, 400, 'file_required', 'Choose a PDF to send.');
  if (file.size <= 0) return fail(c, 400, 'file_empty', 'That PDF is empty.');
  if (file.size > limits.maxBytes) {
    return fail(c, 413, 'file_too_large', `The PDF must be under ${Math.round(limits.maxBytes / 1024 / 1024)} MB.`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isPdf(bytes)) return fail(c, 400, 'not_pdf', 'That file is not a PDF.');

  const pageCount = Number(form.get('pageCount'));
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_PAGES) {
    return fail(c, 400, 'invalid_pages', `Documents may have 1–${MAX_PAGES} pages.`);
  }
  const documentHash = readSha256(form.get('documentHash'));
  if (!documentHash) return fail(c, 400, 'invalid_hash', 'The document hash is missing or malformed.');

  const signersInput = jsonArray(formString(form, 'signers'));
  if (!Array.isArray(signersInput) || signersInput.length < 1 || signersInput.length > MAX_SIGNERS) {
    return fail(c, 400, 'invalid_signers', `Add between 1 and ${MAX_SIGNERS} signers.`);
  }
  const signers: UploadSigner[] = [];
  for (const entry of signersInput) {
    const value = entry as { name?: unknown; email?: unknown };
    const name = typeof value.name === 'string' ? value.name.trim().slice(0, 100) : '';
    const email = typeof value.email === 'string' ? value.email.trim().slice(0, 200) : '';
    if (name.length === 0) return fail(c, 400, 'invalid_signers', 'Every signer needs a name.');
    if (email.length > 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return fail(c, 400, 'invalid_signers', `“${email}” is not a valid email address.`);
    }
    signers.push({ name, ...(email ? { email } : {}) });
  }

  const fieldsInput = jsonArray(formString(form, 'fields'));
  if (!Array.isArray(fieldsInput) || fieldsInput.length < 1 || fieldsInput.length > MAX_FIELDS) {
    return fail(c, 400, 'invalid_fields', `Place between 1 and ${MAX_FIELDS} signature fields.`);
  }
  const fields: UploadField[] = [];
  for (const entry of fieldsInput) {
    const value = entry as Record<string, unknown>;
    const signerIndex = Number(value.signerIndex);
    const pageIndex = Number(value.pageIndex);
    const x = Number(value.x);
    const y = Number(value.y);
    const width = Number(value.width);
    const height = Number(value.height);
    if (
      !Number.isInteger(signerIndex) ||
      signerIndex < 0 ||
      signerIndex >= signers.length ||
      !Number.isInteger(pageIndex) ||
      pageIndex < 0 ||
      pageIndex >= pageCount ||
      ![x, y, width, height].every(Number.isFinite) ||
      x < 0 ||
      y < 0 ||
      width <= 0.01 ||
      height <= 0.01 ||
      x + width > 1.001 ||
      y + height > 1.001
    ) {
      return fail(c, 400, 'invalid_fields', 'A signature field is outside its page.');
    }
    fields.push({ signerIndex, pageIndex, x, y, width, height });
  }
  for (let index = 0; index < signers.length; index += 1) {
    if (!fields.some((field) => field.signerIndex === index)) {
      return fail(c, 400, 'invalid_fields', `Place at least one signature field for ${signers[index]!.name}.`);
    }
  }

  const expiresInDays = intFrom(formString(form, 'expiresInDays'), limits.linkTtlDays, 1, 60);
  const now = Date.now();
  const id = crypto.randomUUID();
  const originalKey = `sign/${id}/original.pdf`;
  const title = (formString(form, 'title')?.trim() || file.name).slice(0, 200);
  const expiresAt = now + expiresInDays * DAY_MS;
  const retentionUntil = now + Math.max(limits.retentionDays, expiresInDays) * DAY_MS;

  const signerRows: SignSignerRow[] = [];
  const links: { id: string; name: string; email: string | null; link: string }[] = [];
  for (const signer of signers) {
    const token = newSignToken();
    const row: SignSignerRow = {
      id: crypto.randomUUID(),
      document_id: id,
      name: signer.name,
      email: signer.email ?? null,
      token_hash: await tokenHash(token),
      token_enc: await encryptToken(token, c.env.SIGN_TOKEN_KEY),
      status: 'pending',
      created_at: now,
      signed_at: null,
      declined_at: null,
      decline_reason: null,
      signature_key: null,
    };
    signerRows.push(row);
    links.push({
      id: row.id,
      name: row.name,
      email: row.email,
      link: signLink(c.env, c.req.url, token),
    });
  }

  try {
    await c.env.DOCUMENTS.put(originalKey, bytes, {
      httpMetadata: { contentType: 'application/pdf' },
    });
    await createDocument(c.env.DB, {
      id,
      owner_key: owner.key,
      title,
      file_name: file.name.slice(0, 200),
      page_count: pageCount,
      original_key: originalKey,
      document_hash: documentHash,
      status: 'sent',
      created_at: now,
      expires_at: expiresAt,
      retention_until: retentionUntil,
      sealed_key: null,
      sealed_hash: null,
      sealed_at: null,
      voided_at: null,
      void_reason: null,
    });
    for (const row of signerRows) await insertSigner(c.env.DB, row);
    for (const field of fields) {
      await insertField(c.env.DB, {
        id: crypto.randomUUID(),
        document_id: id,
        signer_id: signerRows[field.signerIndex]!.id,
        page_index: field.pageIndex,
        x: field.x,
        y: field.y,
        width: field.width,
        height: field.height,
        kind: 'signature',
      });
    }
  } catch (error) {
    await c.env.DOCUMENTS.delete(originalKey).catch(() => undefined);
    console.error('sign document create failed', error);
    return fail(c, 500, 'sign_create_failed', 'The document could not be saved.');
  }

  await event(c, id, 'created', { documentHash, detail: { signers: signers.length, pages: pageCount } });
  await event(c, id, 'sent', { documentHash, detail: { expiresAt } });

  const dispatched: Promise<unknown>[] = [];
  for (let index = 0; index < signerRows.length; index += 1) {
    const row = signerRows[index]!;
    const link = links[index]!;
    const outboxId = crypto.randomUUID();
    await insertOutbox(c.env.DB, {
      id: outboxId,
      documentId: id,
      signerId: row.id,
      kind: 'invite',
      createdAt: now,
      payload: {
        ...(row.email ? { to: row.email } : {}),
        name: row.name,
        title,
        link: link.link,
        expiresAt,
        kind: 'invite',
      },
    });
    dispatched.push(dispatchOutbox(c.env, outboxId));
  }
  if (dispatched.length > 0) c.executionCtx.waitUntil(Promise.all(dispatched));

  return c.json(
    {
      id,
      title,
      expiresAt,
      retentionUntil,
      emailConfigured: emailConfigured(c.env),
      signers: links,
    },
    201,
  );
});

signRoutes.get('/api/sign/documents', async (c) => {
  const owner = await ownerFrom(c);
  if (!owner) return fail(c, 401, 'owner_required', 'This browser has no signing-workspace key yet.');
  const rows = await listDocuments(c.env.DB, owner.key);
  return c.json({
    documents: rows.map((row) => ({
      id: row.id,
      title: row.title,
      fileName: row.file_name,
      pageCount: row.page_count,
      status: row.status,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      retentionUntil: row.retention_until,
      sealedAt: row.sealed_at,
      signerCount: row.signer_count,
      signedCount: row.signed_count,
    })),
    emailConfigured: emailConfigured(c.env),
  });
});

signRoutes.get('/api/sign/documents/:id', async (c) => {
  const owner = await ownerFrom(c);
  if (!owner) return fail(c, 401, 'owner_required', 'This browser has no signing-workspace key yet.');
  const doc = await getDocument(c.env.DB, c.req.param('id'), owner.key);
  if (!doc) return fail(c, 404, 'not_found', 'No such document in this workspace.');
  const [signers, fields, events, invites, auditChain] = await Promise.all([
    getSigners(c.env.DB, doc.id),
    getFields(c.env.DB, doc.id),
    getEvents(c.env.DB, doc.id),
    pendingInvites(c.env.DB, doc.id),
    verifyEventChain(c.env.DB, doc.id, c.env.SIGN_TOKEN_KEY),
  ]);
  const outbox = await Promise.all(invites.map((invite) => getOutbox(c.env.DB, invite.id)));
  const pendingLinks = outbox
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .map((row) => {
      try {
        const payload = JSON.parse(row.payload) as { link?: string; name?: string };
        return {
          outboxId: row.id,
          signerId: row.signer_id,
          name: payload.name,
          link: payload.link,
          lastError: row.last_error,
        };
      } catch {
        return undefined;
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

  return c.json({
    document: {
      id: doc.id,
      title: doc.title,
      fileName: doc.file_name,
      pageCount: doc.page_count,
      status: doc.status,
      createdAt: doc.created_at,
      expiresAt: doc.expires_at,
      retentionUntil: doc.retention_until,
      documentHash: doc.document_hash,
      sealedAt: doc.sealed_at,
      sealedHash: doc.sealed_hash,
      voidedAt: doc.voided_at,
      voidReason: doc.void_reason,
    },
    signers: signers.map(publicSigner),
    fields: fields.map(publicField),
    events,
    auditChain,
    pendingLinks,
    emailConfigured: emailConfigured(c.env),
  });
});

signRoutes.post('/api/sign/documents/:id/void', async (c) => {
  const owner = await ownerFrom(c);
  if (!owner) return fail(c, 401, 'owner_required', 'This browser has no signing-workspace key yet.');
  const doc = await getDocument(c.env.DB, c.req.param('id'), owner.key);
  if (!doc) return fail(c, 404, 'not_found', 'No such document in this workspace.');
  if (doc.status === 'sealed') return fail(c, 409, 'sealed', 'A sealed document cannot be voided.');
  if (doc.status === 'void') return c.json({ ok: true, status: 'void' });
  const parsed = await readJsonObjectResult(c);
  if (!parsed.ok) return fail(c, 413, 'payload_too_large', 'That request body is too large.');
  const body = parsed.body as { reason?: unknown };
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
  const commit = await voidDocumentRecord(
    c.env.DB,
    doc.id,
    owner.key,
    Date.now(),
    reason || 'Voided by sender',
  );
  if (!commit.voided) {
    if (commit.docStatus === 'void') return c.json({ ok: true, status: 'void' });
    return fail(
      c,
      409,
      commit.docStatus === 'sealed' ? 'sealed' : 'not_voidable',
      commit.docStatus === 'sealed'
        ? 'A sealed document cannot be voided.'
        : 'This document has already completed signing and cannot be voided.',
    );
  }
  await event(c, doc.id, 'voided', {
    documentHash: doc.document_hash,
    detail: reason ? { reason } : undefined,
  });
  const signers = await getSigners(c.env.DB, doc.id);
  for (const signer of signers) {
    const outboxId = crypto.randomUUID();
    await insertOutbox(c.env.DB, {
      id: outboxId,
      documentId: doc.id,
      signerId: signer.id,
      kind: 'void',
      createdAt: Date.now(),
      payload: {
        ...(signer.email ? { to: signer.email } : {}),
        name: signer.name,
        title: doc.title,
        kind: 'void',
      },
    });
    await dispatchOutbox(c.env, outboxId);
  }
  return c.json({ ok: true, status: 'void' });
});

signRoutes.get('/api/sign/documents/:id/original', async (c) => {
  const owner = await ownerFrom(c);
  if (!owner) return fail(c, 401, 'owner_required', 'This browser has no signing-workspace key yet.');
  if (!c.env.DOCUMENTS) return fail(c, 503, 'sign_storage_unavailable', 'Storage is not configured.');
  const doc = await getDocument(c.env.DB, c.req.param('id'), owner.key);
  if (!doc) return fail(c, 404, 'not_found', 'No such document.');
  const object = await c.env.DOCUMENTS.get(doc.original_key);
  if (!object) return fail(c, 404, 'not_found', 'The original file is gone.');
  return new Response(object.body as BodyInit, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${doc.file_name.replace(/[^\w.-]+/g, '-')}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
});

signRoutes.get('/api/sign/documents/:id/sealed', async (c) => {
  const owner = await ownerFrom(c);
  if (!owner) return fail(c, 401, 'owner_required', 'This browser has no signing-workspace key yet.');
  if (!c.env.DOCUMENTS) return fail(c, 503, 'sign_storage_unavailable', 'Storage is not configured.');
  const doc = await getDocument(c.env.DB, c.req.param('id'), owner.key);
  if (!doc || !doc.sealed_key) return fail(c, 404, 'not_sealed', 'This document is not sealed yet.');
  const object = await c.env.DOCUMENTS.get(doc.sealed_key);
  if (!object) return fail(c, 404, 'not_found', 'The sealed file is gone.');
  return new Response(object.body as BodyInit, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${doc.title.replace(/[^\w.-]+/g, '-') || 'signed'}-sealed.pdf"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
});

signRoutes.get('/api/sign/documents/:id/signatures', async (c) => {
  const owner = await ownerFrom(c);
  if (!owner) return fail(c, 401, 'owner_required', 'This browser has no signing-workspace key yet.');
  if (!c.env.DOCUMENTS) return fail(c, 503, 'sign_storage_unavailable', 'Storage is not configured.');
  const doc = await getDocument(c.env.DB, c.req.param('id'), owner.key);
  if (!doc) return fail(c, 404, 'not_found', 'No such document.');
  if (doc.status !== 'signed' && doc.status !== 'sealed') {
    return fail(c, 409, 'not_ready', 'Every signer must finish before the PDF can be sealed.');
  }
  const [signers, fields, events] = await Promise.all([
    getSigners(c.env.DB, doc.id),
    getFields(c.env.DB, doc.id),
    getEvents(c.env.DB, doc.id),
  ]);
  const signatures: { signerId: string; name: string; email: string | null; signedAt: number | null; pngBase64: string }[] = [];
  for (const signer of signers) {
    if (signer.status !== 'signed') continue;
    const key = signer.signature_key ?? `sign/${doc.id}/signature-${signer.id}.png`;
    const object = await c.env.DOCUMENTS.get(key);
    if (!object) continue;
    signatures.push({
      signerId: signer.id,
      name: signer.name,
      email: signer.email,
      signedAt: signer.signed_at,
      pngBase64: bytesToBase64(new Uint8Array(await object.arrayBuffer())),
    });
  }
  return c.json({
    document: {
      id: doc.id,
      title: doc.title,
      fileName: doc.file_name,
      documentHash: doc.document_hash,
      pageCount: doc.page_count,
      createdAt: doc.created_at,
      expiresAt: doc.expires_at,
      retentionUntil: doc.retention_until,
      status: doc.status,
      sealedHash: doc.sealed_hash,
    },
    signers: signers.map(publicSigner),
    fields: fields.map(publicField),
    events,
    signatures,
  });
});

signRoutes.put('/api/sign/documents/:id/sealed', async (c) => {
  const owner = await ownerFrom(c);
  if (!owner) return fail(c, 401, 'owner_required', 'This browser has no signing-workspace key yet.');
  if (!c.env.DOCUMENTS) return fail(c, 503, 'sign_storage_unavailable', 'Storage is not configured.');
  const doc = await getDocument(c.env.DB, c.req.param('id'), owner.key);
  if (!doc) return fail(c, 404, 'not_found', 'No such document.');
  const sealedHash = readSha256(c.req.header('x-sealed-hash'));
  if (!sealedHash) return fail(c, 400, 'invalid_hash', 'The sealed hash is missing or malformed.');
  if (doc.status === 'sealed') {
    if (doc.sealed_hash === sealedHash) return c.json({ ok: true, sealedHash });
    return fail(
      c,
      409,
      'sealed_mismatch',
      'This document already has a different sealed file. Sealing is not replaceable.',
    );
  }
  if (doc.status !== 'signed') {
    return fail(c, 409, 'not_ready', 'Every signer must finish before the sealed PDF can be stored.');
  }
  // Read with a ceiling rather than `arrayBuffer()`: a chunked upload must not
  // be able to allocate past the 30 MB sealed-file limit before it is refused.
  const bytes = await readBytesLimited(c.req.raw, MAX_SEALED_BYTES);
  if (!bytes) return fail(c, 413, 'file_too_large', 'The sealed PDF is too large.');
  if (bytes.byteLength < 5 || !isPdf(bytes)) return fail(c, 400, 'not_pdf', 'The sealed upload is not a PDF.');
  // A per-hash key means two concurrent seal attempts cannot overwrite each
  // other's bytes before the conditional D1 write decides which one wins.
  const key = `sign/${doc.id}/sealed-${sealedHash}.pdf`;
  await c.env.DOCUMENTS.put(key, bytes, { httpMetadata: { contentType: 'application/pdf' } });
  let commit: Awaited<ReturnType<typeof markSealedRecord>>;
  try {
    commit = await markSealedRecord(c.env.DB, doc.id, owner.key, key, sealedHash, Date.now());
  } catch (error) {
    await c.env.DOCUMENTS.delete(key).catch(() => undefined);
    throw error;
  }
  if (!commit.sealed) {
    if (commit.doc?.sealed_hash !== sealedHash) await c.env.DOCUMENTS.delete(key);
    return fail(
      c,
      409,
      commit.mismatch ? 'sealed_mismatch' : 'not_ready',
      commit.mismatch
        ? 'This document already has a different sealed file. Sealing is not replaceable.'
        : 'The document changed while sealing. Refresh the dashboard and try again.',
    );
  }
  await event(c, doc.id, 'sealed', { documentHash: sealedHash, detail: { originalHash: doc.document_hash } });
  return c.json({ ok: true, sealedHash });
});

/* -------------------------------------------------------------- signer API */

signRoutes.get('/api/sign/session/:token', async (c) => {
  const token = c.req.param('token');
  const hash = await tokenHash(token);
  if (!(await underWindowLimit(c, 'sign:session', SIGNER_SESSION_PER_MINUTE, 60_000, hash))) {
    return fail(c, 429, 'rate_limited', 'Too many requests for this link. Wait a minute.');
  }
  const result = await documentForSigner(c, token);
  if (!result) return fail(c, 404, 'not_found', 'This signing link is not valid.');
  if (result.expired) return fail(c, 410, 'link_expired', 'This signing link has expired.');
  const signer = result.signer;
  if (signer.doc_status === 'void' || signer.doc_status === 'declined') {
    return fail(c, 410, 'link_closed', 'This signing request is closed.');
  }
  await recordViewedOnce(
    c.env.DB,
    signer.document_id,
    signer.id,
    Date.now(),
    await ipHashFor(clientAddress(c), signer.document_id, c.env.SIGN_TOKEN_KEY),
    c.req.header('user-agent'),
    c.env.SIGN_TOKEN_KEY,
  );
  const fields = (await getFields(c.env.DB, signer.document_id)).filter(
    (field) => field.signer_id === signer.id,
  );
  return c.json({
    document: {
      id: signer.document_id,
      title: signer.doc_title,
      fileName: signer.doc_file_name,
      pageCount: signer.doc_page_count,
      status: signer.doc_status,
      expiresAt: signer.doc_expires_at,
      sealed: Boolean(signer.doc_sealed_key),
    },
    signer: {
      id: signer.id,
      name: signer.name,
      email: signer.email,
      status: signer.status,
      signedAt: signer.signed_at,
    },
    fields: fields.map(publicField),
    canSign: signer.status === 'pending' && signer.doc_status === 'sent',
    sealed: Boolean(signer.doc_sealed_key),
  });
});

signRoutes.get('/api/sign/session/:token/document', async (c) => {
  if (!c.env.DOCUMENTS) return fail(c, 503, 'sign_storage_unavailable', 'Storage is not configured.');
  const token = c.req.param('token');
  if (
    !(await underWindowLimit(
      c,
      'sign:session',
      SIGNER_SESSION_PER_MINUTE,
      60_000,
      await tokenHash(token),
    ))
  ) {
    return fail(c, 429, 'rate_limited', 'Too many requests for this link. Wait a minute.');
  }
  const result = await documentForSigner(c, token);
  if (!result) return fail(c, 404, 'not_found', 'This signing link is not valid.');
  if (result.expired) return fail(c, 410, 'link_expired', 'This signing link has expired.');
  if (result.signer.doc_status === 'void' || result.signer.doc_status === 'declined') {
    return fail(c, 410, 'link_closed', 'This signing request is closed.');
  }
  const key = result.signer.doc_sealed_key ?? (await getDocument(c.env.DB, result.signer.document_id))?.original_key;
  if (!key) return fail(c, 404, 'not_found', 'The document is gone.');
  const object = await c.env.DOCUMENTS.get(key);
  if (!object) return fail(c, 404, 'not_found', 'The document is gone.');
  return new Response(object.body as BodyInit, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="${result.signer.doc_file_name.replace(/[^\w.-]+/g, '-')}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
});

signRoutes.post('/api/sign/session/:token/sign', async (c) => {
  if (!sameOriginRequest(c)) return fail(c, 403, 'origin', 'Same-origin requests only.');
  if (!c.env.DOCUMENTS) return fail(c, 503, 'sign_storage_unavailable', 'Sign & route is not configured.');
  const token = c.req.param('token');
  const hash = await tokenHash(token);
  if (!(await underWindowLimit(c, 'sign:attempt', 20, DAY_MS, hash))) {
    return fail(c, 429, 'rate_limited', 'Too many signing attempts for this link. Try again tomorrow.');
  }
  const result = await documentForSigner(c, token);
  if (!result) return fail(c, 404, 'not_found', 'This signing link is not valid.');
  if (result.expired) return fail(c, 410, 'link_expired', 'This signing link has expired.');
  const signer = result.signer;
  if (signer.doc_status !== 'sent' || signer.status !== 'pending') {
    return fail(c, 409, 'not_signable', 'This signature request is no longer open.');
  }

  const parsed = await readJsonObjectResult(c, MAX_SIGNATURE_BODY_BYTES);
  if (!parsed.ok) {
    return fail(c, 413, 'signature_too_large', 'The signature image is too large.');
  }
  const body = parsed.body as { signaturePng?: unknown };
  if (typeof body.signaturePng !== 'string') {
    return fail(c, 400, 'signature_required', 'Draw a signature first.');
  }
  const bytes = base64ToBytes(body.signaturePng);
  if (!bytes || !isPng(bytes)) return fail(c, 400, 'invalid_signature', 'The signature must be a PNG.');
  if (bytes.byteLength > MAX_SIGNATURE_BYTES) {
    return fail(c, 413, 'signature_too_large', 'The signature image is too large.');
  }

  const key = `sign/${signer.document_id}/signature-${signer.id}-${crypto.randomUUID()}.png`;
  await c.env.DOCUMENTS.put(key, bytes, { httpMetadata: { contentType: 'image/png' } });
  const now = Date.now();
  let commit: Awaited<ReturnType<typeof commitSignature>>;
  try {
    commit = await commitSignature(c.env.DB, signer.document_id, signer.id, now, key);
  } catch (error) {
    await c.env.DOCUMENTS.delete(key).catch(() => undefined);
    throw error;
  }
  if (!commit.signed) {
    await c.env.DOCUMENTS.delete(key);
    const closed = commit.docStatus === 'void' || commit.docStatus === 'declined' || commit.docStatus === 'expired';
    return fail(
      c,
      closed ? 410 : 409,
      closed ? 'link_closed' : 'not_signable',
      closed
        ? 'This signing request was closed before the signature was recorded.'
        : 'This signature request is no longer open.',
    );
  }

  await event(c, signer.document_id, 'signed', {
    signerId: signer.id,
    documentHash: signer.doc_document_hash,
    detail: { signatureBytes: bytes.byteLength },
  });

  const allSigned = commit.docStatus === 'signed' || commit.docStatus === 'sealed';
  if (allSigned) {
    await event(c, signer.document_id, 'signed', {
      documentHash: signer.doc_document_hash,
      detail: { allSigned: true },
    });
  }
  return c.json({ ok: true, allSigned, status: allSigned ? 'signed' : 'sent' });
});

signRoutes.post('/api/sign/session/:token/decline', async (c) => {
  if (!sameOriginRequest(c)) return fail(c, 403, 'origin', 'Same-origin requests only.');
  const token = c.req.param('token');
  if (
    !(await underWindowLimit(
      c,
      'sign:decline',
      SIGNER_DECLINE_PER_DAY,
      DAY_MS,
      await tokenHash(token),
    ))
  ) {
    return fail(c, 429, 'rate_limited', 'Too many attempts for this link. Try again tomorrow.');
  }
  const result = await documentForSigner(c, token);
  if (!result) return fail(c, 404, 'not_found', 'This signing link is not valid.');
  if (result.expired) return fail(c, 410, 'link_expired', 'This signing link has expired.');
  const signer = result.signer;
  if (signer.doc_status !== 'sent' || signer.status !== 'pending') {
    return fail(c, 409, 'not_signable', 'This signature request is no longer open.');
  }
  const parsed = await readJsonObjectResult(c);
  if (!parsed.ok) return fail(c, 413, 'payload_too_large', 'That request body is too large.');
  const body = parsed.body as { reason?: unknown };
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
  const commit = await commitDecline(c.env.DB, signer.document_id, signer.id, Date.now(), reason);
  if (!commit.declined) {
    return fail(
      c,
      409,
      'not_signable',
      'This signature request is no longer open.',
    );
  }
  await event(c, signer.document_id, 'declined', {
    signerId: signer.id,
    documentHash: signer.doc_document_hash,
    detail: reason ? { reason } : undefined,
  });
  return c.json({ ok: true, status: 'declined' });
});

signRoutes.get('/api/sign/session/:token/sealed', async (c) => {
  if (!c.env.DOCUMENTS) return fail(c, 503, 'sign_storage_unavailable', 'Storage is not configured.');
  const token = c.req.param('token');
  if (
    !(await underWindowLimit(
      c,
      'sign:session',
      SIGNER_SESSION_PER_MINUTE,
      60_000,
      await tokenHash(token),
    ))
  ) {
    return fail(c, 429, 'rate_limited', 'Too many requests for this link. Wait a minute.');
  }
  const result = await documentForSigner(c, token);
  if (!result) return fail(c, 404, 'not_found', 'This signing link is not valid.');
  // Every signer-facing read checks the link clock, including the sealed copy.
  if (result.expired) return fail(c, 410, 'link_expired', 'This signing link has expired.');
  const signer = result.signer;
  if (signer.doc_status === 'void' || signer.doc_status === 'declined') {
    return fail(c, 410, 'link_closed', 'This signing request is closed.');
  }
  if (!signer.doc_sealed_key) return fail(c, 409, 'not_sealed', 'The signed PDF is not sealed yet.');
  const object = await c.env.DOCUMENTS.get(signer.doc_sealed_key);
  if (!object) return fail(c, 404, 'not_found', 'The sealed file is gone.');
  return new Response(object.body as BodyInit, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${signer.doc_title.replace(/[^\w.-]+/g, '-') || 'signed'}-sealed.pdf"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
});
