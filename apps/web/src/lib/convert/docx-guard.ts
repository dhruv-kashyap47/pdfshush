/**
 * Word-to-PDF guardrails.
 *
 * Pure so the unit suite can prove the refusals without a DOM: a `.doc` is
 * refused by name, an encrypted OOXML container is recognised by its compound
 * file magic, and the caps match the copy on the page.
 */

import { MB } from '@pdfshush/pdf-core';

export const WORD_TO_PDF_LIMITS = {
  /** A .docx is a ZIP; 25 MB is already a very large Word document. */
  maxFileBytes: 25 * MB,
  /** Every page becomes a captured bitmap plus a PDF page. */
  maxPages: 200,
  /** 2x device pixels: crisp on a retina screen without quadrupling memory. */
  renderScale: 2,
  /** JPEG quality for the page captures. */
  jpegQuality: 0.92,
  /** CSS px are 1/96 inch; PDF points are 1/72 inch. */
  cssPxPerPt: 96 / 72,
} as const;

export interface FileProbe {
  name: string;
  size: number;
  /** The first bytes of the file, if the caller could read them. */
  magic?: Uint8Array;
}

export const DOCX_ACCEPT = '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** ZIP local-file magic: every healthy .docx begins with `PK`. */
export function isZipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/**
 * OLE/CFB magic. Legacy `.doc` files use it, and so do password-protected
 * `.docx` files (Agile Encryption wraps the ZIP in a compound container).
 */
export function isCompoundFileMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

/**
 * A user-facing refusal, or `undefined` when the file may proceed.
 *
 * The extension is checked first because the honest instruction ("Save as
 * .docx in Word first") is more useful than a parser error for a `.doc` or a
 * macro-enabled `.docm`.
 */
export function docxFileIssue(file: FileProbe): string | undefined {
  const name = file.name.toLowerCase();
  if (name.endsWith('.doc')) {
    return 'That is a legacy .doc file. Open it in Word and use Save as → .docx, then try again.';
  }
  if (name.endsWith('.docm')) {
    return 'Macro-enabled .docm files are not accepted. Open it in Word and save a plain .docx copy first.';
  }
  if (name.endsWith('.dotx') || name.endsWith('.dot')) {
    return 'That is a Word template, not a document. Open it in Word and save a .docx copy first.';
  }
  if (!name.endsWith('.docx')) {
    return 'Choose a Word .docx file. Other formats are not rendered by this tool.';
  }
  if (file.size <= 0) {
    return 'That file is empty. Choose a .docx that has content.';
  }
  if (file.size > WORD_TO_PDF_LIMITS.maxFileBytes) {
    return 'That .docx is over the 25 MB limit for this tool. Split it or remove embedded media, then try again.';
  }
  if (file.magic && isCompoundFileMagic(file.magic)) {
    return 'This document is password-protected (or is an old .doc renamed to .docx). Remove the password in Word and save a fresh .docx first.';
  }
  if (file.magic && file.magic.length > 0 && !isZipMagic(file.magic)) {
    return 'That file is not a valid .docx container. Re-save it from Word or Google Docs and try again.';
  }
  return undefined;
}

/** Converts a CSS pixel measurement to PDF points. */
export function cssPxToPt(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return 0;
  // Explicit 72/96 rather than dividing by the reciprocal: 96 / (96 / 72)
  // lands a hair under 72 in IEEE-754, which makes a "96 px = 72 pt" test lie.
  return (px * 72) / 96;
}

/** Page dimensions in points, clamped to something a PDF can represent. */
export function pageSizeFromCss(widthPx: number, heightPx: number): {
  widthPt: number;
  heightPt: number;
} {
  return {
    widthPt: Math.min(20_000, Math.max(1, Math.round(cssPxToPt(widthPx) * 100) / 100)),
    heightPt: Math.min(20_000, Math.max(1, Math.round(cssPxToPt(heightPx) * 100) / 100)),
  };
}

/** `report.docx` -> `report.pdf`, never `report.docx.pdf`. */
export function pdfNameFor(name: string): string {
  return `${name.replace(/\.docx$/i, '').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'document'}.pdf`;
}
