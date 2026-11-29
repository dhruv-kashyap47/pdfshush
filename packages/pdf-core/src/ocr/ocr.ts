/**
 * OCR -- make scans searchable and selectable, in the tab.
 *
 *   1. render each scanned page through the product's pdf.js runtime;
 *   2. preprocess the pixels (flatten lighting, stretch contrast, deskew);
 *   3. recognize words and lines with an injected engine (Tesseract in the
 *      browser worker), retrying other quarter turns when the first read fails;
 *   4. copy the *original* page and append an invisible text layer whose boxes
 *      are mapped from the recognizer's pixel coordinates;
 *   5. copy pages that already carry a text layer instead of recognizing them
 *      again.
 *
 * Step 4 is deliberate. This tool used to rebuild every recognized page as a
 * fresh JPEG, which meant a scan came back visibly recompressed and often
 * larger than the file the user supplied. Copying the page and appending text
 * leaves the original image stream, its compression and its annotations
 * untouched; the only new bytes are the invisible text. The raster rebuild
 * survives as a fallback for pages pdf-lib refuses to copy.
 *
 * Browser-only in practice: recognition needs a canvas and the host's engine.
 * The layout, preprocessing and sanitization code is pure and tested in Node;
 * `ocrDocument` refuses rather than producing a text layer it cannot verify.
 */

import { PDFDocument } from '@cantoo/pdf-lib';
import type { PDFPageProxy } from 'pdfjs-dist';
import { createProgressReporter, type JobContext } from '../job.js';
import { OCR_LIMITS } from '../limits.js';
import { applyDocumentDates } from '../ops/dates.js';
import { loadPdfDocument } from '../ops/pages.js';
import { loadPdfForRender } from '../render/pdfjsRuntime.js';
import { renderPageToCanvas } from '../render/renderPage.js';
import { drawOcrTextLayer, type OcrPlacementConverter } from './draw.js';
import {
  buildOcrPlacements,
  ocrPageNeedsUnicode,
  sanitizeOcrText,
  sanitizeOcrTextForCoverage,
} from './layout.js';
import { recognizeOriented } from './orientation.js';
import { preprocessForOcr, type OcrPreprocessProfile } from './preprocess.js';
import { createOcrEngine } from './runtime.js';
import { ensureOcrTextFont, type OcrTextFont } from './textfont.js';
import type { OcrEngine, OcrPage } from './types.js';

export interface OcrOptions {
  /** Render width in pixels, 1200..4000. Defaults to 2200 (~250 dpi at A4). */
  targetWidthPx?: number;
  /** JPEG quality for the fallback raster path only, 0.3..1. */
  quality?: number;
  /** Tesseract language code; defaults to English. */
  language?: string;
  /** Preprocessing profile; 'auto' is right for scans and photographs. */
  profile?: OcrPreprocessProfile;
}

export interface OcrResult {
  data: Uint8Array;
  pageCount: number;
  /** 1-based numbers of pages that were recognized. */
  ocrPages: number[];
  /** 1-based numbers of pages copied because they already had a text layer. */
  textPages: number[];
  /** 1-based numbers of pages whose orientation had to be corrected. */
  rotatedPages: number[];
  wordCount: number;
  characterCount: number;
  /** Word-weighted confidence across recognized pages, 0..100. */
  averageConfidence: number;
  /** Language actually used, so the result can state it. */
  language: string;
  warnings: string[];
}

