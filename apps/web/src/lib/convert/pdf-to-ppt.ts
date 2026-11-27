/**
 * PDF -> PowerPoint (lazy chunk).
 *
 * One rendered page per slide, deliberately labelled "not editable". Rebuilding
 * shapes and text boxes from arbitrary PDFs produces a deck that looks right in
 * the thumbnail and wrong the moment someone clicks it, so this tool does the
 * honest thing: a crisp picture of each page.
 */

import PptxGenJS from 'pptxgenjs';
import type { JobInputFile, JobProgress, PdfToImagesOutput } from '@pdfshush/pdf-core';
import { jobPool } from '@/lib/job-pool';
import {
  arrayBufferToBase64,
  containBox,
  PDF_TO_PPT_LIMITS,
  pptxNameFor,
  slideSizeFor,
  type SlideSizeMode,
} from './pdf-to-ppt-plan';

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
  onProgress?.({ phase: 'Rendering pages for slides', ratio: 0.05 });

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
  pptx.subject = 'One image per PDF page; slides are not editable text';
  pptx.title = file.name.replace(/\.pdf$/i, '');
  if (mode === 'match-first-page') {
    pptx.defineLayout({ name: 'PDFSHUSH_PAGE', width: slideSize.width, height: slideSize.height });
    pptx.layout = 'PDFSHUSH_PAGE';
  } else {
    pptx.layout = 'LAYOUT_16x9';
  }

  for (let index = 0; index < rendered.images.length; index += 1) {
    if (signal?.aborted) throw new DOMException('Conversion cancelled', 'AbortError');
    const image = rendered.images[index]!;
    onProgress?.({
      phase: `Adding slide ${index + 1} of ${rendered.images.length}`,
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
    'Every slide is a picture of the page. Text, tables and charts are not editable in PowerPoint.',
    mode === 'wide'
      ? 'Portrait pages are letterboxed on a 16:9 slide.'
      : 'The deck matches the first page; later pages of a different shape are letterboxed.',
  ];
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
