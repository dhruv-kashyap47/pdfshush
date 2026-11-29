/**
 * OCR runtime injection.
 *
 * The engine is configured by the host worker exactly once, the same way
 * pdf.js and PDFium are. Nothing here imports Tesseract, so a Node build or the
 * main-thread bundle can import these helpers without carrying a recognizer.
 */

import { OcrUnavailableError, type OcrEngine, type OcrEngineConfig, type OcrEngineFactory } from './types.js';

/**
 * Supplies the bytes of a Unicode face for the invisible text layer.
 *
 * Host-provided rather than imported for the same reason the engine is: the
 * bytes are a static asset, and pdf-core does not know whether it is running in
 * a worker, in Node, or in a test. Returning `null` means "not available", and
 * the layer falls back to a standard font.
 */
export type OcrUnicodeFontLoader = () => Promise<Uint8Array | null>;

let factory: OcrEngineFactory | null = null;
let unicodeFontLoader: OcrUnicodeFontLoader | null = null;

export interface OcrRuntimeConfig {
  /** `null` disables OCR for this environment. */
  createEngine: OcrEngineFactory | null;
  /** Optional: enables the embedded Unicode text layer. */
  loadUnicodeFont?: OcrUnicodeFontLoader | null;
}

export function configureOcrRuntime(next: OcrRuntimeConfig): void {
  factory = next.createEngine;
  unicodeFontLoader = next.loadUnicodeFont ?? null;
}

export function hasOcrRuntime(): boolean {
  return factory !== null;
}

/**
 * Creates one recognizer. Callers own its lifetime and must `terminate()` it;
 * a job creates it lazily so a document that already has a text layer never
 * downloads the engine data.
 */
export async function createOcrEngine(config: OcrEngineConfig = {}): Promise<OcrEngine> {
  if (factory === null) throw new OcrUnavailableError();
  return factory(config);
}

/** Bytes of the Unicode text-layer face, or null when the host has none. */
export async function loadUnicodeOcrFont(): Promise<Uint8Array | null> {
  if (unicodeFontLoader === null) return null;
  return unicodeFontLoader();
}