export async function ocrDocument(
  data: Uint8Array,
  options: OcrOptions,
  ctx: JobContext,
  password?: string,
): Promise<OcrResult> {
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('OCR needs this browser to run; it cannot run without a canvas');
  }

  const targetWidthPx = clampInt(
    options.targetWidthPx ?? OCR_LIMITS.defaultWidthPx,
    OCR_LIMITS.minWidthPx,
    OCR_LIMITS.maxWidthPx,
  );
  const quality = Math.min(1, Math.max(0.3, options.quality ?? 0.9));
  const language = options.language ?? 'eng';
  const profile: OcrPreprocessProfile = options.profile ?? 'auto';

  // An empty password is meaningful: it is how pdf-lib and pdf.js open
  // owner-restricted documents. Truthiness would silently drop it.
  const passwordOptions = password !== undefined ? { password } : {};
  const loaded = await loadPdfForRender(data, passwordOptions);
  const progress = createProgressReporter(ctx);

  /** Created lazily: a fully searchable document pays nothing for OCR. */
  let engine: OcrEngine | undefined;
  /** Loaded lazily too: a pure scan never needs a pdf-lib copy source. */
  let sourcePromise: Promise<PDFDocument | null> | undefined;

  const sourceDocument = (): Promise<PDFDocument | null> => {
    if (!sourcePromise) {
      // A document pdf.js can render but pdf-lib cannot copy is still worth
      // OCR-ing; copying is an optimization, not a requirement. Encrypted
      // sources land here when they cannot be opened with the supplied
      // password, and the fallback recognizes every page.
      sourcePromise = loadPdfDocument(data, passwordOptions).catch(() => null);
    }
    return sourcePromise;
  };

  try {
    const total = loaded.doc.numPages;
    if (total > OCR_LIMITS.maxPages) {
      throw new Error(
        `That document has ${total} pages; OCR works on scanned pages and the limit is ${OCR_LIMITS.maxPages}. Split the document first.`,
      );
    }

    const out = await PDFDocument.create();
    // A rebuild has no source document to inherit dates from.
    applyDocumentDates(out, {});
    /** Two faces, created only if a page actually needs them. */
    let asciiFont: OcrTextFont | undefined;
    let unicodeFont: OcrTextFont | undefined;

    const ocrPages: number[] = [];
    const textPages: number[] = [];
    const rotatedPages: number[] = [];
    const warnings: string[] = [];
    /** Placements per recognized page, used to verify the exported layer. */
    const placementsByPage = new Map<number, number>();
    let wordCount = 0;
    let characterCount = 0;
    let confidenceSum = 0;
    let confidenceWordCount = 0;

    for (let index = 0; index < total; index += 1) {
      ctx.throwIfAborted();
      const page = await loaded.doc.getPage(index + 1);
      const pageNumber = index + 1;

      try {
        const viewport = page.getViewport({ scale: 1 });

        if (await pageHasTextLayer(page)) {
          const source = await sourceDocument();
          if (source) {
            try {
              const [copied] = await out.copyPages(source, [index]);
              if (copied) {
                out.addPage(copied);
                textPages.push(pageNumber);
                progress.step(index, total, `Keeping page ${pageNumber} of ${total}`);
                continue;
              }
            } catch {
              // A page pdf-lib refuses to copy is recognized instead below.
            }
          }
        }

        const rendered = await renderPageToCanvas(page, {
          targetWidthPx,
          format: 'png',
        });

        let recognized: OcrPage;
        let transforms: TransformChain;
        try {
          const pixels = rendered.context.getImageData(0, 0, rendered.width, rendered.height);
          const prepared = preprocessForOcr(
            { data: pixels.data, width: rendered.width, height: rendered.height },
            { profile },
          );

          engine ??= await createOcrEngine({ language });
          const oriented = await recognizeOriented(
            { data: prepared.data, width: prepared.width, height: prepared.height },
            (image, recognizeOptions) => engine!.recognize(image, recognizeOptions),
            {
              signal: ctx.signal,
              // The raster's true resolution. Tesseract guesses badly when it
              // is not told, and its layout analysis depends on the value.
              dpi: viewport.width > 0 ? rendered.width / (viewport.width / 72) : undefined,
              onProgress: (engineProgress) => {
                const ratio =
                  engineProgress.ratio !== undefined
                    ? (index + Math.min(1, Math.max(0, engineProgress.ratio))) / total
                    : undefined;
                progress.report(phaseFor(engineProgress.status, pageNumber, total), ratio);
              },
            },
          );

          recognized = oriented.page;
          transforms = transformChain(oriented.transform, prepared.transform);
          if (oriented.rotationDeg !== 0) rotatedPages.push(pageNumber);
        } catch (error) {
          rendered.canvas.release?.();
          throw error;
        }

        // The font decides which characters survive, so it is chosen before the
        // placements are built rather than after.
        const needsUnicode = ocrPageNeedsUnicode(recognized);
        const textFont = needsUnicode
          ? (unicodeFont ??= await ensureOcrTextFont(out, true))
          : (asciiFont ??= await ensureOcrTextFont(out, false));
        if (needsUnicode && !textFont.unicode) {
          warnings.push(
            `ocr-unicode-unavailable: page ${pageNumber} needs characters beyond Latin-1 and the Unicode font was not available; those characters were dropped`,
          );
        }
        // One filter for both placement and the confidence tally: a Cyrillic
        // page whose words the WinAnsi filter leaves empty would otherwise
        // report 0% confidence for a perfect read.
        const pageFilter = textFont.unicode
          ? (text: string) => sanitizeOcrTextForCoverage(text, textFont.covers)
          : sanitizeOcrText;

        const mapping = {
          imageWidthPx: transforms.sourceWidth,
          imageHeightPx: transforms.sourceHeight,
          pageWidthPt: viewport.width,
          pageHeightPt: viewport.height,
          transforms: transforms.list,
          sanitize: pageFilter,
        };
        const placements = buildOcrPlacements(recognized, mapping);

        if (placements.length === 0) {
          warnings.push(`ocr-empty-page: page ${pageNumber} produced no encodable words`);
        } else {
          const converter = displayToPdfConverter(viewport);
          const target = await placePage(out, sourceDocument, index, viewport, rendered, quality);
          drawOcrTextLayer(target, textFont.font, placements, converter);
          placementsByPage.set(pageNumber, placements.length);
        }

        rendered.canvas.release?.();

        for (const placement of placements) {
          wordCount += 1;
          characterCount += placement.text.length;
        }
        const pageConfidence = meanConfidence(recognized, pageFilter);
        if (pageConfidence > 0 && pageConfidence < 60) {
          warnings.push(
            `ocr-low-confidence: page ${pageNumber} averaged ${Math.round(pageConfidence)}%; check the text before relying on it`,
          );
        }
        for (const line of recognized.lines) {
          for (const word of line.words) {
            // Confidence is word-weighted; words the text layer had to drop
            // are not part of the output and must not pull the average down.
            if (pageFilter(word.text).length > 0) {
              confidenceSum += word.confidence;
              confidenceWordCount += 1;
            }
          }
        }

        ocrPages.push(pageNumber);
        progress.step(index, total, `Recognizing page ${pageNumber} of ${total}`);
      } finally {
        // Every page proxy is released even when rendering or recognition
        // fails; otherwise the failed page pins its operator list for the run.
        page.cleanup();
      }
    }

    const bytes = await out.save({ useObjectStreams: false });

    // The result panel only enables Download after saying the output was
    // re-parsed. Make that true: reopen the serialized artifact, confirm the
    // page count, and prove every page we claim to have recognized actually
    // carries extractable text. A page with zero placements is legitimately
    // blank, so only pages with words are checked.
    progress.report('Verifying the text layer', 1);
    await verifyOcrOutput(bytes, total, placementsByPage);

    return {
      data: bytes,
      pageCount: total,
      ocrPages,
      textPages,
      rotatedPages,
      wordCount,
      characterCount,
      averageConfidence:
        confidenceWordCount > 0 ? confidenceSum / confidenceWordCount : 0,
      language,
      warnings,
    };
  } finally {
    await engine?.terminate().catch(() => undefined);
    await loaded.destroy();
  }
}

