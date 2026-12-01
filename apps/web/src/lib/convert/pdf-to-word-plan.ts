/**
 * PDF -> Word plan (pure).
 *
 * The reading-order engine already produces paragraphs, headings, list info,
 * columns and image boxes. This module turns that model into a small,
 * serializable plan the lazy `docx` writer can render. Keeping the decisions
 * here means the unit suite can prove headings, lists and the scanned warning
 * without a DOM or the `docx` package.
 */

import type { PageLayout, ParagraphRole, TextAlignment } from '@pdfshush/pdf-core';
import { tableFromModel } from './pdf-to-excel-plan';

export const PDF_TO_WORD_LIMITS = {
  maxPages: 200,
  /** Images cost one page render each; beyond this the text still exports. */
  maxImages: 30,
  /** A page with more tables than this keeps the first ones and warns. */
  maxTables: 40,
  /** Below this many non-whitespace characters a page is treated as a scan. */
  scannedCharsPerPage: 24,
} as const;

export interface WordRunStyle {
  bold: boolean;
  italic: boolean;
  fontFamily: string;
  fontSizePt: number;
  color?: string;
}

export interface WordRun {
  text: string;
  bold: boolean;
  italic: boolean;
}

export interface WordParagraph {
  kind: 'paragraph';
  text: string;
  role: ParagraphRole;
  headingLevel?: number;
  style: WordRunStyle;
  alignment: TextAlignment;
  /** Inline spans, when the words under the paragraph carry distinct styles. */
  runs?: WordRun[];
  list?: { ordered: boolean; level: number };
}

export interface WordImage {
  kind: 'image';
  pageIndex: number;
  /** Display-space box in PDF points. */
  box: { x: number; y: number; width: number; height: number };
}

export interface WordTableCell {
  text: string;
  rowSpan: number;
  colSpan: number;
}

/** A real Word table, rebuilt from the same grid the Excel export uses. */
export interface WordTable {
  kind: 'table';
  pageIndex: number;
  rows: WordTableCell[][];
  columnCount: number;
  headerRows: number;
  confidence: number;
}

export type WordItem = WordParagraph | WordImage | WordTable;

export interface WordPagePlan {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  items: WordItem[];
}

export interface WordPlan {
  pages: WordPagePlan[];
  warnings: string[];
  /** 1-based pages that look like scans. */
  scannedPages: number[];
  imageCount: number;
  tableCount: number;
  characterCount: number;
}

/** Word's standard faces, chosen from the PDF's family label. */
export function wordFontFor(label: string | undefined): string {
  const value = (label ?? '').toLowerCase();
  if (/courier|mono|consolas/.test(value)) return 'Courier New';
  if (/times|serif|georgia|garamond|book/.test(value)) return 'Times New Roman';
  if (/calibri|carlito/.test(value)) return 'Calibri';
  if (/cambria|caladea/.test(value)) return 'Cambria';
  return 'Calibri';
}

export function cmToPtTwips(points: number): number {
  if (!Number.isFinite(points) || points <= 0) return 1;
  return Math.max(1, Math.round(points * 20));
}

function clampHeading(level: number | undefined): number | undefined {
  if (level === undefined || !Number.isFinite(level)) return undefined;
  return Math.min(6, Math.max(1, Math.round(level)));
}

function paragraphText(text: string): string {
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** True when two horizontal bands intersect at all. */
function overlapsX(a: { x: number; width: number }, b: { x: number; width: number }): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width;
}

/**
 * Index of the first paragraph that sits at or below `item` and shares its
 * horizontal band: where the item belongs in reading order. Returning the end
 * of the page for a figure with no text below it is deliberate.
 */
function insertionIndex(
  paragraphs: readonly { x: number; y: number; width: number }[],
  item: { x: number; y: number; width: number },
): number {
  for (let index = 0; index < paragraphs.length; index += 1) {
    const paragraph = paragraphs[index]!;
    if (paragraph.y >= item.y - 1 && overlapsX(paragraph, item)) return index;
  }
  return paragraphs.length;
}

/**
 * Inline spans from the words under a paragraph. Returns undefined when the
 * words do not reconstruct the paragraph exactly, so a paragraph is never
 * rewritten from a partial word list.
 */
