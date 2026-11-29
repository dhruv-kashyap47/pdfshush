/**
 * The PDF processing worker.
 *
 * Runs pdf-core off the main thread. The main thread never touches a PDF
 * parser directly: it dispatches a job and listens for progress/result/error.
 * The pdf.js worker URL is injected by the bundler (`?url` import).
 */

import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { VerbosityLevel } from 'pdfjs-dist';
import pdfiumWasmUrl from '@embedpdf/pdfium/pdfium.wasm?url';
import {
  JobAbortedError,
  JobValidationError,
  configureOcrRuntime,
  configurePdfiumRuntime,
  configurePdfjsRuntime,
  getJob,
  serializeJobError,
  withJobLimits,
  type JobInputBase,
  type JobProgress,
} from '@pdfshush/pdf-core';
import { createTesseractOcrEngine } from './ocr-engine';

// Resolve static PDF.js assets from the Vite base path. Using only the origin
// works at `/`, but breaks when the app is deployed under a sub-path and makes
// the worker fetch the host's HTML fallback as a font.
const assetsBase =
  typeof self !== 'undefined' && self.location
    ? new URL(`${import.meta.env.BASE_URL}`, self.location.origin)
    : new URL('/', 'http://localhost');
/**
 * pdf.js cannot spawn its own nested worker from inside a dedicated worker:
 * its bootstrap dereferences `window`, which does not exist in a worker
 * global, so it deliberately falls back to parsing in-thread over a
 * `LoopbackPort` and logs "Setting up fake worker." once per document. That
 * fallback is expected and harmless here -- PDF work already runs inside this
 * off-main-thread worker -- so errors-only verbosity keeps the expected
 * fallback quiet while genuine failures still surface.
 */
const PDFJS_DOC_OPTS = { verbosity: VerbosityLevel.ERRORS };

configurePdfjsRuntime({
  workerSrc,
  ...PDFJS_DOC_OPTS,
  cMapUrl: new URL('cmaps/', assetsBase).toString(),
  cMapPacked: true,
  standardFontDataUrl: new URL('standard_fonts/', assetsBase).toString(),
});

// PDFium (in-place text editing) is a ~4.6 MB WASM binary. It is configured
// with a URL rather than imported, so the asset is fetched only when the first
// text-edit job actually needs it, never at worker startup.
configurePdfiumRuntime({ wasmUrl: pdfiumWasmUrl });

// OCR is lazy on purpose: the engine script, its core and the language data are
// fetched only when a scanned page actually needs recognition, never when this
// worker starts. The Unicode text-layer face is lazier still: it is only
// fetched when a page contains a character a standard PDF font cannot write,
// so English documents never download it.
const unicodeFontUrl = new URL(`${import.meta.env.BASE_URL}fonts/DejaVuSans.ttf`, assetsBase).toString();
let unicodeFontBytes: Promise<Uint8Array | null> | null = null;
const loadUnicodeFont = (): Promise<Uint8Array | null> => {
  unicodeFontBytes ??= fetch(unicodeFontUrl)
    .then(async (response) =>
      response.ok ? new Uint8Array(await response.arrayBuffer()) : null,
    )
    .catch(() => null);
  return unicodeFontBytes;
};

configureOcrRuntime({ createEngine: createTesseractOcrEngine, loadUnicodeFont });

interface JobRequest {
  type: 'job';
  id: number;
  slug: string;
  input: JobInputBase;
  timeoutMs?: number;
}

interface CancelRequest {
  type: 'cancel';
  id: number;
}

type Incoming = JobRequest | CancelRequest;

const inflight = new Map<number, AbortController>();

/**
 * With the DOM lib, the global `postMessage` resolves to the window overload
 * (message, targetOrigin). Narrow it to the dedicated-worker signature once.
 */
const workerScope = self as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<Incoming>) => void) | null;
};

workerScope.onmessage = (event: MessageEvent<Incoming>) => {
  const message = event.data;
  if (message.type === 'cancel') {
    inflight.get(message.id)?.abort();
    return;
  }
  void handleJob(message);
};

async function handleJob(request: JobRequest): Promise<void> {
  const external = new AbortController();
  inflight.set(request.id, external);

  try {
    const job = getJob(request.slug);

    const validation = job.validate(request.input);
    if (!validation.ok) {
      throw new JobValidationError('Invalid input', validation.issues);
    }

    const result = await withJobLimits(
      (signal) =>
        job.run(request.input, {
          signal,
          env: 'browser',
          onProgress: (progress: JobProgress) =>
            workerScope.postMessage({ type: 'progress', id: request.id, progress }),
          throwIfAborted: () => {
            if (signal.aborted) throw new JobAbortedError();
          },
        }),
      {
        env: 'browser',
        ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
        parentSignal: external.signal,
      },
    );

    workerScope.postMessage({ type: 'done', id: request.id, result }, collectTransferables(result));
  } catch (error) {
    // `serializeJobError` keeps the throw site. Without it this worker is a wall:
    // the main thread rebuilds a fresh Error and every frame underneath is lost.
    workerScope.postMessage({ type: 'error', id: request.id, error: serializeJobError(error) });
  } finally {
    inflight.delete(request.id);
  }
}

/**
 * Finds every ArrayBuffer in the result so it can be moved (not copied) to the
 * main thread. Deep-walks plain objects/arrays only -- results are ours, so
 * there are no cycles.
 */
function collectTransferables(value: unknown, depth = 0, out: ArrayBuffer[] = []): Transferable[] {
  if (depth > 8) return out;
  if (value instanceof ArrayBuffer) {
    // De-dupe: a result referencing the same buffer twice would make
    // postMessage throw DataCloneError on a duplicate transfer entry.
    if (!out.includes(value)) out.push(value);
    return out;
  }
  if (ArrayBuffer.isView(value)) {
    const buffer = value.buffer;
    if (buffer instanceof ArrayBuffer && !out.includes(buffer)) out.push(buffer);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTransferables(item, depth + 1, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectTransferables(item, depth + 1, out);
  }
  return out;
}
