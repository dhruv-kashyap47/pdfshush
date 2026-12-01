/**
 * PDF -> PowerPoint (lazy chunk).
 *
 * Hybrid slides: the page is rendered once as a picture, and the text blocks are
 * placed on top as real, editable text boxes. The picture keeps charts, logos
 * and table grids that would be wrong if rebuilt; the text boxes make the words
 * selectable, searchable and editable, which is the part a "PDF to PowerPoint"
 * user actually reaches for.
 *
 * Covering the raster text with a filled rectangle is the honest trade: it works
 * on the white business pages this tool is sold for, and a coloured or graphic
 * background behind a text block can lose its backing. Table cells stay in the
 * picture on purpose -- rebuilding a grid as loose text boxes looks right in the
 * thumbnail and wrong the moment someone edits it.
 */

import PptxGenJS from 'pptxgenjs';
import type { JobInputFile, JobProgress, PdfToImagesOutput, TextRunsOutput } from '@pdfshush/pdf-core';
import { jobPool } from '@/lib/job-pool';
import {
  arrayBufferToBase64,
  containBox,
  PDF_TO_PPT_LIMITS,
  pptxNameFor,
  slideSizeFor,
  type SlideSizeMode,
} from './pdf-to-ppt-plan';
import { wordFontFor } from './pdf-to-word-plan';

export interface PdfToPptOptions {
  signal?: AbortSignal;
  onProgress?: (progress: JobProgress) => void;
  slideSize?: SlideSizeMode;
}

export interface PdfToPptResult {
  data: Uint8Array;
  fileName: string;
  slideCount: number;
  slideSize: { width: number; height: number };
  warnings: string[];
}

