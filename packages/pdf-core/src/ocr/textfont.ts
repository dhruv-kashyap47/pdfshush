/**
 * Font selection for the invisible text layer.
 *
 * A PDF text layer is only as searchable as the font behind it. The standard 14
 * fonts speak WinAnsi, which stops at Latin-1: a perfectly recognized Polish
 * `zażółć` cannot be written with Helvetica at all, and the old code silently
 * dropped every character it could not encode. That is a worse failure than a
 * misread, because the text looks present and is simply wrong.
 *
 * So there are two paths:
 *
 * - **WinAnsi** (standard font, no download) for Latin-1 languages. English
 *   documents take this path and pay nothing.
 * - **Embedded Unicode** for anything else. A subsetted DejaVu Sans covers
 *   Latin Extended-A, Greek and Cyrillic; subsetting means the output grows by
 *   a few kilobytes rather than three quarters of a megabyte.
 *
 * The font bytes are supplied by the host through the runtime, exactly like the
 * recognizer, because pdf-core must not know how assets are fetched. Coverage
 * is read from the actual font file, so the character filter and the embedded
 * glyphs can never disagree.
 */

import { StandardFonts, type PDFDocument, type PDFFont } from '@cantoo/pdf-lib';
import { loadUnicodeOcrFont } from './runtime.js';

export interface OcrTextFont {
  font: PDFFont;
  /** True when an embedded Unicode face is in use, not a standard font. */
  unicode: boolean;
  /** Whether the face has a glyph for this character. */
  covers: (char: string) => boolean;
}

/** Cached across pages: the same font is inspected once per worker. */
let coverageSet: Set<number> | null = null;
let fontkitInstance: FontkitLike | null = null;

interface FontkitLike {
  create(bytes: Uint8Array): { characterSet: number[] };
}

/**
 * fontkit is loaded lazily and only when a document actually needs the Unicode
 * face: it parses TrueType tables and is the single largest thing in this code
 * path, so an English scan should never download it.
 */
async function loadFontkit(): Promise<FontkitLike> {
  if (fontkitInstance) return fontkitInstance;
  const module = (await import('@cantoo/fontkit')) as unknown as
    | FontkitLike
    | { default: FontkitLike };
  const resolved = 'create' in module ? module : module.default;
  fontkitInstance = resolved;
  return resolved;
}

/**
 * Returns a font that can draw every character the caller is about to place.
 *
 * `needUnicode` is the caller's verdict from scanning the recognized words. If
 * the host has no Unicode font configured, this falls back to Helvetica rather
 * than failing the run: losing diacritics is bad, but refusing to produce a
 * searchable page at all is worse.
 */
export async function ensureOcrTextFont(
  doc: PDFDocument,
  needUnicode: boolean,
): Promise<OcrTextFont> {
  if (!needUnicode) {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    return { font, unicode: false, covers: () => true };
  }

  const bytes = await loadUnicodeOcrFont().catch(() => null);
  if (!bytes || bytes.byteLength === 0) {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    return { font, unicode: false, covers: () => true };
  }

  const fontkit = await loadFontkit();
  if (!coverageSet) {
    coverageSet = new Set(fontkit.create(bytes).characterSet);
  }
  const coverage = coverageSet;

  // `subset` keeps only the glyphs actually drawn, which is what makes a
  // 757 KB source face a few-kilobyte addition to the output document.
  doc.registerFontkit(fontkit as never);
  const font = await doc.embedFont(bytes, { subset: true });

  return {
    font,
    unicode: true,
    covers: (char: string) => {
      const code = char.codePointAt(0);
      return code !== undefined && coverage.has(code);
    },
  };
}

/** Test seam: forget the cached font inspection. */
export function resetOcrTextFontCache(): void {
  coverageSet = null;
  fontkitInstance = null;
}
