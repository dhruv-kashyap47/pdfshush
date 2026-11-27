/**
 * DOCX -> page images (browser only, lazy chunk).
 *
 * Word layout is a DOM problem, so this module is deliberately outside the
 * worker: `docx-preview` renders the OOXML into real page elements and
 * `html2canvas-pro` captures each one. The captured JPEGs are then packaged by
 * the `page-images-to-pdf` worker job, which keeps pdf-lib out of every app
 * chunk. (The `-pro` fork is a drop-in for html2canvas with the modern CSS
 * colour functions Tailwind v4 emits; upstream 1.4 fails on `oklch()`.)
 *
 * Metric-compatible Carlito (Calibri) and Caladea (Cambria) faces are bundled
 * with their OFL licence. Without them a document authored in Word reflows
 * because the fallback sans has different advances, and page breaks drift.
 */

import html2canvas from 'html2canvas-pro';
import { renderAsync } from 'docx-preview';
import type { JobInputFile, JobProgress } from '@pdfshush/pdf-core';
import { pageSizeFromCss, WORD_TO_PDF_LIMITS } from './docx-guard';

import carlito400 from '@fontsource/carlito/files/carlito-latin-400-normal.woff2?url';
import carlito400i from '@fontsource/carlito/files/carlito-latin-400-italic.woff2?url';
import carlito700 from '@fontsource/carlito/files/carlito-latin-700-normal.woff2?url';
import carlito700i from '@fontsource/carlito/files/carlito-latin-700-italic.woff2?url';
import caladea400 from '@fontsource/caladea/files/caladea-latin-400-normal.woff2?url';
import caladea400i from '@fontsource/caladea/files/caladea-latin-400-italic.woff2?url';
import caladea700 from '@fontsource/caladea/files/caladea-latin-700-normal.woff2?url';
import caladea700i from '@fontsource/caladea/files/caladea-latin-700-italic.woff2?url';

export interface RenderedDocx {
  /** JPEG bytes, one per page, in document order. */
  images: JobInputFile[];
  /** Exact measured page sizes, in PDF points. */
  pages: { widthPt: number; heightPt: number }[];
  pageCount: number;
}

export interface RenderDocxOptions {
  signal?: AbortSignal;
  onProgress?: (progress: JobProgress) => void;
  /** Optional hook so the caller can show the live rendered pages. */
  onRendered?: (pages: HTMLElement[]) => void;
}

const FONT_STYLE_ID = 'pdfshush-docx-metric-fonts';

/**
 * Registers Carlito and Caladea under both their own names and the Microsoft
 * names Word actually writes into the OOXML. A document that says `Calibri`
 * then metric-matches the bundled face instead of falling back to Arial.
 */
function ensureMetricFonts(): void {
  if (typeof document === 'undefined' || document.getElementById(FONT_STYLE_ID)) return;
  const face = (
    family: string,
    url: string,
    weight: number,
    style: 'normal' | 'italic',
  ): string =>
    `@font-face{font-family:'${family}';src:url('${url}') format('woff2');font-weight:${weight};font-style:${style};font-display:block;}`;

  const style = document.createElement('style');
  style.id = FONT_STYLE_ID;
  style.textContent = [
    face('Carlito', carlito400, 400, 'normal'),
    face('Carlito', carlito400i, 400, 'italic'),
    face('Carlito', carlito700, 700, 'normal'),
    face('Carlito', carlito700i, 700, 'italic'),
    face('Calibri', carlito400, 400, 'normal'),
    face('Calibri', carlito400i, 400, 'italic'),
    face('Calibri', carlito700, 700, 'normal'),
    face('Calibri', carlito700i, 700, 'italic'),
    face('Caladea', caladea400, 400, 'normal'),
    face('Caladea', caladea400i, 400, 'italic'),
    face('Caladea', caladea700, 700, 'normal'),
    face('Caladea', caladea700i, 700, 'italic'),
    face('Cambria', caladea400, 400, 'normal'),
    face('Cambria', caladea400i, 400, 'italic'),
    face('Cambria', caladea700, 700, 'normal'),
    face('Cambria', caladea700i, 700, 'italic'),
  ].join('');
  document.head.appendChild(style);
}

function abortIfNeeded(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Conversion cancelled', 'AbortError');
}

