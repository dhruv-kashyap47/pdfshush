/**
 * PDF to Text job.
 *
 * The page's own reading order decides the output, not the order pdf.js happens
 * to emit text items in. Paragraphs come from the layout model the editor and
 * the Word converter already use, so a two-column page reads left column then
 * right column, and a wrapped paragraph is one paragraph rather than one line
 * per visual row.
 *
 * Running heads, footers and page numbers are removed when they repeat at the
 * page edges. Everything else is kept, including table cell text.
 */

import type { JobDefinition } from '../job.js';
import { probePageCount } from '../ops/pages.js';
import { extractPageLayouts } from '../render/textLayout.js';
import type { PageLayout } from '../document/types.js';
import { OCR_LIMITS } from '../limits.js';
import { addOcrTextLayer } from '../ocr/textLayer.js';
import { stripExtension } from '../ops/zip.js';
import { toArrayBuffer, totalInputBytes } from './helpers.js';

/** Converters OCR a scan automatically; past this many pages they ask instead. */
const AUTO_OCR_MAX_PAGES = 25;

export type TextJobOptions = {
  /** Zero-based page indexes; missing means every page. */
  pageIndexes?: number[];
  /** Add a text layer to scanned pages before extracting. Default on. */
  autoOcr?: boolean;
};

export interface TextJobInput {
  files: { name: string; type?: string; data: Uint8Array; password?: string }[];
  options?: TextJobOptions;
}

export interface TextJobOutput {
  /** UTF-8 encoded .txt bytes. */
  data: ArrayBuffer;
  fileName: string;
  pageCount: number;
  charCount: number;
  /** The text itself for the result preview (kept under a sane size). */
  text: string;
  /** Present when scanned pages were recognised (or refused). */
  ocr?: { pages: number[]; averageConfidence: number; capped?: boolean };
}

/** Characters of text echoed back to the result panel (the download has it all). */
const PREVIEW_CHARS = 4096;

/** How far into the top or bottom margin a line can sit and still be furniture. */
const EDGE_RATIO = 0.09;

interface PageParagraph {
  key: string;
  text: string;
  edge: boolean;
}

function normalizeKey(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function isPageNumber(text: string): boolean {
  return /^(?:page\s*)?\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$/i.test(text.trim());
}

/** Paragraphs in the page's reading order, with margin furniture flagged. */
function paragraphsInOrder(layout: PageLayout): PageParagraph[] {
  const byId = new Map(layout.paragraphs.map((paragraph) => [paragraph.id, paragraph]));
  const paragraphs: PageParagraph[] = [];
  for (const id of layout.readingOrder) {
    const paragraph = byId.get(id);
    if (!paragraph) continue;
    const text = paragraph.text
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (text.length === 0) continue;
    const top = paragraph.bbox.y;
    const bottom = paragraph.bbox.y + paragraph.bbox.height;
    paragraphs.push({
      key: normalizeKey(text),
      text,
      edge:
        top < layout.heightPt * EDGE_RATIO ||
        bottom > layout.heightPt * (1 - EDGE_RATIO),
    });
  }
  return paragraphs;
}

/**
 * Text that repeats at the edge of most pages is a running head or footer, not
 * content. A page number is furniture even when the document has one page.
 */
function furnitureKeys(pages: readonly PageParagraph[][]): Set<string> {
  const counts = new Map<string, number>();
  for (const page of pages) {
    for (const paragraph of page) {
      if (!paragraph.edge) continue;
      counts.set(paragraph.key, (counts.get(paragraph.key) ?? 0) + 1);
    }
  }

  const furniture = new Set<string>();
  const threshold = Math.max(2, Math.ceil(pages.length * 0.4));
  if (pages.length >= 2) {
    for (const [key, count] of counts) {
      if (count >= threshold) furniture.add(key);
    }
  }
  for (const page of pages) {
    for (const paragraph of page) {
      if (paragraph.edge && isPageNumber(paragraph.text)) furniture.add(paragraph.key);
    }
  }
  return furniture;
}

export const textJob: JobDefinition<TextJobInput, TextJobOutput> = {
  slug: 'pdf-to-text',
  label: 'Extract text',

  validate(input) {
    const issues = [];
    if (input.files.length !== 1) issues.push({ message: 'Choose exactly one PDF' });
    const indexes = input.options?.pageIndexes ?? undefined;
    if (
      indexes && Array.isArray(indexes) &&
      indexes.some((entry) => !Number.isInteger(entry) || entry < 0)
    ) {
      issues.push({ message: 'Page indexes must be non-negative whole numbers' });
    }
    return issues.length > 0 ? { ok: false, issues } : { ok: true };
  },

  estimate(input) {
    return { memoryBytes: totalInputBytes(input) };
  },

  async run(input, ctx) {
    const file = input.files[0]!;
    const pageCount = await probePageCount(file.data, {
      ...(file.password ? { password: file.password } : {}),
    });

    const targets =
      input.options?.pageIndexes && input.options.pageIndexes.length > 0
        ? input.options.pageIndexes.filter((entry) => entry < pageCount)
        : Array.from({ length: pageCount }, (_, index) => index);

    let source = file.data;
    let layouts = await extractPageLayouts(source, {
      pageIndexes: targets,
      ...(file.password ? { password: file.password } : {}),
      ...(ctx ? { ctx } : {}),
    });
    ctx?.throwIfAborted();

    let ocr: TextJobOutput['ocr'];
    if (input.options?.autoOcr !== false && ctx) {
      const scanned = layouts
        .filter(
          (layout) =>
            layout.paragraphs.reduce(
              (count, paragraph) => count + paragraph.text.replace(/\s/g, '').length,
              0,
            ) < OCR_LIMITS.minTextLayerChars,
        )
        .map((layout) => layout.index);

      if (scanned.length > 0) {
        if (scanned.length <= AUTO_OCR_MAX_PAGES) {
          try {
            const layer = await addOcrTextLayer(
              source,
              { pageIndexes: scanned },
              ctx,
              file.password,
            );
            source = layer.data;
            layouts = await extractPageLayouts(source, {
              pageIndexes: targets,
              ...(file.password ? { password: file.password } : {}),
              ctx,
            });
            ctx.throwIfAborted();
            ocr = { pages: layer.ocrPages, averageConfidence: layer.averageConfidence };
          } catch (error) {
            // OCR is an enhancement. A host without the engine (or a page it
            // cannot read) must still return whatever text the file has — but a
            // cancelled job must stay cancelled.
            if (ctx.signal.aborted) throw error;
          }
        } else {
          ocr = { pages: [], averageConfidence: 0, capped: true };
        }
      }
    }

    const pages = layouts.map((layout) => paragraphsInOrder(layout));
    const furniture = furnitureKeys(pages);

    // One entry per requested page; an empty page yields an empty string and
    // remains a blank line so page boundaries stay visible.
    const texts = pages.map((page) =>
      page
        .filter((paragraph) => !furniture.has(paragraph.key))
        .map((paragraph) => paragraph.text)
        .join('\n\n'),
    );

    const body = texts.join('\n\n');
    const charCount = body.length;
    const bytes = new TextEncoder().encode(body);
    const stem = stripExtension(file.name.split(/[\\/]/).pop() ?? '');

    return {
      data: toArrayBuffer(bytes),
      fileName: `${stem || 'document'}.txt`,
      pageCount: texts.length,
      charCount,
      text: body.length > PREVIEW_CHARS ? `${body.slice(0, PREVIEW_CHARS)}.` : body,
      ...(ocr ? { ocr } : {}),
    };
  },
};