/**
 * Adds the recognized page to the output, preferring the original page.
 *
 * Copying keeps the source image stream (and its CCITT/JBIG2/JPEG compression)
 * exactly as supplied, so OCR never degrades a scan's appearance or inflates
 * the file. The raster rebuild is kept for pages pdf-lib cannot copy, such as
 * ones that depend on objects pdf-lib does not model.
 */
async function placePage(
  out: PDFDocument,
  sourceDocument: () => Promise<PDFDocument | null>,
  index: number,
  viewport: { width: number; height: number },
  rendered: {
    canvas: { release?: () => void; toBlob?(type: string, quality?: number): Promise<Blob> };
    width: number;
    height: number;
  },
  quality: number,
): Promise<ReturnType<PDFDocument['addPage']>> {
  const source = await sourceDocument();
  if (source) {
    try {
      const [copied] = await out.copyPages(source, [index]);
      if (copied) return out.addPage(copied);
    } catch {
      // Fall through to the rebuild below.
    }
  }

  // The raster fallback re-renders through pdf.js so the visible page is still
  // the page the user supplied, not the preprocessed recognition bitmap.
  const image = await renderPageToImageFromCanvas(rendered, quality);
  const embedded = await out.embedJpg(image);
  const page = out.addPage([viewport.width, viewport.height]);
  page.drawImage(embedded, { x: 0, y: 0, width: viewport.width, height: viewport.height });
  return page;
}