/** Waits for every embedded image so a capture cannot race a half-loaded page. */
async function waitForImages(container: HTMLElement, signal?: AbortSignal): Promise<void> {
  const images = Array.from(container.querySelectorAll('img'));
  await Promise.all(
    images.map(async (image) => {
      if (image.complete && image.naturalWidth > 0) return;
      await new Promise<void>((resolve) => {
        const done = () => {
          image.removeEventListener('load', done);
          image.removeEventListener('error', done);
          resolve();
        };
        image.addEventListener('load', done, { once: true });
        image.addEventListener('error', done, { once: true });
        // A broken image must not hold the whole conversion forever.
        setTimeout(done, 8_000);
      });
    }),
  );
  abortIfNeeded(signal);
}

async function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((value) => resolve(value), 'image/jpeg', WORD_TO_PDF_LIMITS.jpegQuality),
  );
  if (!blob) throw new Error('The page could not be captured as an image');
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Renders the document into `container` and returns the captured pages.
 *
 * `container` must be attached to the document and laid out: `docx-preview`
 * measures real CSS, and `html2canvas` captures painted pixels. The caller
 * shows it as the live preview, which also avoids the blank-image failure mode
 * of an offscreen `visibility:hidden` host.
 */
export async function renderDocxToPages(
  file: File,
  container: HTMLElement,
  options: RenderDocxOptions = {},
): Promise<RenderedDocx> {
  const { signal, onProgress } = options;
  ensureMetricFonts();
  container.replaceChildren();
  onProgress?.({ phase: 'Reading the document', ratio: 0.02 });

  const bytes = await file.arrayBuffer();
  abortIfNeeded(signal);
  onProgress?.({ phase: 'Laying out Word pages', ratio: 0.08 });

  try {
    await renderAsync(bytes, container, undefined, {
      className: 'docx',
      inWrapper: true,
      breakPages: true,
      ignoreLastRenderedPageBreak: true,
      renderHeaders: true,
      renderFooters: true,
      renderComments: false,
      renderChanges: false,
      useBase64URL: true,
      experimental: true,
      trimXmlDeclaration: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      /password|encrypt|compound|ole/i.test(message)
        ? 'This .docx is password-protected. Remove the password in Word and save a fresh .docx first.'
        : `Word could not lay out this document: ${message}`,
    );
  }

  abortIfNeeded(signal);
  await waitForImages(container, signal);
  if (typeof document !== 'undefined' && 'fonts' in document) {
    // Font loading is what makes the measured page width match Word's.
    await document.fonts.ready;
  }
  abortIfNeeded(signal);

  const pages = Array.from(
    container.querySelectorAll<HTMLElement>('.docx-wrapper > section.docx'),
  );
  const pageElements = pages.length > 0 ? pages : Array.from(container.querySelectorAll<HTMLElement>('section.docx'));
  if (pageElements.length === 0) {
    throw new Error('No pages were produced. The file may not be a Word document.');
  }
  if (pageElements.length > WORD_TO_PDF_LIMITS.maxPages) {
    throw new Error(
      `This document has ${pageElements.length} pages; Word to PDF handles ${WORD_TO_PDF_LIMITS.maxPages}. Split it first.`,
    );
  }
  options.onRendered?.(pageElements);

  const images: JobInputFile[] = [];
  const pageSizes: { widthPt: number; heightPt: number }[] = [];

  for (let index = 0; index < pageElements.length; index += 1) {
    abortIfNeeded(signal);
    const element = pageElements[index]!;
    onProgress?.({
      phase: `Capturing page ${index + 1} of ${pageElements.length}`,
      ratio: 0.1 + (index / pageElements.length) * 0.55,
    });

    // offsetWidth/Height are layout pixels, not the visual box: a preview that
    // scales the page down must not shrink the exported PDF.
    const size = pageSizeFromCss(element.offsetWidth, element.offsetHeight);
    const canvas = await html2canvas(element, {
      backgroundColor: '#ffffff',
      scale: WORD_TO_PDF_LIMITS.renderScale,
      useCORS: false,
      allowTaint: false,
      logging: false,
      imageTimeout: 15_000,
      width: element.offsetWidth,
      height: element.offsetHeight,
    });
    const data = await canvasToJpeg(canvas);
    canvas.width = 0;
    canvas.height = 0;
    images.push({
      name: `page-${String(index + 1).padStart(3, '0')}.jpg`,
      type: 'image/jpeg',
      data,
    });
    pageSizes.push(size);
  }

  onProgress?.({ phase: 'Assembling the PDF', ratio: 0.68 });
  return { images, pages: pageSizes, pageCount: images.length };
}
