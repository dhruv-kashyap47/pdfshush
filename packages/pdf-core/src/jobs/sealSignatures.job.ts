/**
 * Seal signatures and append an audit page.
 *
 * Runs in the PDF worker, never on the page and never in the edge Worker: the
 * signature images and the audit page are embedded with pdf-lib. The caller
 * hashes the returned bytes and records that hash in D1, so the sealed file and
 * its audit row can be checked against each other later.
 */

import { PDFDocument, StandardFonts, rgb } from '@cantoo/pdf-lib';
import type { JobContext, JobDefinition } from '../job.js';
import { createProgressReporter } from '../job.js';
import { applyDocumentDates } from '../ops/dates.js';

export interface SealSignaturePlacement {
  /** Index in `input.files`; 0 is the PDF, signatures start at 1. */
  fileIndex: number;
  pageIndex: number;
  /** Fractions of the page, top-left origin. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SealAuditSigner {
  name: string;
  email?: string;
  signedAt?: number;
  declinedAt?: number;
  ipHash?: string;
}

export interface SealAuditEvent {
  kind: string;
  at: number;
  ipHash?: string;
  detail?: string;
}

export interface SealAudit {
  title: string;
  documentId: string;
  originalHash: string;
  sealedAt: number;
  expiresAt?: number;
  signers: SealAuditSigner[];
  events: SealAuditEvent[];
}

/** Type alias so the options keep an implicit index signature. */
export type SealSignaturesOptions = {
  signatures: SealSignaturePlacement[];
  audit?: SealAudit;
  /** Default true. */
  auditPage?: boolean;
};

export interface SealSignaturesInput {
  files: { name: string; type?: string; data: Uint8Array; password?: string }[];
  options?: SealSignaturesOptions;
}

export interface SealSignaturesOutput {
  data: ArrayBuffer;
  pageCount: number;
  signatureCount: number;
  auditPageAdded: boolean;
}

const MAX_SIGNATURES = 40;

function validPlacement(value: SealSignaturePlacement): boolean {
  return (
    Number.isInteger(value.fileIndex) &&
    value.fileIndex >= 1 &&
    Number.isInteger(value.pageIndex) &&
    value.pageIndex >= 0 &&
    [value.x, value.y, value.width, value.height].every(Number.isFinite) &&
    value.x >= 0 &&
    value.y >= 0 &&
    value.width > 0 &&
    value.height > 0 &&
    value.x + value.width <= 1.001 &&
    value.y + value.height <= 1.001
  );
}

function wrap(
  text: string,
  font: { widthOfTextAtSize(text: string, size: number): number },
  size: number,
  maxWidth: number,
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function iso(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function shortHash(value: string | undefined): string {
  if (!value) return '—';
  return value.length > 16 ? `${value.slice(0, 16)}…` : value;
}

async function drawAuditPage(doc: PDFDocument, audit: SealAudit): Promise<void> {
  const page = doc.addPage([595.28, 841.89]);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const margin = 48;
  const width = 595.28 - margin * 2;
  let y = 841.89 - margin;

  const write = (text: string, font: typeof body, size: number, options: { gap?: number } = {}) => {
    for (const line of wrap(text, font, size, width)) {
      if (y < margin) return;
      page.drawText(line, { x: margin, y, size, font, color: rgb(0.08, 0.09, 0.11) });
      y -= size + 4;
    }
    y -= options.gap ?? 4;
  };

  page.drawRectangle({ x: 0, y: 841.89 - 10, width: 595.28, height: 10, color: rgb(0.1, 0.35, 0.3) });
  write('Signature audit record', bold, 20, { gap: 8 });
  write(audit.title || 'Signed document', body, 12, { gap: 10 });

  write(`Document ID: ${audit.documentId}`, mono, 8);
  write(`Original SHA-256: ${audit.originalHash}`, mono, 7.5);
  write(`Sealed at: ${iso(audit.sealedAt)}`, body, 9);
  if (audit.expiresAt) write(`Signing links expired: ${iso(audit.expiresAt)}`, body, 9);
  write(
    'The SHA-256 of this sealed file is recorded in the sender workspace and can be compared with the bytes you downloaded. IP addresses are stored only as salted hashes.',
    body,
    8,
    { gap: 10 },
  );
  write(
    'The stored event rows are chained with HMAC-SHA256 under a key held by the sender’s server. This detects edits to the database by anyone without that key. It is still not a qualified electronic signature and not a certificate.',
    body,
    8,
    { gap: 10 },
  );

  write('Signers', bold, 12, { gap: 4 });
  for (const signer of audit.signers) {
    const state = signer.signedAt
      ? `signed ${iso(signer.signedAt)}`
      : signer.declinedAt
        ? `declined ${iso(signer.declinedAt)}`
        : 'pending';
    write(
      `${signer.name}${signer.email ? ` <${signer.email}>` : ''} — ${state} — IP hash ${shortHash(signer.ipHash)}`,
      body,
      8.5,
    );
  }

  y -= 4;
  write('Audit trail', bold, 12, { gap: 4 });
  for (const event of audit.events) {
    write(
      `${iso(event.at)}  ${event.kind}${event.detail ? `  ${event.detail}` : ''}${
        event.ipHash ? `  ip ${shortHash(event.ipHash)}` : ''
      }`,
      mono,
      7.5,
    );
  }

  y -= 8;
  write(
    'This page is part of the sealed PDF. It records actions reported by the signing flow and the chained audit rows; it is not a cryptographic signature, a qualified electronic signature or a certificate-authority timestamp.',
    body,
    7.5,
  );
}

export const sealSignaturesJob: JobDefinition<SealSignaturesInput, SealSignaturesOutput> = {
  slug: 'seal-signatures',
  label: 'Seal signatures',

  validate(input) {
    if (input.files.length < 2) {
      return { ok: false, issues: [{ message: 'Choose one PDF and at least one signature image' }] };
    }
    const signatures = input.options?.signatures ?? [];
    if (signatures.length === 0 || signatures.length > MAX_SIGNATURES) {
      return {
        ok: false,
        issues: [{ message: `Provide between 1 and ${MAX_SIGNATURES} signatures` }],
      };
    }
    for (const signature of signatures) {
      if (!validPlacement(signature) || signature.fileIndex >= input.files.length) {
        return { ok: false, issues: [{ message: 'A signature placement is outside its page' }] };
      }
    }
    return { ok: true };
  },

  estimate(input) {
    const bytes = input.files.reduce((sum, file) => sum + file.data.byteLength, 0);
    return { memoryBytes: bytes * 2 };
  },

  async run(input, ctx: JobContext) {
    const pdfFile = input.files[0]!;
    const signatures = input.options?.signatures ?? [];
    const doc = await PDFDocument.load(pdfFile.data, {
      ...(pdfFile.password ? { password: pdfFile.password } : {}),
      updateMetadata: false,
    });
    applyDocumentDates(doc, {});
    const progress = createProgressReporter(ctx);
    const pages = doc.getPages();

    for (let index = 0; index < signatures.length; index += 1) {
      ctx.throwIfAborted();
      const placement = signatures[index]!;
      const page = pages[placement.pageIndex];
      const file = input.files[placement.fileIndex];
      if (!page || !file) throw new Error(`Signature ${index + 1} points at a missing page or image`);
      const image = await doc.embedPng(file.data);
      const { width, height } = page.getSize();
      const drawWidth = placement.width * width;
      const drawHeight = placement.height * height;
      page.drawImage(image, {
        x: placement.x * width,
        y: height - (placement.y + placement.height) * height,
        width: drawWidth,
        height: drawHeight,
      });
      progress.step(index, signatures.length, `Placing signature ${index + 1} of ${signatures.length}`);
    }

    const auditPageAdded = input.options?.audit !== undefined && input.options.auditPage !== false;
    if (auditPageAdded) {
      progress.report('Writing the audit page', 0.9);
      await drawAuditPage(doc, input.options!.audit!);
    }

    const bytes = await doc.save({ useObjectStreams: false });
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return {
      data: copy.buffer,
      pageCount: doc.getPageCount(),
      signatureCount: signatures.length,
      auditPageAdded,
    };
  },
};
