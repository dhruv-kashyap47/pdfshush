/**
 * Tesseract adapter for the OCR contract.
 *
 * This is the only file that imports a recognizer. `pdf-core` owns the
 * pipeline (render, preprocess, place, rebuild) and takes an `OcrEngine` from
 * the host, so the engine can stay browser-only without leaking a WebAssembly
 * dependency into the server or the Node test suite.
 *
 * Two things here are worth knowing before changing them:
 *
 * 1. **The recognizer is given pixels, not a JPEG.** Encoding a page to JPEG
 *    before recognition adds ringing around every glyph edge, which is exactly
 *    the detail the recognizer uses to separate `rn` from `m`. The buffer never
 *    leaves memory, so there is nothing to gain by compressing it.
 *
 * 2. **Page segmentation mode is set explicitly.** tesseract.js defaults to
 *    `SINGLE_BLOCK`, which cannot follow a two-column page, drops ruled tables
 *    and cannot turn a sideways scan. `AUTO` is the correct mode for a whole
 *    document page, and the benchmark in `tests/ocr` is what proved it.
 *
 * Everything fetched is same-origin: the worker script, the recognizer core,
 * and the language data all ship with the app. Tesseract caches the
 * decompressed language data in IndexedDB, so a language is paid for once per
 * origin, and the service worker keeps the gzip copy for offline use.
 */

import { OEM, PSM, createWorker, type Worker } from 'tesseract.js';
import type {
  OcrEngine,
  OcrEngineConfig,
  OcrEngineProgress,
  OcrImageData,
  OcrLine,
  OcrPage,
  OcrRecognizeOptions,
  OcrWord,
} from '@pdfshush/pdf-core';
import tesseractWorkerUrl from 'tesseract.js/dist/worker.min.js?url';
import tesseractCoreSimdUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';

/** Tesseract wants absolute URLs; the app may be deployed under a sub-path. */
function absolute(path: string): string {
  const base = typeof self !== 'undefined' && self.location ? self.location.origin : undefined;
  return new URL(path, base).toString();
}

/** Same-origin directory Tesseract appends `/<lang>.traineddata.gz` to. */
const LANG_PATH = absolute(`${import.meta.env.BASE_URL}tessdata`).replace(/\/$/, '');

interface TesseractBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * A fresh recognizer. `terminate()` is called in a `finally` by the job, and
 * also on abort: recognition is synchronous inside Tesseract's worker, so
 * killing the worker is the only way to stop it.
 */
export class TesseractOcrEngine implements OcrEngine {
  private worker: Worker | null = null;
  private creating: Promise<Worker> | null = null;
  private terminated = false;
  private onProgress: ((progress: OcrEngineProgress) => void) | undefined;
  /** Last DPI written to the worker, so a multi-page run sets it once. */
  private appliedDpi: number | null = null;

  constructor(private readonly language: string = 'eng') {}

  private async ensureWorker(): Promise<Worker> {
    if (this.worker) return this.worker;
    if (this.creating) return this.creating;

    this.creating = createWorker(this.language, OEM.LSTM_ONLY, {
      workerPath: absolute(tesseractWorkerUrl),
      corePath: absolute(tesseractCoreSimdUrl),
      // `langPath` is a directory; Tesseract appends `/<lang>.traineddata.gz`.
      // gzip stays true because the asset is shipped compressed.
      langPath: LANG_PATH,
      gzip: true,
      // The blob-worker path would work, but a direct URL keeps the nested
      // worker same-origin and avoids a second CSP surface.
      workerBlobURL: false,
      logger: (message) => {
        if (!this.onProgress) return;
        const progress: OcrEngineProgress = { status: message.status };
        if (/recogniz/i.test(message.status) && typeof message.progress === 'number') {
          progress.ratio = message.progress;
        }
        this.onProgress(progress);
      },
    })
      .then(async (worker) => {
        // tesseract.js v7 ships `SINGLE_BLOCK` as its default. A whole page is
        // not a single block: AUTO is what lets it find columns, tables and a
        // rotated page.
        await worker.setParameters({
          tessedit_pageseg_mode: PSM.AUTO,
          preserve_interword_spaces: '1',
        });
        // An abort while the engine was downloading still has to release the
        // worker: it was created after `terminate()` had already run.
        if (this.terminated) {
          await worker.terminate().catch(() => undefined);
          throw abortError();
        }
        this.worker = worker;
        return worker;
      })
      .finally(() => {
        this.creating = null;
      });

    return this.creating;
  }

