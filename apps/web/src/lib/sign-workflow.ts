/**
 * Sign-workflow client contract (pure helpers + typed fetches).
 *
 * The owner is a random token in this browser, not an account. It is sent in a
 * header, never a cookie. Signer tokens travel only in their own URL. The
 * document hash and the sealed hash are computed here with WebCrypto, so the
 * edge Worker stays inside its CPU budget.
 */

import { MB } from '@pdfshush/pdf-core';

export const SIGN_LIMITS = {
  maxFileBytes: 20 * MB,
  maxPages: 80,
  maxSigners: 10,
  maxFields: 40,
  maxSignatureBytes: 2 * MB,
  ownerStorageKey: 'pdfshush-sign-owner',
} as const;

export type SignDocStatus =
  | 'draft'
  | 'sent'
  | 'signed'
  | 'sealed'
  | 'declined'
  | 'void'
  | 'expired';

export interface SignDocumentSummary {
  id: string;
  title: string;
  fileName: string;
  pageCount: number;
  status: SignDocStatus;
  createdAt: number;
  expiresAt: number;
  retentionUntil: number;
  sealedAt: number | null;
  signerCount: number;
  signedCount: number;
}

export interface SignDocumentDetail {
  document: {
    id: string;
    title: string;
    fileName: string;
    pageCount: number;
    status: SignDocStatus;
    createdAt: number;
    expiresAt: number;
    retentionUntil: number;
    documentHash: string;
    sealedAt: number | null;
    sealedHash: string | null;
    voidedAt: number | null;
    voidReason: string | null;
  };
  signers: {
    id: string;
    name: string;
    email: string | null;
    status: 'pending' | 'signed' | 'declined';
    signedAt: number | null;
    declinedAt: number | null;
  }[];
  fields: SignField[];
  events: SignEvent[];
  auditChain: SignAuditChain;
  pendingLinks: { outboxId: string; signerId: string | null; name?: string; link?: string; lastError?: string }[];
  emailConfigured: boolean;
}

export interface SignField {
  id: string;
  signerId: string;
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  kind: string;
}

export interface SignEvent {
  id: string;
  document_id: string;
  signer_id: string | null;
  kind: string;
  at: number;
  ip_hash: string | null;
  detail: string | null;
  document_hash: string | null;
  /** Null for rows written before chaining, or while no key was configured. */
  prev_hash?: string | null;
  chain_hash?: string | null;
}

/** What the server recomputed when the owner opened the audit page. */
export interface SignAuditChain {
  state: 'intact' | 'broken' | 'unchained' | 'unverifiable';
  chained: number;
  legacy: number;
  brokenAt?: number;
  brokenEventId?: string;
  keyed: boolean;
}

export interface SignerSession {
  document: {
    id: string;
    title: string;
    fileName: string;
    pageCount: number;
    status: SignDocStatus;
    expiresAt: number;
    sealed: boolean;
  };
  signer: {
    id: string;
    name: string;
    email: string | null;
    status: 'pending' | 'signed' | 'declined';
    signedAt: number | null;
  };
  fields: SignField[];
  canSign: boolean;
  sealed: boolean;
}

export interface SignatureBundle {
  document: {
    id: string;
    title: string;
    fileName: string;
    documentHash: string;
    pageCount: number;
    createdAt: number;
    expiresAt: number;
    retentionUntil: number;
    status: SignDocStatus;
    sealedHash: string | null;
  };
  signers: SignDocumentDetail['signers'];
  fields: SignField[];
  events: SignEvent[];
  signatures: {
    signerId: string;
    name: string;
    email: string | null;
    signedAt: number | null;
    pngBase64: string;
  }[];
}

export class SignApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'SignApiError';
    this.status = status;
    this.code = code;
  }
}

export function signFileIssue(file: { name: string; size: number }): string | undefined {
  if (!/\.pdf$/i.test(file.name)) return 'Choose a PDF. Sign & route sends PDF documents only.';
  if (file.size <= 0) return 'That PDF is empty.';
  if (file.size > SIGN_LIMITS.maxFileBytes) {
    return `That PDF is ${(file.size / MB).toFixed(1)} MB; the limit is 20 MB.`;
  }
  return undefined;
}

/** Random 32-byte owner token, base64url, kept in this browser only. */
export function newOwnerToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getOwnerToken(): string {
  try {
    const existing = window.localStorage.getItem(SIGN_LIMITS.ownerStorageKey);
    if (existing && /^[A-Za-z0-9_-]{32,128}$/.test(existing)) return existing;
  } catch {
    // Private mode or a blocked storage partition: a fresh in-memory token is
    // still better than failing the tool.
  }
  const token = newOwnerToken();
  try {
    window.localStorage.setItem(SIGN_LIMITS.ownerStorageKey, token);
  } catch {
    // Keep the in-memory token for this visit.
  }
  return token;
}