function runsForParagraph(
  paragraph: { lineIds: readonly string[]; text: string },
  linesById: ReadonlyMap<string, { wordIds: readonly string[] }>,
  wordsById: ReadonlyMap<string, { text: string; typography: { bold: boolean; italic: boolean } }>,
): WordRun[] | undefined {
  const words: { text: string; typography: { bold: boolean; italic: boolean } }[] = [];
  for (const lineId of paragraph.lineIds) {
    const line = linesById.get(lineId);
    if (!line) continue;
    for (const wordId of line.wordIds) {
      const word = wordsById.get(wordId);
      if (word) words.push(word);
    }
  }
  if (words.length === 0) return undefined;

  const runs: WordRun[] = [];
  for (const word of words) {
    const last = runs[runs.length - 1];
    if (last && last.bold === word.typography.bold && last.italic === word.typography.italic) {
      last.text = `${last.text} ${word.text}`;
    } else {
      // Word concatenates runs literally, so the separating space has to live
      // inside the run or "reporting" and "was" become "reportingwas".
      runs.push({
        text: runs.length === 0 ? word.text : ` ${word.text}`,
        bold: word.typography.bold,
        italic: word.typography.italic,
      });
    }
  }

  const rebuilt = runs.map((run) => run.text).join('').replace(/\s+/g, ' ').trim();
  const expected = paragraph.text.replace(/\s+/g, ' ').trim();
  return rebuilt === expected ? runs : undefined;
}

/**
 * Builds the Word plan. Paragraphs follow `readingOrder`; images are inserted
 * before the first paragraph whose top edge is below them, which keeps a figure
 * next to the text that follows it without pretending to reproduce floats.
 */
