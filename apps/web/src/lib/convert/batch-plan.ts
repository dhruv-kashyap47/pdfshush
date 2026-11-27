/**
 * Batch conversion plan (pure).
 *
 * Only conversions that are live and client-side are listed. Each file produces
 * exactly one output, which is what makes a ZIP useful; PDF to JPG is excluded
 * because one PDF becomes many images. The concurrency helper takes no React so
 * the limit and the per-file failure isolation are testable in Node.
 */

import { MB } from '@pdfshush/pdf-core';
import { docxFileIssue, WORD_TO_PDF_LIMITS } from './docx-guard';

export type BatchTargetId =
  | 'pdf-to-word'
  | 'pdf-to-excel'
  | 'pdf-to-ppt'
  | 'pdf-to-text'
  | 'word-to-pdf';

export interface BatchTarget {
  id: BatchTargetId;
  label: string;
  short: string;
  description: string;
  input: 'pdf' | 'docx';
  accept: string;
  outputExtension: string;
  mime: string;
  /** A single DOCX layout shares one DOM host, so it runs one at a time. */
  concurrency: number;
}

export const BATCH_TARGETS: readonly BatchTarget[] = [
  {
    id: 'pdf-to-word',
    label: 'PDF → Word (.docx)',
    short: 'Word',
    description: 'Text, headings, lists and inline images. Scanned pages are flagged.',
    input: 'pdf',
    accept: '.pdf,application/pdf',
    outputExtension: '.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    concurrency: 2,
  },
  {
    id: 'pdf-to-excel',
    label: 'PDF → Excel (.xlsx)',
    short: 'Excel',
    description: 'One sheet per detected table. A file with no table is reported, not faked.',
    input: 'pdf',
    accept: '.pdf,application/pdf',
    outputExtension: '.xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    concurrency: 2,
  },
  {
    id: 'pdf-to-ppt',
    label: 'PDF → PowerPoint (.pptx)',
    short: 'PowerPoint',
    description: 'One image per slide. The slides are pictures, not editable text.',
    input: 'pdf',
    accept: '.pdf,application/pdf',
    outputExtension: '.pptx',
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    concurrency: 2,
  },
  {
    id: 'pdf-to-text',
    label: 'PDF → Text (.txt)',
    short: 'Text',
    description: 'Plain text in reading order. Scanned pages come back empty.',
    input: 'pdf',
    accept: '.pdf,application/pdf',
    outputExtension: '.txt',
    mime: 'text/plain',
    concurrency: 3,
  },
  {
    id: 'word-to-pdf',
    label: 'Word (.docx) → PDF',
    short: 'PDF',
    description: 'Word-shaped page breaks. Text is an image unless you use the single-file OCR option.',
    input: 'docx',
    accept: '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    outputExtension: '.pdf',
    mime: 'application/pdf',
    concurrency: 1,
  },
];

export const BATCH_LIMITS = {
  maxFiles: 20,
  pdfMaxBytes: 100 * MB,
  docxMaxBytes: WORD_TO_PDF_LIMITS.maxFileBytes,
} as const;

export function targetFor(id: BatchTargetId): BatchTarget {
  const target = BATCH_TARGETS.find((entry) => entry.id === id);
  if (!target) throw new Error(`Unknown batch target: ${id}`);
  return target;
}

export function acceptsForTarget(file: File, target: BatchTarget): boolean {
  const name = file.name.toLowerCase();
  return target.input === 'docx' ? name.endsWith('.docx') : name.endsWith('.pdf');
}

/** A user-facing refusal, or undefined when the file can enter the queue. */
export function batchFileIssue(file: File, target: BatchTarget): string | undefined {
  if (!acceptsForTarget(file, target)) {
    return target.input === 'docx'
      ? 'This batch converts .docx files. Switch to a PDF target for PDFs.'
      : 'This batch converts PDFs. Switch to Word → PDF for .docx files.';
  }
  if (file.size <= 0) return `${file.name} is empty.`;
  if (target.input === 'docx') {
    return docxFileIssue({ name: file.name, size: file.size });
  }
  if (file.size > BATCH_LIMITS.pdfMaxBytes) {
    return `${file.name} is over the 100 MB per-file limit.`;
  }
  return undefined;
}

export function batchOutputName(
  inputName: string,
  target: BatchTarget,
  used: Set<string>,
): string {
  const stem =
    inputName
      .replace(/\.(pdf|docx)$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .trim() || 'document';
  let candidate = `${stem}${target.outputExtension}`;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${stem} (${suffix})${target.outputExtension}`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Runs `worker` over `items` with at most `limit` in flight and waits for every
 * item. Worker errors are the worker's problem: a failed file must not stop the
 * rest of the queue.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const width = Math.max(1, Math.min(items.length || 1, Math.floor(limit) || 1));

  const lane = async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      await worker(items[index]!, index);
    }
  };

  await Promise.all(Array.from({ length: width }, () => lane()));
}