export async function convertPdfToPpt(
  file: JobInputFile,
  options: PdfToPptOptions = {},
): Promise<PdfToPptResult> {
  const { signal, onProgress } = options;
  const mode = options.slideSize ?? 'wide';
  onProgress?.({ phase: 'Reading page structure', ratio: 0.03 });

  const text = await jobPool.run<TextRunsOutput>(
    'text-runs',
    [{ ...file, data: new Uint8Array(file.data) }],
    { includeLayout: true, includePageInfo: true, resolveFonts: true, autoOcr: true },
    { timeoutMs: 8 * 60_000, ...(signal ? { signal } : {}), ...(onProgress ? { onProgress } : {}) },
  );
  const layouts = text.layouts ?? [];

  onProgress?.({ phase: 'Rendering pages for slides', ratio: 0.15 });
  const rendered = await jobPool.run<PdfToImagesOutput>(
    'pdf-to-images',
    [{ ...file, data: new Uint8Array(file.data) }],
    {
      format: 'jpeg',
      targetWidthPx: PDF_TO_PPT_LIMITS.renderWidthPx,
      quality: PDF_TO_PPT_LIMITS.jpegQuality,
    },
    { timeoutMs: 8 * 60_000, ...(signal ? { signal } : {}), ...(onProgress ? { onProgress } : {}) },
  );

  if (rendered.images.length === 0) throw new Error('No pages could be rendered.');
  if (rendered.images.length > PDF_TO_PPT_LIMITS.maxPages) {
    throw new Error(
      `This PDF has ${rendered.images.length} pages; PDF to PowerPoint handles ${PDF_TO_PPT_LIMITS.maxPages}.`,
    );
  }

  const first = rendered.images[0]!;
  const slideSize = slideSizeFor({ width: first.width, height: first.height }, mode);
  const pptx = new PptxGenJS();
  pptx.author = 'PDFShush';
  pptx.company = 'PDFShush';
  pptx.subject = 'Page picture with editable text boxes on top';
  pptx.title = file.name.replace(/\.pdf$/i, '');
  if (mode === 'match-first-page') {
    pptx.defineLayout({ name: 'PDFSHUSH_PAGE', width: slideSize.width, height: slideSize.height });
    pptx.layout = 'PDFSHUSH_PAGE';
  } else {
    pptx.layout = 'LAYOUT_16x9';
  }

  let editableBlocks = 0;

  for (let index = 0; index < rendered.images.length; index += 1) {
    if (signal?.aborted) throw new DOMException('Conversion cancelled', 'AbortError');
    const image = rendered.images[index]!;
    const layout = layouts[index];
    onProgress?.({
      phase: `Building slide ${index + 1} of ${rendered.images.length}`,
      ratio: 0.85 + (index / rendered.images.length) * 0.1,
    });

    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    const box = containBox(image.width, image.height, slideSize.width, slideSize.height);
    slide.addImage({
      data: `image/jpeg;base64,${arrayBufferToBase64(image.data)}`,
      x: box.x,
      y: box.y,
      w: box.width,
      h: box.height,
      altText: `Page ${index + 1} of the source PDF`,
    });

    if (!layout) continue;

    const scale = box.width / Math.max(1, layout.widthPt);
    const byId = new Map(layout.paragraphs.map((paragraph) => [paragraph.id, paragraph]));
    for (const id of layout.readingOrder) {
      const paragraph = byId.get(id);
      if (!paragraph || paragraph.tableId) continue;
      const value = paragraph.text.trim();
      if (value.length === 0) continue;

      const x = box.x + paragraph.bbox.x * scale;
      const y = box.y + paragraph.bbox.y * scale;
      const w = Math.max(0.2, paragraph.bbox.width * scale);
      const h = Math.max(0.14, paragraph.bbox.height * scale);

      // Hide the raster copy of this block before writing the editable one.
      slide.addShape(pptx.ShapeType.rect, {
        x,
        y,
        w,
        h,
        fill: { color: 'FFFFFF' },
        line: { color: 'FFFFFF', width: 0 },
      });

      slide.addText(value, {
        x,
        y,
        w,
        h,
        margin: 0,
        valign: 'top',
        fontFace: wordFontFor(paragraph.typography.fontFamilyLabel),
        fontSize: Math.max(4, paragraph.typography.fontSize * scale * 72),
        bold: paragraph.typography.bold,
        italic: paragraph.typography.italic,
        color: (paragraph.typography.color ?? '#000000').replace('#', ''),
        breakLine: false,
        fit: 'shrink',
      });
      editableBlocks += 1;
    }
  }

  onProgress?.({ phase: 'Writing the .pptx', ratio: 0.98 });
  const output = await pptx.write({ outputType: 'blob' });
  const data =
    output instanceof Blob
      ? new Uint8Array(await output.arrayBuffer())
      : output instanceof Uint8Array
        ? output
        : output instanceof ArrayBuffer
          ? new Uint8Array(output)
          : new TextEncoder().encode(String(output));

  const warnings = [
    'Every slide keeps a picture of the page for charts and table grids, with the body text placed on top as editable text boxes.',
    mode === 'wide'
      ? 'Portrait pages are letterboxed on a 16:9 slide.'
      : 'The deck matches the first page; later pages of a different shape are letterboxed.',
  ];
  if (text.ocr?.capped) {
    warnings.unshift(
      'More than 25 pages had no text layer. Run OCR first, then convert, so the automatic pass cannot stall the tab.',
    );
  } else if (text.ocr && text.ocr.pages.length > 0) {
    warnings.unshift(
      `Page${text.ocr.pages.length === 1 ? '' : 's'} ${text.ocr.pages.join(', ')} had no text layer; OCR added one automatically at ${Math.round(text.ocr.averageConfidence)}% confidence.`,
    );
  }
  if (editableBlocks === 0) {
    warnings.push(
      'No text blocks were found, so this deck is pictures only. Scanned pages need OCR before they can carry editable text.',
    );
  }
  if (rendered.warnings && rendered.warnings.length > 0) warnings.push(...rendered.warnings);
  onProgress?.({ phase: 'Done', ratio: 1 });

  return {
    data,
    fileName: pptxNameFor(file.name),
    slideCount: rendered.images.length,
    slideSize,
    warnings,
  };
}
