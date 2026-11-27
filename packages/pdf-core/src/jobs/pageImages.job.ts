/**
 * Page images -> PDF.
 *
 * The bridge between DOM-rendered documents (Word, HTML) and this engine. The
 * browser renders each page to a JPEG because Word layout is a DOM problem, but
 * the PDF assembly stays here so pdf-lib is never imported by an app chunk.
 *
 * One image becomes one page at the exact point size the caller measured, so an
 * A4 Word page stays 595 x 842 pt rather than being re-fitted to a guessed paper.
 */

import { PDFDocument, type PDFImage } from '@cantoo/pdf-lib';
import { createProgressReporter, type JobContext, type JobDefinition } from '../job.js';
import { detectImageKind, imageLimitIssue } from '../ops/imageDocs.js';
import { applyDocumentDates } from '../ops/dates.js';

export interface PageImageSize {
  widthPt: number;
  heightPt: number;
}

/** Type alias (not interface) so it keeps an implicit index signature. */
export type PageImagesOptions = {
  /** One entry per image, in the same order. Missing entries use the image's px size. */
  pages?: PageImageSize[];
  /** JPEG quality is applied by the caller; this job never re-encodes. */
  title?: string;
};

export interface PageImagesInput {
  files: { name: string; type?: string; data: Uint8Array; password?: string }[];
  options?: PageImagesOptions;
}

export interface PageImagesOutput {
  data: ArrayBuffer;
  pageCount: number;
}

const MAX_PAGES = 300;
const MAX_PAGE_PT = 20_000;

function validSize(size: PageImageSize | undefined): PageImageSize | undefined {
  if (!size) return undefined;
  const { widthPt, heightPt } = size;
  if (!Number.isFinite(widthPt) || !Number.isFinite(heightPt)) return undefined;
  if (widthPt <= 0 || heightPt <= 0) return undefined;
  return {
    widthPt: Math.min(MAX_PAGE_PT, widthPt),
    heightPt: Math.min(MAX_PAGE_PT, heightPt),
  };
}

export const pageImagesJob: JobDefinition<PageImagesInput, PageImagesOutput> = {
  slug: 'page-images-to-pdf',
  label: 'Images to PDF pages',

  validate(input) {
    if (input.files.length === 0) {
      return { ok: false, issues: [{ message: 'No rendered pages were provided' }] };
    }
    if (input.files.length > MAX_PAGES) {
      return {
        ok: false,
        issues: [{ message: `A single run can package at most ${MAX_PAGES} pages` }],
      };
    }
    if (input.options?.pages && input.options.pages.length !== input.files.length) {
      return {
        ok: false,
        issues: [{ message: 'Page sizes must match the number of images' }],
      };
    }
    return { ok: true };
  },

  estimate(input) {
    const bytes = input.files.reduce((sum, file) => sum + file.data.byteLength, 0);
    return { memoryBytes: bytes * 2, pageCount: input.files.length };
  },

  async run(input, ctx: JobContext) {
    const out = await PDFDocument.create();
    applyDocumentDates(out, {});
    if (input.options?.title) out.setTitle(input.options.title);

    const progress = createProgressReporter(ctx);
    const pages = input.options?.pages ?? [];

    for (let index = 0; index < input.files.length; index += 1) {
      ctx.throwIfAborted();
      const file = input.files[index]!;
      const kind = detectImageKind(file.data);
      if (!kind) {
        throw new Error(`Page ${index + 1} is not a JPEG or PNG image`);
      }
      const limitIssue = imageLimitIssue(file.name, file.data, kind);
      if (limitIssue) throw new Error(limitIssue);

      let embedded: PDFImage;
      try {
        embedded = kind === 'jpeg' ? await out.embedJpg(file.data) : await out.embedPng(file.data);
      } catch {
        throw new Error(`Page ${index + 1} could not be decoded as ${kind === 'jpeg' ? 'JPEG' : 'PNG'}`);
      }

      const size = validSize(pages[index]) ?? {
        widthPt: embedded.width,
        heightPt: embedded.height,
      };
      const page = out.addPage([size.widthPt, size.heightPt]);
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width: size.widthPt,
        height: size.heightPt,
      });

      progress.step(index, input.files.length, `Packaging page ${index + 1} of ${input.files.length}`);
    }

    const bytes = await out.save({ useObjectStreams: false });
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return { data: copy.buffer, pageCount: input.files.length };
  },
};