export function resetOwnerToken(): string {
  try {
    window.localStorage.removeItem(SIGN_LIMITS.ownerStorageKey);
  } catch {
    // ignore
  }
  return getOwnerToken();
}

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource));
  let hex = '';
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** A normalized field rectangle that always fits on its page. */
export function clampFieldRect(
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  const w = Math.min(0.6, Math.max(0.08, width));
  const h = Math.min(0.2, Math.max(0.04, height));
  return {
    x: Math.max(0, Math.min(1 - w, x)),
    y: Math.max(0, Math.min(1 - h, y)),
    width: w,
    height: h,
  };
}

export function formatDocumentStatus(status: SignDocStatus): string {
  switch (status) {
    case 'draft':
      return 'Draft';
    case 'sent':
      return 'Waiting for signatures';
    case 'signed':
      return 'All signed, ready to seal';
    case 'sealed':
      return 'Sealed';
    case 'declined':
      return 'Declined';
    case 'void':
      return 'Voided';
    case 'expired':
      return 'Expired';
  }
}

export function formatSignerStatus(status: 'pending' | 'signed' | 'declined'): string {
  if (status === 'signed') return 'Signed';
  if (status === 'declined') return 'Declined';
  return 'Pending';
}

export function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * The audit-chain sentence. Verification runs on the server when the owner
 * opens the document, so this never has to re-implement HMAC in the tab.
 */
export function describeAuditChain(chain: SignAuditChain): {
  tone: 'ok' | 'warning' | 'error';
  label: string;
  body: string;
} {
  const events = (count: number) => `${count} event${count === 1 ? '' : 's'}`;
  switch (chain.state) {
    case 'intact':
      return {
        tone: 'ok',
        label: `Audit chain intact (${events(chain.chained)})`,
        body:
          chain.legacy > 0
            ? `${events(chain.legacy)} recorded before chaining existed ${chain.legacy === 1 ? 'is' : 'are'} not covered. The chain detects edits to the stored event rows by anyone without the server key; it is not a qualified signature or a certificate.`
            : 'Each event commits to the one before it. This detects edits to the stored event rows by anyone without the server key; it is not a qualified signature or a certificate.',
      };
    case 'broken':
      return {
        tone: 'error',
        label: `Audit chain broken at event ${chain.brokenAt ?? '?'}`,
        body: 'The stored rows no longer match the HMAC chain, so someone edited, deleted or reordered them without the server key. Treat this audit trail as unreliable until the sender investigates.',
      };
    case 'unverifiable':
      return {
        tone: 'warning',
        label: 'Audit chain cannot be checked',
        body: 'The events carry chain hashes, but this deployment has no SIGN_TOKEN_KEY to verify them. The events are still shown; their consistency cannot be confirmed here.',
      };
    case 'unchained':
      return {
        tone: 'warning',
        label: 'No audit chain for this document',
        body: 'It was recorded before chaining was added, or the server key was not configured when the events were written. The events are still shown, but their consistency cannot be checked. This is still not a qualified signature or a certificate.',
      };
  }
}

export function describeSignError(error: unknown): string {
  if (error instanceof SignApiError) {
    switch (error.code) {
      case 'sign_storage_unavailable':
        return 'Sign & route is not configured on this deployment yet. No document was uploaded.';
      case 'sign_daily_quota':
        return 'This browser has created its free documents for today. Try again after 00:00 UTC.';
      case 'link_expired':
        return 'This signing link has expired. Ask the sender for a new one.';
      case 'link_closed':
        return 'This signing request was voided or declined.';
      case 'not_ready':
        return 'Every signer must finish before the PDF can be sealed.';
      case 'document_changed':
        return 'The original PDF in storage no longer matches the hash recorded when it was sent. Sealing stopped; do not trust this copy until the sender investigates.';
      case 'sealed_mismatch':
        return 'This document already has a different sealed copy. A sealed file cannot be replaced.';
      case 'signature_too_large':
        return 'That signature image is too large. Draw a shorter signature.';
      case 'owner_required':
        return 'This browser no longer holds the workspace key. The dashboard cannot open documents created in another browser.';
      default:
        return error.message;
    }
  }
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Try again.';
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; owner?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.owner) headers['x-sign-owner'] = options.owner;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(path, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    credentials: 'same-origin',
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    let code = 'http_error';
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { code?: string; error?: string };
      if (payload.code) code = payload.code;
      if (payload.error) message = payload.error;
    } catch {
      // keep generic
    }
    throw new SignApiError(response.status, code, message);
  }
  return (await response.json()) as T;
}

async function binary(path: string, options: { owner?: string; signal?: AbortSignal } = {}): Promise<ArrayBuffer> {
  const response = await fetch(path, {
    headers: options.owner ? { 'x-sign-owner': options.owner } : {},
    credentials: 'same-origin',
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    let code = 'http_error';
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { code?: string; error?: string };
      if (payload.code) code = payload.code;
      if (payload.error) message = payload.error;
    } catch {
      // keep generic
    }
    throw new SignApiError(response.status, code, message);
  }
  return response.arrayBuffer();
}

export interface CreateSigner {
  name: string;
  email?: string;
}

