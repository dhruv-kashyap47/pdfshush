/**
 * OCR contracts.
 *
 * The engine is injected by the host rather than imported here: pdf-core runs
 * in the browser worker, on the server and in Node tests, and only the browser
 * has a Tesseract build with the WebAssembly and language assets it needs.
 * Keeping the contract in the engine means the job, the layout code and the
 * UI all agree on one shape regardless of who implements recognition.
 *
 * The engine is handed *pixels*, not an encoded image. Preprocessing lives in
 * this package (`preprocess.ts`) so the exact code that ships is the code the
 * Node benchmark scores. Encoding a page to JPEG for the recognizer also threw
 * away the fine edge detail that recognition depends on; there is no reason to
 * compress a buffer that never leaves memory.
 *
 * Coordinates are image pixels throughout this module. Conversion to PDF
 * points happens once, in `layout.ts`, so a future engine that reports a
 * different pixel origin can be adapted at the boundary instead of leaking
 * into the text layer.
 */

export type { OcrImageData } from './preprocess.js';

/** Axis-aligned box in image pixels, origin at the image's top-left. */
export interface OcrBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrWord {
  text: string;
  /** Engine confidence 0..100. */
  confidence: number;
  box: OcrBox;
}

export interface OcrLine {
  text: string;
  confidence: number;
  box: OcrBox;
  /**
   * Baseline segment reported by Tesseract, when available. The midpoint is a
   * better vertical anchor than the box bottom: descenders make the box bottom
   * sit below the baseline by a font-dependent amount.
   */
  baseline?: OcrBox;
  words: OcrWord[];
}

export interface OcrPage {
  lines: OcrLine[];
  /** Page-level confidence 0..100. */
  confidence: number;
}

export interface OcrEngineProgress {
  /** Engine status, e.g. "recognizing text" or "loading language traineddata". */
  status: string;
  /** 0..1 for the current recognition pass when the engine exposes it. */
  ratio?: number;
}

export interface OcrRecognizeOptions {
  signal?: AbortSignal;
  onProgress?: (progress: OcrEngineProgress) => void;
  /**
   * Effective resolution of the bitmap in dots per inch.
   *
   * Tesseract guesses this from stroke statistics when it is not told, and the
   * guess can be wildly wrong (it reported 759 for a 205 dpi page in testing),
   * which feeds its layout analysis the wrong scale. The pipeline knows the
   * true value from the render, so it passes it.
   */
  dpi?: number;
}

/**
 * One recognizer instance. The job creates it lazily (a document that already
 * has text never pays for the engine) and terminates it in a `finally`.
 */
export interface OcrEngine {
  recognize(image: import('./preprocess.js').OcrImageData, options?: OcrRecognizeOptions): Promise<OcrPage>;
  terminate(): Promise<void>;
}

export interface OcrEngineConfig {
  /**
   * Tesseract language code (`eng`, `deu`, `rus`, ...). One language per run:
   * combining codes makes recognition both slower and less accurate, so the
   * document's primary language is the right choice.
   */
  language?: string;
}

export type OcrEngineFactory = (config?: OcrEngineConfig) => Promise<OcrEngine> | OcrEngine;

/** Thrown when the host did not configure an OCR implementation. */
export class OcrUnavailableError extends Error {
  constructor(
    message = 'OCR is not available in this build. Open pdfshush in a browser to use it.',
  ) {
    super(message);
    this.name = 'OcrUnavailableError';
  }
}
