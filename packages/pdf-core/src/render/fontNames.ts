/**
 * Real font names, read from the PDF's own resource dictionaries.
 *
 * pdf.js deliberately reports only a generic family (`serif`, `sans-serif`) in
 * `getTextContent().styles`, so a consumer that trusts it cannot tell bold from
 * regular. The PostScript name is in the file, though, and it says exactly what
 * the face is: `TimesNewRomanPS-BoldMT`, `Arial-ItalicMT`, and so on.
 *
 * pdf.js names the faces `f1`, `f2`, ... in the order it first meets them in the
 * content stream. Producers write the resource dictionary in the same order, so
 * the n-th resource is `f<n>`. The mapping is positional on purpose: there is no
 * public pdf.js API that exposes the loaded font object in v6, and the failure
 * mode of a wrong guess is cosmetic (a run styled bold that should not be), not
 * lost text.
 *
 * This is a second parse of the document. Callers opt in only where styling is
 * exported; the editor and the plain-text path never pay for it.
 */

import { PDFDict, PDFDocument, PDFName, PDFRef } from '@cantoo/pdf-lib';

export interface PdfFontInfo {
  /** PostScript name with the subset prefix removed, e.g. `TimesNewRomanPS-BoldMT`. */
  baseFont: string;
  bold: boolean;
  italic: boolean;
}

const SUBSET_PREFIX = /^[A-Z]{6}\+/;
const BOLD_NAME = /bold|black|heavy|demi|semibold|extrabold|ultrabold/i;
const ITALIC_NAME = /italic|oblique|slanted/i;

/** Font descriptor flags, used when the name alone is not conclusive. */
const FLAG_ITALIC = 1 << 6;
const FLAG_FORCE_BOLD = 1 << 18;

function resolve(context: PDFDocument['context'], value: unknown): unknown {
  return value instanceof PDFRef ? context.lookup(value) : value;
}

function numberAt(
  context: PDFDocument['context'],
  dict: PDFDict | undefined,
  key: string,
): number | undefined {
  // Descriptor numbers are frequently indirect (`Flags 12 0 R`), so the value
  // has to be resolved through the document before it can be read.
  const value = resolve(context, dict?.get(PDFName.of(key)));
  const numeric = (value as { asNumber?: () => number } | undefined)?.asNumber?.();
  return typeof numeric === 'number' && Number.isFinite(numeric) ? numeric : undefined;
}

function descriptorFor(context: PDFDocument['context'], font: PDFDict): PDFDict | undefined {
  const direct = resolve(context, font.get(PDFName.of('FontDescriptor')));
  if (direct instanceof PDFDict) return direct;

  // Type0 fonts keep the descriptor on the descendant CIDFont. `DescendantFonts`
  // is a PDFArray, not a JavaScript array, so `Array.isArray` alone misses it.
  const descendants = resolve(context, font.get(PDFName.of('DescendantFonts')));
  const list = Array.isArray(descendants)
    ? descendants
    : (descendants as { asArray?: () => unknown[] } | undefined)?.asArray?.();
  const first = list?.[0];
  const descendant = resolve(context, first);
  if (descendant instanceof PDFDict) {
    const nested = resolve(context, descendant.get(PDFName.of('FontDescriptor')));
    if (nested instanceof PDFDict) return nested;
  }
  return undefined;
}

function infoFromFont(context: PDFDocument['context'], font: PDFDict): PdfFontInfo {
  const raw = font.get(PDFName.of('BaseFont'));
  const baseFont = (raw?.toString() ?? '').replace(/^\//, '').replace(SUBSET_PREFIX, '');

  const descriptor = descriptorFor(context, font);
  const flags = numberAt(context, descriptor, 'Flags') ?? 0;
  const weight = numberAt(context, descriptor, 'FontWeight');
  const stemV = numberAt(context, descriptor, 'StemV');
  const italicAngle = numberAt(context, descriptor, 'ItalicAngle') ?? 0;

  const bold =
    BOLD_NAME.test(baseFont) ||
    (flags & FLAG_FORCE_BOLD) !== 0 ||
    (weight !== undefined && weight >= 600) ||
    (stemV !== undefined && stemV >= 120);
  const italic = ITALIC_NAME.test(baseFont) || (flags & FLAG_ITALIC) !== 0 || Math.abs(italicAngle) > 4;

  return { baseFont, bold, italic };
}

/**
 * Font info per page, in resource-key order. Page indexes match the document;
 * a page with no font resources yields an empty array.
 */
export async function readFontInfoByPage(data: Uint8Array): Promise<PdfFontInfo[][]> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(data, { updateMetadata: false, ignoreEncryption: true });
  } catch {
    // A damaged or encrypted file still converts; it just loses style detail.
    return [];
  }

  return doc.getPages().map((page) => {
    const resources = page.node.Resources();
    const entry = resolve(doc.context, resources?.get(PDFName.of('Font')));
    if (!(entry instanceof PDFDict)) return [];
    const infos: PdfFontInfo[] = [];
    for (const key of entry.keys()) {
      const font = resolve(doc.context, entry.get(key));
      if (!(font instanceof PDFDict)) {
        infos.push({ baseFont: '', bold: false, italic: false });
        continue;
      }
      infos.push(infoFromFont(doc.context, font));
    }
    return infos;
  });
}

/**
 * Maps pdf.js font ids (`g_d0_f3`) to the resource at the same position. The
 * document id in the middle is not a page number, so only the trailing `f<n>`
 * is used.
 */
export function fontInfoByLoadedName(
  infos: readonly PdfFontInfo[],
  loadedNames: Iterable<string>,
): Map<string, PdfFontInfo> {
  const map = new Map<string, PdfFontInfo>();
  for (const name of loadedNames) {
    const match = /_f(\d+)$/.exec(name);
    if (!match) continue;
    const info = infos[Number(match[1]) - 1];
    if (info && info.baseFont.length > 0) map.set(name, info);
  }
  return map;
}
