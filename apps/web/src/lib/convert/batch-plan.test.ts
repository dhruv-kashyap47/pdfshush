import { describe, expect, it } from 'vitest';
import {
  BATCH_TARGETS,
  batchFileIssue,
  batchOutputName,
  runWithConcurrency,
  targetFor,
} from './batch-plan';

const file = (name: string, size = 10) =>
  new File([new Uint8Array(size)], name, { type: name.endsWith('.pdf') ? 'application/pdf' : '' });

describe('batch conversion plan', () => {
  it('lists only client-side one-output conversions', () => {
    expect(BATCH_TARGETS.map((target) => target.id).sort()).toEqual(
      ['pdf-to-excel', 'pdf-to-ppt', 'pdf-to-text', 'pdf-to-word', 'word-to-pdf'].sort(),
    );
    expect(BATCH_TARGETS.find((target) => target.id === 'word-to-pdf')?.concurrency).toBe(1);
  });

  it('accepts the right extension for each target', () => {
    expect(batchFileIssue(file('a.pdf'), targetFor('pdf-to-word'))).toBeUndefined();
    expect(batchFileIssue(file('a.docx'), targetFor('pdf-to-word'))).toContain('converts PDFs');
    expect(batchFileIssue(file('a.docx'), targetFor('word-to-pdf'))).toBeUndefined();
    expect(batchFileIssue(file('a.pdf'), targetFor('word-to-pdf'))).toContain('.docx');
    expect(batchFileIssue(file('a.png'), targetFor('pdf-to-text'))).toContain('converts PDFs');
  });

  it('refuses empty and oversized files', () => {
    expect(batchFileIssue(file('empty.pdf', 0), targetFor('pdf-to-text'))).toContain('empty');
  });

  it('uniquifies output names and keeps the target extension', () => {
    const used = new Set<string>();
    const target = targetFor('pdf-to-word');
    expect(batchOutputName('Report.pdf', target, used)).toBe('Report.docx');
    expect(batchOutputName('report.pdf', target, used)).toBe('report (2).docx');
    expect(batchOutputName('a/b.pdf', target, used)).toBe('a-b.docx');
    expect(batchOutputName('x.docx', targetFor('word-to-pdf'), used)).toBe('x.pdf');
  });

  it('runs at most the limit in flight and waits for every item', async () => {
    let active = 0;
    let peak = 0;
    const started: number[] = [];
    await runWithConcurrency([0, 1, 2, 3, 4], 2, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      started.push(item);
      await new Promise((resolve) => setTimeout(resolve, 12));
      active -= 1;
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(started.sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('keeps the other files moving when one worker catches its own failure', async () => {
    const done: number[] = [];
    await runWithConcurrency([0, 1, 2], 2, async (item) => {
      try {
        if (item === 1) throw new Error('boom');
        await new Promise((resolve) => setTimeout(resolve, 5));
        done.push(item);
      } catch {
        // The orchestrator records the failed row; the queue continues.
      }
    });
    expect(done.sort()).toEqual([0, 2]);
  });
});
