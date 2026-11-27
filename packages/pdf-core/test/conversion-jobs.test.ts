/**
 * Conversion-bridge jobs (2026-11-27).
 *
 * The Word/HTML renderer produces page images in the DOM; this job packages
 * them. The output is re-opened with pdf-lib, so the test asserts the actual
 * artifact rather than trusting the writer.
 */

import { describe, expect, test } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import { pageImagesJob } from '../src/jobs/pageImages.job.js';
import { sealSignaturesJob } from '../src/jobs/sealSignatures.job.js';
import { testContext, makeFixturePdf } from './fixtures.js';
import { encodePng } from './png.js';

function png(width: number, height: number): Uint8Array {
  return encodePng(width, height, []);
}

describe('page-images-to-pdf', () => {
  test('packs one page per image at the measured point size', async () => {
    const result = await pageImagesJob.run(
      {
        files: [
          { name: 'page-1.png', data: png(4, 6) },
          { name: 'page-2.png', data: png(6, 4) },
        ],
        options: {
          pages: [
            { widthPt: 595.28, heightPt: 841.89 },
            { widthPt: 612, heightPt: 792 },
          ],
          title: 'Converted document',
        },
      },
      testContext(),
    );

    expect(result.pageCount).toBe(2);
    const opened = await PDFDocument.load(result.data);
    expect(opened.getPageCount()).toBe(2);
    const first = opened.getPage(0).getSize();
    expect(first.width).toBeCloseTo(595.28, 1);
    expect(first.height).toBeCloseTo(841.89, 1);
    const second = opened.getPage(1).getSize();
    expect(second.width).toBeCloseTo(612, 1);
    expect(second.height).toBeCloseTo(792, 1);
    expect(opened.getTitle()).toBe('Converted document');
  });

  test('falls back to the image pixel size when no page size is supplied', async () => {
    const result = await pageImagesJob.run(
      { files: [{ name: 'one.png', data: png(10, 20) }] },
      testContext(),
    );
    const opened = await PDFDocument.load(result.data);
    const size = opened.getPage(0).getSize();
    expect(size.width).toBe(10);
    expect(size.height).toBe(20);
  });

  test('refuses a non-image payload', async () => {
    await expect(
      pageImagesJob.run(
        {
          files: [
            {
              name: 'not-an-image.jpg',
              data: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
            },
          ],
        },
        testContext(),
      ),
    ).rejects.toThrow(/not a JPEG or PNG/);
  });

  test('validation catches a size/image mismatch', () => {
    const verdict = pageImagesJob.validate({
      files: [
        { name: 'a.png', data: new Uint8Array() },
        { name: 'b.png', data: new Uint8Array() },
      ],
      options: { pages: [{ widthPt: 100, heightPt: 100 }] },
    });
    expect(verdict.ok).toBe(false);
  });
});

describe('seal-signatures', () => {
  test('draws each signature and appends one audit page', async () => {
    const pdf = await makeFixturePdf({ pages: 2 });
    const signature = encodePng(20, 10, []);
    const result = await sealSignaturesJob.run(
      {
        files: [
          { name: 'contract.pdf', data: pdf },
          { name: 'ada.png', data: signature },
          { name: 'grace.png', data: signature },
        ],
        options: {
          signatures: [
            { fileIndex: 1, pageIndex: 0, x: 0.6, y: 0.8, width: 0.25, height: 0.08 },
            { fileIndex: 2, pageIndex: 1, x: 0.5, y: 0.82, width: 0.3, height: 0.08 },
          ],
          audit: {
            title: 'Consulting agreement',
            documentId: 'doc_fixture',
            originalHash: 'b'.repeat(64),
            sealedAt: Date.UTC(2026, 10, 27, 12, 0, 0),
            expiresAt: Date.UTC(2026, 11, 11, 12, 0, 0),
            signers: [
              { name: 'Ada', email: 'ada@example.test', signedAt: Date.UTC(2026, 10, 27, 11, 0, 0), ipHash: 'a'.repeat(64) },
              { name: 'Grace', signedAt: Date.UTC(2026, 10, 27, 11, 30, 0) },
            ],
            events: [
              { kind: 'created', at: Date.UTC(2026, 10, 27, 10, 0, 0) },
              { kind: 'signed', at: Date.UTC(2026, 10, 27, 11, 0, 0), ipHash: 'a'.repeat(64) },
            ],
          },
        },
      },
      testContext(),
    );

    expect(result.signatureCount).toBe(2);
    expect(result.auditPageAdded).toBe(true);
    expect(result.pageCount).toBe(3);
    const opened = await PDFDocument.load(result.data);
    expect(opened.getPageCount()).toBe(3);
    // The two-page source plus the A4 audit page.
    const audit = opened.getPage(2).getSize();
    expect(audit.width).toBeCloseTo(595.28, 1);
    expect(audit.height).toBeCloseTo(841.89, 1);
  });

  test('refuses a placement outside the page', () => {
    const verdict = sealSignaturesJob.validate({
      files: [
        { name: 'a.pdf', data: new Uint8Array() },
        { name: 'a.png', data: new Uint8Array() },
      ],
      options: {
        signatures: [{ fileIndex: 1, pageIndex: 0, x: 0.9, y: 0.9, width: 0.3, height: 0.1 }],
      },
    });
    expect(verdict.ok).toBe(false);
  });
});
