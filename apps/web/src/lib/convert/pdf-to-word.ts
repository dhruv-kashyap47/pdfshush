/**
 * PDF -> Word (lazy chunk).
 *
 * Text, headings, lists, basic bold/italic and page-sized sections come from
 * the existing reading-order model. Images are cropped from one page render per
 * image-bearing page and placed inline before the paragraph that follows them.
 * That is deliberately not a pixel-identical reconstruction: floats, columns and
 * exact line heights are not reproduced, and the page says so.
 */

import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type IParagraphOptions,
} from 'docx';
import type {
  JobInputFile,
  JobProgress,
  PageLayout,
  PdfToImagesOutput,
  TextRunsOutput,
} from '@pdfshush/pdf-core';
import { jobPool } from '@/lib/job-pool';
import {
  buildWordPlan,
  cmToPtTwips,
  cropRectForImage,
  docxFileNameFor,
  PDF_TO_WORD_LIMITS,
  type WordImage,
  type WordItem,
  type WordParagraph,
  type WordPlan,
  type WordTable,
} from './pdf-to-word-plan';

export interface PdfToWordOptions {
  signal?: AbortSignal;
  onProgress?: (progress: JobProgress) => void;
  includeImages?: boolean;
}

export interface PdfToWordResult {
  data: Uint8Array;
  fileName: string;
  pageCount: number;
  plan: WordPlan;
  warnings: string[];
}

const HEADING_LEVELS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

const ALIGNMENTS: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED,
};

function paragraphFor(item: WordParagraph): Paragraph {
  const size = Math.round(item.style.fontSizePt * 2);
  const bold = item.style.bold || Boolean(item.headingLevel);
  const children =
    item.runs && item.runs.length > 0
      ? item.runs.map(
          (run) =>
            new TextRun({
              text: run.text,
              bold: bold || run.bold,
              italics: item.style.italic || run.italic,
              size,
              font: item.style.fontFamily,
              ...(item.style.color ? { color: item.style.color } : {}),
            }),
        )
      : [
          new TextRun({
            text: item.text,
            bold,
            italics: item.style.italic,
            size,
            font: item.style.fontFamily,
            ...(item.style.color ? { color: item.style.color } : {}),
          }),
        ];

  const base: IParagraphOptions = {
    children,
    alignment: ALIGNMENTS[item.alignment] ?? AlignmentType.LEFT,
    spacing: { after: 120, line: 276 },
  };

  if (item.headingLevel) {
    return new Paragraph({
      ...base,
      heading: HEADING_LEVELS[Math.min(6, Math.max(1, item.headingLevel)) - 1],
    });
  }
  if (item.list) {
    const level = Math.min(8, Math.max(0, item.list.level - 1));
    return item.list.ordered
      ? new Paragraph({ ...base, numbering: { reference: 'pdfshush-ordered', level } })
      : new Paragraph({ ...base, bullet: { level } });
  }
  return new Paragraph(base);
}

/** Crops one image box out of the rendered page bitmap. */
async function cropImage(
  pageImage: { data: ArrayBuffer; width: number; height: number },
  page: { widthPt: number; heightPt: number },
  box: WordImage['box'],
): Promise<{ data: Uint8Array; width: number; height: number }> {
  const bitmap = await createImageBitmap(new Blob([pageImage.data], { type: 'image/png' }));
  const rect = cropRectForImage(box, page, { width: pageImage.width, height: pageImage.height });
  const canvas = document.createElement('canvas');
  canvas.width = rect.sw;
  canvas.height = rect.sh;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser could not crop the page image');
  context.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.sw, rect.sh);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((value) => resolve(value), 'image/png'),
  );
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('The page image could not be encoded');
  return { data: new Uint8Array(await blob.arrayBuffer()), width: rect.sw, height: rect.sh };
}