export interface CreateField {
  signerIndex: number;
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CreateSignDocumentResult {
  id: string;
  title: string;
  expiresAt: number;
  retentionUntil: number;
  emailConfigured: boolean;
  signers: { id: string; name: string; email: string | null; link: string }[];
}

export async function createSignDocument(input: {
  file: File;
  title: string;
  ownerToken: string;
  pageCount: number;
  documentHash: string;
  signers: CreateSigner[];
  fields: CreateField[];
  expiresInDays?: number;
  signal?: AbortSignal;
}): Promise<CreateSignDocumentResult> {
  const form = new FormData();
  form.set('file', input.file);
  form.set('title', input.title);
  form.set('pageCount', String(input.pageCount));
  form.set('documentHash', input.documentHash);
  form.set('signers', JSON.stringify(input.signers));
  form.set('fields', JSON.stringify(input.fields));
  if (input.expiresInDays) form.set('expiresInDays', String(input.expiresInDays));
  const response = await fetch('/api/sign/documents', {
    method: 'POST',
    headers: { 'x-sign-owner': input.ownerToken },
    credentials: 'same-origin',
    body: form,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!response.ok) {
    let code = 'http_error';
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { code?: string; error?: string };
      if (payload.code) code = payload.code;
      if (payload.error) message = payload.error;
    } catch {
      // keep generic
    }
    throw new SignApiError(response.status, code, message);
  }
  return (await response.json()) as CreateSignDocumentResult;
}

export function listSignDocuments(ownerToken: string) {
  return request<{ documents: SignDocumentSummary[]; emailConfigured: boolean }>('/api/sign/documents', {
    owner: ownerToken,
  });
}

export function getSignDocument(id: string, ownerToken: string) {
  return request<SignDocumentDetail>(`/api/sign/documents/${id}`, { owner: ownerToken });
}

export function voidSignDocument(id: string, ownerToken: string, reason: string) {
  return request<{ ok: boolean; status: string }>(`/api/sign/documents/${id}/void`, {
    method: 'POST',
    owner: ownerToken,
    body: { reason },
  });
}

export function fetchOwnerPdf(id: string, ownerToken: string, signal?: AbortSignal) {
  return binary(`/api/sign/documents/${id}/original`, {
    owner: ownerToken,
    ...(signal ? { signal } : {}),
  });
}

/**
 * Fetches the original and checks it against the hash recorded when the
 * document was sent. Sealing must stop if storage no longer matches the audit
 * record; otherwise the audit page describes a document the sealed file does
 * not contain.
 */
export async function fetchVerifiedOriginal(
  id: string,
  ownerToken: string,
  expectedHash: string,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const bytes = await fetchOwnerPdf(id, ownerToken, signal);
  const actual = await sha256Hex(bytes);
  if (actual !== expectedHash) {
    throw new SignApiError(
      409,
      'document_changed',
      'The stored original no longer matches the hash recorded when it was sent. Sealing stopped.',
    );
  }
  return bytes;
}

export function fetchSealedPdf(id: string, ownerToken: string) {
  return binary(`/api/sign/documents/${id}/sealed`, { owner: ownerToken });
}

export function fetchSignatureBundle(id: string, ownerToken: string) {
  return request<SignatureBundle>(`/api/sign/documents/${id}/signatures`, { owner: ownerToken });
}

export async function uploadSealedPdf(
  id: string,
  ownerToken: string,
  bytes: Uint8Array,
  sealedHash: string,
): Promise<void> {
  const response = await fetch(`/api/sign/documents/${id}/sealed`, {
    method: 'PUT',
    headers: {
      'x-sign-owner': ownerToken,
      'x-sealed-hash': sealedHash,
      'content-type': 'application/pdf',
    },
    credentials: 'same-origin',
    body: bytes as BodyInit,
  });
  if (!response.ok) {
    let code = 'http_error';
    let message = `Upload failed (${response.status})`;
    try {
      const payload = (await response.json()) as { code?: string; error?: string };
      if (payload.code) code = payload.code;
      if (payload.error) message = payload.error;
    } catch {
      // keep generic
    }
    throw new SignApiError(response.status, code, message);
  }
}

export function getSignerSession(token: string, signal?: AbortSignal) {
  return request<SignerSession>(`/api/sign/session/${encodeURIComponent(token)}`, {
    ...(signal ? { signal } : {}),
  });
}

export function fetchSignerPdf(token: string, signal?: AbortSignal) {
  return binary(`/api/sign/session/${encodeURIComponent(token)}/document`, {
    ...(signal ? { signal } : {}),
  });
}

export function signAsSigner(token: string, signaturePng: string) {
  return request<{ ok: boolean; allSigned: boolean; status: string }>(
    `/api/sign/session/${encodeURIComponent(token)}/sign`,
    { method: 'POST', body: { signaturePng } },
  );
}

export function declineAsSigner(token: string, reason: string) {
  return request<{ ok: boolean; status: string }>(
    `/api/sign/session/${encodeURIComponent(token)}/decline`,
    { method: 'POST', body: { reason } },
  );
}

export function fetchSignerSealed(token: string) {
  return binary(`/api/sign/session/${encodeURIComponent(token)}/sealed`);
}