  async recognize(image: OcrImageData, options: OcrRecognizeOptions = {}): Promise<OcrPage> {
    if (options.signal?.aborted) throw abortError();

    this.onProgress = options.onProgress;
    const work = (async () => {
      const worker = await this.ensureWorker();
      if (options.dpi !== undefined && Number.isFinite(options.dpi) && options.dpi > 0) {
        const rounded = Math.round(options.dpi);
        if (this.appliedDpi !== rounded) {
          await worker.setParameters({ user_defined_dpi: String(rounded) });
          this.appliedDpi = rounded;
        }
      }
      const blob = await encodePng(image);
      // v7 defaults `blocks` to false; word boxes live only in the block tree.
      const { data } = await worker.recognize(blob, {}, { blocks: true });
      return toOcrPage(data);
    })();

    // A rejected `work` must not become an unhandled rejection when the abort
    // branch wins the race below.
    const settled = work.finally(() => {
      this.onProgress = undefined;
    });
    settled.catch(() => undefined);

    const signal = options.signal;
    if (!signal) return settled;

    return new Promise<OcrPage>((resolve, reject) => {
      const onAbort = () => {
        void this.terminate();
        reject(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      settled.then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', onAbort);
      });
    });
  }

  async terminate(): Promise<void> {
    if (this.terminated) return;
    this.terminated = true;
    const worker = this.worker;
    this.worker = null;
    if (worker) await worker.terminate().catch(() => undefined);
  }
}

/** Admits one recognizer; the job owns it and terminates it when finished. */
export async function createTesseractOcrEngine(config: OcrEngineConfig = {}): Promise<OcrEngine> {
  return new TesseractOcrEngine(config.language ?? 'eng');
}

/**
 * RGBA -> PNG.
 *
 * Lossless matters here: the pixels were produced by a preprocessing pass that
 * deliberately sharpened stroke edges, and a lossy re-encode would undo it.
 * PNG is fast for bilevel-ish page content and the buffer never hits disk.
 */
async function encodePng(image: OcrImageData): Promise<Blob> {
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Could not acquire a 2D context to prepare the page for OCR');
  // A fresh buffer keeps the ImageData constructor's ArrayBuffer requirement
  // satisfied regardless of how the caller allocated the pixels.
  const pixels = new Uint8ClampedArray(image.width * image.height * 4);
  pixels.set(image.data.subarray(0, pixels.length));
  context.putImageData(new ImageData(pixels, image.width, image.height), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

/**
 * Tesseract's block tree -> the engine-neutral page shape.
 *
 * Reading order is Tesseract's own (blocks, paragraphs, lines, words). Words
 * with no text are dropped here rather than in the layout code, because a
 * boxless empty word would otherwise create a placement with no width.
 */
function toOcrPage(data: {
  blocks: readonly {
    paragraphs: readonly {
      lines: readonly {
        text: string;
        confidence: number;
        bbox: TesseractBox;
        baseline?: TesseractBox;
        words: readonly { text: string; confidence: number; bbox: TesseractBox }[];
      }[];
    }[];
  }[] | null;
  confidence: number;
}): OcrPage {
  const lines: OcrLine[] = [];

  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        const words: OcrWord[] = line.words
          .filter((word) => word.text.trim().length > 0)
          .map((word) => ({
            text: word.text,
            confidence: word.confidence,
            box: toBox(word.bbox),
          }));
        if (words.length === 0) continue;

        lines.push({
          text: line.text,
          confidence: line.confidence,
          box: toBox(line.bbox),
          ...(line.baseline ? { baseline: toBox(line.baseline) } : {}),
          words,
        });
      }
    }
  }

  return { lines, confidence: data.confidence };
}

function toBox(box: TesseractBox): { x0: number; y0: number; x1: number; y1: number } {
  return { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 };
}

function abortError(): Error {
  try {
    return new DOMException('The OCR job was cancelled', 'AbortError');
  } catch {
    const error = new Error('The OCR job was cancelled');
    error.name = 'AbortError';
    return error;
  }
}