function imageParagraph(
  item: WordImage,
  cropped: { data: Uint8Array; width: number; height: number },
  pageWidthPt: number,
): Paragraph {
  const naturalWidthPx = (item.box.width * 96) / 72;
  const maxWidthPx = Math.max(32, ((pageWidthPt - 24) * 96) / 72);
  const widthPx = Math.max(24, Math.min(maxWidthPx, naturalWidthPx));
  const heightPx = Math.max(12, (widthPx * cropped.height) / cropped.width);
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new ImageRun({
        type: 'png',
        data: cropped.data,
        transformation: { width: Math.round(widthPx), height: Math.round(heightPx) },
        altText: { name: `Image from page ${item.pageIndex + 1}`, description: 'Extracted PDF image' },
      }),
    ],
    spacing: { before: 120, after: 120 },
  });
}

function tableFor(item: WordTable): Table {
  const covered = new Set<string>();
  const border = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };
  const rows = item.rows.map((row, rowIndex) => {
    const cells: TableCell[] = [];
    row.forEach((cell, columnIndex) => {
      if (covered.has(`${rowIndex}:${columnIndex}`)) return;
      const rowSpan = Math.max(1, Math.min(cell.rowSpan, item.rows.length - rowIndex));
      const colSpan = Math.max(1, Math.min(cell.colSpan, row.length - columnIndex));
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          covered.add(`${rowIndex + dr}:${columnIndex + dc}`);
        }
      }
      const header = rowIndex < item.headerRows;
      cells.push(
        new TableCell({
          children: [
            new Paragraph({
              children: [
                new TextRun({ text: cell.text, bold: header, size: 18, font: 'Calibri' }),
              ],
              spacing: { before: 20, after: 20 },
            }),
          ],
          columnSpan: colSpan,
          rowSpan,
          ...(header ? { shading: { fill: 'F2F2F2' } } : {}),
        }),
      );
    });
    return new TableRow({ children: cells, tableHeader: rowIndex < item.headerRows });
  });

  return new Table({
    rows,
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: border,
      bottom: border,
      left: border,
      right: border,
      insideHorizontal: border,
      insideVertical: border,
    },
  });
}

function childrenFor(
  items: WordItem[],
  pageWidthPt: number,
  crops: Map<string, { data: Uint8Array; width: number; height: number }>,
  pageIndex: number,
): (Paragraph | Table)[] {
  const children: (Paragraph | Table)[] = [];
  let imageIndex = 0;
  for (const item of items) {
    if (item.kind === 'paragraph') {
      children.push(paragraphFor(item));
      continue;
    }
    if (item.kind === 'table') {
      children.push(tableFor(item));
      continue;
    }
    const key = `${pageIndex}:${imageIndex}`;
    imageIndex += 1;
    const cropped = crops.get(key);
    if (cropped) children.push(imageParagraph(item, cropped, pageWidthPt));
  }
  return children;
}

/**
 * Converts one PDF into a real .docx in the browser.
 *
 * Reading and page rendering run in the existing worker; only the document
 * assembly and image cropping touch the DOM. The plan is returned with the
 * result so the UI can show the same warnings the writer used.
 */
