/**
 * Batch conversion runner (lazy).
 *
 * One file, one output. The queue and the UI own status and concurrency; this
 * module only knows how to turn one file with one target into bytes. Every
 * engine-heavy import is dynamic, so opening the batch page does not load the
 * Word, PowerPoint, XLSX or PDF workers.
 */

import {
  timeoutForPageCount,
  type JobProgress,
  type PageImagesOutput,
  type TextJobOutput,
} from '@pdfshush/pdf-core';
import { jobPool } from '@/lib/job-pool';
import { pdfNameFor } from './docx-guard';
import type { BatchTarget } from './batch-plan';

export interface BatchConversion {
  data: Uint8Array;
  fileName: string;
  mime: string;
}

export interface ConvertBatchOptions {
  signal?: AbortSignal;
  onProgress?: (progress: JobProgress) => void;
  /** A laid-out DOM host for .docx rendering; unused by PDF targets. */
  docxContainer?: HTMLElement;
}

export async function convertBatchFile(
  file: File,
  target: BatchTarget,
  options: ConvertBatchOptions = {},
): Promise<BatchConversion> {
  const { signal, onProgress } = options;
  const data = new Uint8Array(await file.arrayBuffer());
  const input = {
    name: file.name,
    type: file.type || (target.input === 'pdf' ? 'application/pdf' : ''),
    data,
  };

  if (target.id === 'word-to-pdf') {
    if (!options.docxContainer) throw new Error('The Word preview surface is missing.');
    const { renderDocxToPages } = await import('./docx-render');
    const rendered = await renderDocxToPages(file, options.docxContainer, {
      ...(signal ? { signal } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
    const packed = await jobPool.run<PageImagesOutput>(
      'page-images-to-pdf',
      rendered.images,
      { pages: rendered.pages, title: file.name.replace(/\.docx$/i, '') },
      {
        timeoutMs: timeoutForPageCount(rendered.pageCount),
        ...(signal ? { signal } : {}),
        ...(onProgress ? { onProgress } : {}),
      },
    );
    return { data: new Uint8Array(packed.data), fileName: pdfNameFor(file.name), mime: target.mime };
  }

  if (target.id === 'pdf-to-text') {
    const result = await jobPool.run<TextJobOutput>('pdf-to-text', [input], undefined, {
      timeoutMs: timeoutForPageCount(500),
      ...(signal ? { signal } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
    return {
      data: new Uint8Array(result.data),
      fileName: result.fileName,
      mime: target.mime,
    };
  }

  if (target.id === 'pdf-to-word') {
    const { convertPdfToWord } = await import('./pdf-to-word');
    const result = await convertPdfToWord(input, {
      ...(signal ? { signal } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
    return { data: result.data, fileName: result.fileName, mime: target.mime };
  }

  if (target.id === 'pdf-to-ppt') {
    const { convertPdfToPpt } = await import('./pdf-to-ppt');
    const result = await convertPdfToPpt(input, {
      ...(signal ? { signal } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
    return { data: result.data, fileName: result.fileName, mime: target.mime };
  }

  if (target.id === 'pdf-to-excel') {
    const { convertPdfToExcel } = await import('./pdf-to-excel');
    const result = await convertPdfToExcel(input, {
      ...(signal ? { signal } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
    if (!result.data) {
      throw new Error('No table was detected in this PDF, so no spreadsheet was produced.');
    }
    return { data: result.data, fileName: result.fileName, mime: target.mime };
  }

  throw new Error(`Unsupported batch target: ${target.id}`);
}

/** Packs successful outputs. Level 0: PDFs and Office files are already compressed. */
export async function zipBatchOutputs(
  outputs: readonly { fileName: string; data: Uint8Array }[],
): Promise<Uint8Array> {
  if (outputs.length === 0) throw new Error('There is nothing to pack yet.');
  const { zipSync } = await import('fflate');
  const files: Record<string, Uint8Array> = {};
  for (const output of outputs) files[output.fileName] = output.data;
  return zipSync(files, { level: 0 });
}