/** The visible fallback page: the rendered canvas, encoded as JPEG. */
async function renderPageToImageFromCanvas(
  rendered: { canvas: { toBlob?(type: string, quality?: number): Promise<Blob> } },
  quality: number,
): Promise<Uint8Array> {
  if (!rendered.canvas.toBlob) {
    throw new Error('This canvas cannot encode an image, so the page cannot be copied or rebuilt');
  }
  const blob = await rendered.canvas.toBlob('image/jpeg', quality);
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * The recognizer works in display space (what the sheet looks like); pdf-lib
 * draws in unrotated PDF user space. pdf.js's viewport owns that conversion,
 * including `/Rotate`, the CropBox origin and any offset.
 */
function displayToPdfConverter(viewport: {
  height: number;
  convertToPdfPoint(x: number, y: number): number[];
}): OcrPlacementConverter {
  const [originX, originY] = viewport.convertToPdfPoint(0, viewport.height);
  const [unitX, unitY] = viewport.convertToPdfPoint(1, viewport.height);
  const rotationDeg = (Math.atan2(unitY! - originY!, unitX! - originX!) * 180) / Math.PI;
  return (placement) => {
    const [x, y] = viewport.convertToPdfPoint(placement.x, viewport.height - placement.y);
    return { x: x!, y: y!, rotationDeg };
  };
}

interface TransformChain {
  list: import('./preprocess.js').OcrPreprocessTransform[];
  /** Pixel size of the raster before any preprocessing. */
  sourceWidth: number;
  sourceHeight: number;
}

/** Outermost transform last: recognized -> preprocessed -> source. */
function transformChain(
  orientationTransform: import('./preprocess.js').OcrPreprocessTransform | null,
  preprocessTransform: import('./preprocess.js').OcrPreprocessTransform,
): TransformChain {
  const list = orientationTransform
    ? [orientationTransform, preprocessTransform]
    : [preprocessTransform];
  return {
    list,
    sourceWidth: preprocessTransform.srcWidth,
    sourceHeight: preprocessTransform.srcHeight,
  };
}

function meanConfidence(page: OcrPage, filter: (text: string) => string = sanitizeOcrText): number {
  let sum = 0;
  let count = 0;
  for (const line of page.lines) {
    for (const word of line.words) {
      if (filter(word.text).length === 0) continue;
      sum += word.confidence;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Re-opens the serialized document and checks the claim the UI makes.
 *
 * Page count must survive the rebuild, and a recognized page whose placements
 * were non-empty must still expose text after a fresh parse. This runs on the
 * bytes the user will download, not on the in-memory document, so a bad
 * serializer cannot pass. Pages that were already searchable are copied, not
 * recognized, and are covered by the page-count check only.
 */
async function verifyOcrOutput(
  bytes: Uint8Array,
  expectedPages: number,
  placementsByPage: ReadonlyMap<number, number>,
): Promise<void> {
  const check = await loadPdfForRender(bytes);
  try {
    if (check.doc.numPages !== expectedPages) {
      throw new Error(
        `The rebuilt document has ${check.doc.numPages} pages; expected ${expectedPages}.`,
      );
    }

    for (const [pageNumber, placementCount] of placementsByPage) {
      if (placementCount === 0) continue;
      const page = await check.doc.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        let characters = 0;
        for (const item of content.items) {
          if (!('str' in item) || typeof item.str !== 'string') continue;
          for (const character of item.str) {
            if (!/\s/.test(character)) characters += 1;
          }
        }
        if (characters === 0) {
          throw new Error(
            `Page ${pageNumber} was recognized but its invisible text layer did not survive the rebuild.`,
          );
        }
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await check.destroy();
  }
}

/**
 * A page "already has text" when it carries a real paragraph, not a lone page
 * number or a confidentiality stamp. Such pages are copied untouched, which
 * preserves their original fonts and search quality instead of replacing them
 * with a raster and an approximation.
 */
export async function pageHasTextLayer(page: PDFPageProxy): Promise<boolean> {
  try {
    const content = await page.getTextContent();
    let count = 0;
    for (const item of content.items) {
      if (!('str' in item) || typeof item.str !== 'string') continue;
      for (const char of item.str) {
        if (!/\s/.test(char)) count += 1;
        if (count >= OCR_LIMITS.minTextLayerChars) return true;
      }
    }
    return false;
  } catch {
    // Unreadable text content is not a text layer; the page is recognized.
    return false;
  }
}

/** Engine statuses are internal strings; only a few deserve user-facing copy. */
function phaseFor(status: string, pageNumber: number, total: number): string {
  if (/recogniz/i.test(status)) return `Reading page ${pageNumber} of ${total}`;
  if (/download|fetch|load|initializ|core|traineddata/i.test(status)) {
    return 'Preparing the OCR engine (first run downloads the language model)';
  }
  return `Reading page ${pageNumber} of ${total}`;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}