export async function convertPdfToWord(
  file: JobInputFile,
  options: PdfToWordOptions = {},
): Promise<PdfToWordResult> {
  const { signal, onProgress } = options;
  onProgress?.({ phase: 'Reading paragraphs and structure', ratio: 0.05 });

  // The pool transfers buffers, so every job gets its own copy: the source PDF
  // is still needed for the optional page renders.
  const text = await jobPool.run<TextRunsOutput>(
    'text-runs',
    [{ ...file, data: new Uint8Array(file.data) }],
    { includeLayout: true, includePageInfo: true, resolveFonts: true, autoOcr: true },
    { timeoutMs: 5 * 60_000, ...(signal ? { signal } : {}), ...(onProgress ? { onProgress } : {}) },
  );
  const layouts: PageLayout[] = text.layouts ?? [];
  if (layouts.length === 0) {
    throw new Error('No pages could be read from this PDF.');
  }
  if (layouts.length > PDF_TO_WORD_LIMITS.maxPages) {
    throw new Error(
      `This PDF has ${layouts.length} pages; PDF to Word handles ${PDF_TO_WORD_LIMITS.maxPages}. Split it first.`,
    );
  }

  const plan = buildWordPlan(layouts);
  const crops = new Map<string, { data: Uint8Array; width: number; height: number }>();

  if (options.includeImages !== false && plan.imageCount > 0) {
    const imagePages = Array.from(
      new Set(
        plan.pages.flatMap((page) =>
          page.items.filter((item): item is WordImage => item.kind === 'image').map((item) => item.pageIndex),
        ),
      ),
    );
    onProgress?.({ phase: 'Rendering images', ratio: 0.4 });
    const rendered = await jobPool.run<PdfToImagesOutput>(
      'pdf-to-images',
      [{ ...file, data: new Uint8Array(file.data) }],
      { pageIndexes: imagePages, format: 'png', targetWidthPx: 1600 },
      { timeoutMs: 5 * 60_000, ...(signal ? { signal } : {}), ...(onProgress ? { onProgress } : {}) },
    );
    const byPage = new Map<number, (typeof rendered.images)[number]>();
    imagePages.forEach((pageIndex, index) => {
      const image = rendered.images[index];
      if (image) byPage.set(pageIndex, image);
    });

    for (const page of plan.pages) {
      const pageImage = byPage.get(page.pageIndex);
      if (!pageImage) continue;
      let imageIndex = 0;
      for (const item of page.items) {
        if (item.kind !== 'image') continue;
        const key = `${page.pageIndex}:${imageIndex}`;
        imageIndex += 1;
        try {
          crops.set(
            key,
            await cropImage(
              pageImage,
              { widthPt: page.widthPt, heightPt: page.heightPt },
              item.box,
            ),
          );
        } catch {
          // A corrupt image box must not lose the text conversion; the writer
          // simply omits that one picture.
        }
      }
    }
  }

  onProgress?.({ phase: 'Building the .docx', ratio: 0.82 });

  const doc = new Document({
    creator: 'PDFShush',
    title: file.name.replace(/\.pdf$/i, ''),
    description: 'Converted from PDF by PDFShush; text and basic styles, not a pixel copy.',
    numbering: {
      config: [
        {
          reference: 'pdfshush-ordered',
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 + level * 360, hanging: 360 } } },
          })),
        },
      ],
    },
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 22 } },
      },
    },
    sections: plan.pages.map((page) => ({
      properties: {
        page: {
          size: {
            width: cmToPtTwips(page.widthPt),
            height: cmToPtTwips(page.heightPt),
          },
          margin: { top: 720, right: 720, bottom: 720, left: 720 },
        },
      },
      children: childrenFor(page.items, page.widthPt, crops, page.pageIndex),
    })),
  });

  const blob = await Packer.toBlob(doc);
  const data = new Uint8Array(await blob.arrayBuffer());
  const warnings = [...plan.warnings];
  if (text.ocr) {
    if (text.ocr.capped) {
      warnings.unshift(
        'This PDF has more than 25 pages without a text layer. Run OCR first, then convert, so the automatic pass cannot stall the tab.',
      );
    } else if (text.ocr.pages.length > 0) {
      warnings.unshift(
        `Page${text.ocr.pages.length === 1 ? '' : 's'} ${text.ocr.pages.join(', ')} had no text layer; OCR added one automatically at ${Math.round(text.ocr.averageConfidence)}% confidence. Check those pages before sharing.`,
      );
    }
  }
  if (plan.imageCount > 0) {
    warnings.push(
      'Images are placed inline near the text that follows them. Floating images, columns and exact line heights are not reproduced.',
    );
  }
  onProgress?.({ phase: 'Done', ratio: 1 });
  return {
    data,
    fileName: docxFileNameFor(file.name),
    pageCount: plan.pages.length,
    plan,
    warnings,
  };
}
