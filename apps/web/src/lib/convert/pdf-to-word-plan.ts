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

export const PDF_TO_WORD_LIMITS = {
  maxPages: 200,
  /** Images cost one page render each; beyond this the text still exports. */
  maxImages: 30,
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

export interface WordParagraph {
  kind: 'paragraph';
  text: string;
  role: ParagraphRole;
  headingLevel?: number;
  style: WordRunStyle;
  alignment: TextAlignment;
  list?: { ordered: boolean; level: number };
}

export interface WordImage {
  kind: 'image';
  pageIndex: number;
  /** Display-space box in PDF points. */
  box: { x: number; y: number; width: number; height: number };
}

export type WordItem = WordParagraph | WordImage;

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
  let characterCount = 0;
  let skippedImages = 0;

  for (const layout of layouts) {
    const pageIndex = layout.index;
    const byId = new Map(layout.paragraphs.map((paragraph) => [paragraph.id, paragraph]));
    const ordered = layout.readingOrder
      .map((id) => byId.get(id))
      .filter((paragraph): paragraph is NonNullable<typeof paragraph> => Boolean(paragraph));

    const paragraphs: { word: WordParagraph; sourceY: number }[] = [];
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
      paragraphs.push({
        word: {
          kind: 'paragraph',
          text,
          role: paragraph.role,
          ...(heading !== undefined ? { headingLevel: heading } : {}),
          style,
          alignment: paragraph.alignment,
          ...(paragraph.list
            ? { list: { ordered: paragraph.list.ordered, level: paragraph.list.level } }
            : {}),
        },
        sourceY: paragraph.bbox.y,
      });
    }

    characterCount += pageChars;
    if (pageChars < PDF_TO_WORD_LIMITS.scannedCharsPerPage) scannedPages.push(pageIndex + 1);

    const images = [...(layout.images ?? [])].sort((a, b) => a.bbox.y - b.bbox.y);
    const items: WordItem[] = [];
    let nextImage = 0;
    for (const entry of paragraphs) {
      while (nextImage < images.length && images[nextImage]!.bbox.y <= entry.sourceY) {
        const image = images[nextImage]!;
        if (imageCount < PDF_TO_WORD_LIMITS.maxImages) {
          items.push({
            kind: 'image',
            pageIndex,
            box: {
              x: image.bbox.x,
              y: image.bbox.y,
              width: image.bbox.width,
              height: image.bbox.height,
            },
          });
          imageCount += 1;
        } else {
          skippedImages += 1;
        }
        nextImage += 1;
      }
      items.push(entry.word);
    }
    while (nextImage < images.length) {
      const image = images[nextImage]!;
      if (imageCount < PDF_TO_WORD_LIMITS.maxImages) {
        items.push({
          kind: 'image',
          pageIndex,
          box: {
            x: image.bbox.x,
            y: image.bbox.y,
            width: image.bbox.width,
            height: image.bbox.height,
          },
        });
        imageCount += 1;
      } else {
        skippedImages += 1;
      }
      nextImage += 1;
    }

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

  return { pages, warnings, scannedPages, imageCount, characterCount };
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