export function buildWordPlan(layouts: PageLayout[]): WordPlan {
  const pages: WordPagePlan[] = [];
  const warnings: string[] = [];
  const scannedPages: number[] = [];
  let imageCount = 0;
  let tableCount = 0;
  let characterCount = 0;
  let skippedImages = 0;

  for (const layout of layouts) {
    const pageIndex = layout.index;
    const byId = new Map(layout.paragraphs.map((paragraph) => [paragraph.id, paragraph]));
    const linesById = new Map(layout.lines.map((line) => [line.id, line]));
    const wordsById = new Map(layout.words.map((word) => [word.id, word]));

    const tables = layout.tables
      .slice()
      .sort((a, b) => a.bbox.y - b.bbox.y)
      .slice(0, PDF_TO_WORD_LIMITS.maxTables)
      .map((model) => ({ model, table: tableFromModel(layout, model, 0) }))
      .filter(({ table }) => table.rows.some((row) => row.some((cell) => cell.text.length > 0)));

    // A rescued header was a paragraph above the grid; it is now the table's
    // first row, so the paragraph must not also be emitted as body text.
    const consumed = new Set<string>();
    for (const { model, table } of tables) {
      const headerText = table.rows[0]
        ?.map((cell) => cell.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!headerText) continue;
      for (const paragraph of layout.paragraphs) {
        if (paragraph.tableId) continue;
        if (paragraph.text.replace(/\s+/g, ' ').trim() !== headerText) continue;
        const gap = model.bbox.y - (paragraph.bbox.y + paragraph.bbox.height);
        if (gap >= -2 && gap <= 34) consumed.add(paragraph.id);
      }
    }

    const ordered = layout.readingOrder
      .map((id) => byId.get(id))
      .filter((paragraph): paragraph is NonNullable<typeof paragraph> => Boolean(paragraph))
      .filter((paragraph) => !paragraph.tableId && !consumed.has(paragraph.id));

    const paragraphEntries: { x: number; y: number; width: number; item: WordItem }[] = [];
    const floating: { x: number; y: number; width: number; item: WordItem }[] = [];
    let pageChars = 0;

    for (const paragraph of ordered) {
      const text = paragraphText(paragraph.text);
      if (text.length === 0) continue;
      pageChars += text.replace(/\s/g, '').length;
      const heading = clampHeading(
        paragraph.headingLevel ?? (paragraph.role === 'heading' ? 2 : undefined),
      );
      const style: WordRunStyle = {
        bold: paragraph.typography.bold,
        italic: paragraph.typography.italic,
        fontFamily: wordFontFor(paragraph.typography.fontFamilyLabel),
        fontSizePt: Math.max(4, Math.min(96, paragraph.typography.fontSize || 11)),
        ...(paragraph.typography.color ? { color: paragraph.typography.color.replace('#', '') } : {}),
      };
      const runs = runsForParagraph(paragraph, linesById, wordsById);
      paragraphEntries.push({
        x: paragraph.bbox.x,
        y: paragraph.bbox.y,
        width: paragraph.bbox.width,
        item: {
          kind: 'paragraph',
          text,
          role: paragraph.role,
          ...(heading !== undefined ? { headingLevel: heading } : {}),
          style,
          alignment: paragraph.alignment,
          ...(runs ? { runs } : {}),
          ...(paragraph.list
            ? { list: { ordered: paragraph.list.ordered, level: paragraph.list.level } }
            : {}),
        },
      });
    }

    for (const { model, table } of tables) {
      const rows: WordTableCell[][] = table.rows.map((row) =>
        row.map((cell) => ({ text: cell.text, rowSpan: cell.rowSpan, colSpan: cell.colSpan })),
      );
      for (const row of rows) {
        for (const cell of row) pageChars += cell.text.replace(/\s/g, '').length;
      }
      tableCount += 1;
      floating.push({
        x: model.bbox.x,
        y: model.bbox.y,
        width: model.bbox.width,
        item: {
          kind: 'table',
          pageIndex,
          rows,
          columnCount: table.columnCount,
          headerRows: rows.length > 0 ? 1 : 0,
          confidence: table.confidence,
        },
      });
    }

    for (const image of layout.images ?? []) {
      // A scanned page arrives as one page-sized bitmap once OCR has run. It is
      // the page, not a figure on it, and embedding it again would double the
      // document. The threshold is deliberately near a full page: a real
      // full-bleed figure is still worth keeping.
      const pageArea = Math.max(1, layout.widthPt * layout.heightPt);
      if ((image.bbox.width * image.bbox.height) / pageArea >= 0.9) continue;
      if (imageCount >= PDF_TO_WORD_LIMITS.maxImages) {
        skippedImages += 1;
        continue;
      }
      imageCount += 1;
      floating.push({
        x: image.bbox.x,
        y: image.bbox.y,
        width: image.bbox.width,
        item: {
          kind: 'image',
          pageIndex,
          box: {
            x: image.bbox.x,
            y: image.bbox.y,
            width: image.bbox.width,
            height: image.bbox.height,
          },
        },
      });
    }

    // Paragraphs keep the reading order the layout engine chose. A table or an
    // image is placed before the first paragraph below it that shares its
    // horizontal band; sorting the whole page by y would re-interleave columns.
    const items: WordItem[] = paragraphEntries.map((entry) => entry.item);
    const placements = floating
      .map((entry) => ({ entry, index: insertionIndex(paragraphEntries, entry) }))
      .sort((a, b) => b.index - a.index || b.entry.y - a.entry.y);
    for (const { entry, index } of placements) items.splice(index, 0, entry.item);

    characterCount += pageChars;
    if (pageChars < PDF_TO_WORD_LIMITS.scannedCharsPerPage) scannedPages.push(pageIndex + 1);

    if (items.length === 0) {
      items.push({
        kind: 'paragraph',
        text: '',
        role: 'body',
        style: { bold: false, italic: false, fontFamily: 'Calibri', fontSizePt: 11 },
        alignment: 'left',
      });
    }

    if (layout.confidence < 0.65) {
      warnings.push(
        `Page ${pageIndex + 1} had an ambiguous layout; its reading order is a best effort.`,
      );
    }

    pages.push({
      pageIndex,
      widthPt: layout.widthPt,
      heightPt: layout.heightPt,
      items,
    });
  }

  if (skippedImages > 0) {
    warnings.push(
      `${skippedImages} image${skippedImages === 1 ? ' was' : 's were'} not included because the tool caps embedded images at ${PDF_TO_WORD_LIMITS.maxImages}.`,
    );
  }
  if (pages.length > 0 && scannedPages.length === pages.length) {
    warnings.unshift(
      'This PDF has no real text layer on any page. Word will contain empty paragraphs; run OCR first to make the words editable.',
    );
  } else if (scannedPages.length > 0) {
    warnings.push(
      `Page${scannedPages.length === 1 ? '' : 's'} ${scannedPages.join(', ')} look scanned, so those pages may be empty or sparse. OCR adds a text layer before conversion.`,
    );
  }
  if (characterCount === 0) {
    warnings.push('No embedded text was found. The .docx will be mostly empty without OCR.');
  }

  return { pages, warnings, scannedPages, imageCount, tableCount, characterCount };
}

export function docxFileNameFor(name: string): string {
  return `${name.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'document'}.docx`;
}

/** The image box, scaled into a rendered page bitmap. */
export function cropRectForImage(
  box: { x: number; y: number; width: number; height: number },
  page: { widthPt: number; heightPt: number },
  bitmap: { width: number; height: number },
): { sx: number; sy: number; sw: number; sh: number } {
  const width = Math.max(1, bitmap.width);
  const height = Math.max(1, bitmap.height);
  const sx = Math.max(0, Math.min(width - 1, Math.floor((box.x / Math.max(1, page.widthPt)) * width)));
  const sy = Math.max(0, Math.min(height - 1, Math.floor((box.y / Math.max(1, page.heightPt)) * height)));
  const sw = Math.max(1, Math.min(width - sx, Math.round((box.width / Math.max(1, page.widthPt)) * width)));
  const sh = Math.max(1, Math.min(height - sy, Math.round((box.height / Math.max(1, page.heightPt)) * height)));
  return { sx, sy, sw, sh };
}
