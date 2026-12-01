/**
 * Read page text -- display-space text runs for the editor's click-to-edit.
 *
 * Runs as its own (read-only) job so the editor can fetch the active page's
 * text without touching the source document's bytes again.
 */

import type { JobDefinition } from '../job.js';
import { extractTextRunsDetailed, type TextRun } from '../render/textRuns.js';
import { extractTextRunsAndLayouts } from '../render/textLayout.js';
import type { LayoutBuildOptions } from '../document/group.js';
import type { PageLayout } from '../document/types.js';
import { probePageCount } from '../ops/pages.js';
import { OCR_LIMITS } from '../limits.js';
import { addOcrTextLayer } from '../ocr/textLayer.js';
import { inspectDocumentCapabilities } from '../textedit/capabilities.js';
import { loadPdfiumModule } from '../textedit/runtime.js';
import type { PageTextCapability } from '../textedit/types.js';
import { totalInputBytes } from './helpers.js';

/** Converters OCR a scan automatically; past this many pages they ask instead. */
const AUTO_OCR_MAX_PAGES = 25;

/** Type alias (not interface) for the implicit index signature constraint. */
export type TextRunsOptions = {
  /** Zero-based page indexes. Empty or missing means every page. */
  pageIndexes?: number[];
  /**
   * Also return the structured page layouts (words/lines/paragraphs/blocks).
   * One pdf.js load produces both, so opting in does not re-parse the file.
   */
  includeLayout?: boolean;
  /** Also inspect PDFium text objects/fonts/render modes for editing capability. */
  includeCapabilities?: boolean;
  /** C-11: sample each page's ink colour (one bounded render per page). */
  includeColors?: boolean;
  /**
   * With no explicit `pageIndexes`, read at most this many leading pages.
   * Used by the AI tools so a 1,000-page file does not cost 1,000 page reads.
   * `pageCount`/`pageSizes` in the result still describe the real document.
   */
  maxPages?: number;
  /**
   * Return the true document page count and display-space sizes for the pages
   * that were extracted. Lets the AI layer avoid a second `inspect` parse.
   */
  includePageInfo?: boolean;
  /**
   * Read the PDF's own font names so bold/italic survive into the layout.
   * One extra parse; export paths enable it, the editor does not.
   */
  resolveFonts?: boolean;
  /**
   * Add a text layer to pages that have none before returning layouts. The
   * converters enable this so a scan converts instead of coming back empty.
   */
  autoOcr?: boolean;
  /** Overrides for the layout heuristics; mainly for diagnostics and tests. */
  layout?: LayoutBuildOptions;
};

export interface TextRunsInput {
  files: { name: string; type?: string; data: Uint8Array; password?: string }[];
  options?: TextRunsOptions;
}

export interface TextRunsOutput {
  /** One run list per requested page, in request order. */
  runs: TextRun[][];
  /** Present when `options.includeLayout` was true, aligned with `runs`. */
  layouts?: PageLayout[];
  /** Present when `options.includeCapabilities` was true, aligned with `runs`. */
  capabilities?: PageTextCapability[];
  /** Set when capability inspection was requested but PDFium was unavailable/failed. */
  capabilityWarning?: string;
  /** True document page count, independent of `maxPages`. */
  pageCount?: number;
  /** Present when `includePageInfo` was true, aligned with `runs`. */
  pageSizes?: { width: number; height: number }[];
  /** Present when `autoOcr` ran (or was refused) on scanned pages. */
  ocr?: {
    /** 1-based pages that received a new text layer. */
    pages: number[];
    averageConfidence: number;
    skippedPages: number;
    /** True when there were too many scanned pages to OCR in one job. */
    capped?: boolean;
  };
}

export const textRunsJob: JobDefinition<TextRunsInput, TextRunsOutput> = {
  slug: 'text-runs',
  label: 'Read page text',

  validate(input) {
    if (input.files.length !== 1) {
      return { ok: false, issues: [{ message: 'Choose exactly one PDF' }] };
    }
    const maxPages = input.options?.maxPages;
    if (maxPages !== undefined && (!Number.isInteger(maxPages) || maxPages < 1)) {
      return { ok: false, issues: [{ message: 'maxPages must be a positive integer' }] };
    }
    return { ok: true };
  },

  estimate(input) {
    return { memoryBytes: totalInputBytes(input) };
  },

  async run(input, ctx) {
    const file = input.files[0]!;
    const pageIndexes = input.options?.pageIndexes ?? [];
    const includePageInfo = input.options?.includePageInfo === true;
    let runs: TextRun[][];
    let layouts: PageLayout[] | undefined;
    let pageCount: number | undefined;
    let pageSizes: { width: number; height: number }[] | undefined;
    let ocr: TextRunsOutput['ocr'];

    const extractLayouts = (data: Uint8Array) =>
      extractTextRunsAndLayouts(
        data,
        pageIndexes,
        ctx,
        file.password,
        input.options?.layout,
        { includeColors: input.options?.includeColors === true },
        input.options?.resolveFonts === true,
      );

    if (input.options?.includeLayout) {
      let result = await extractLayouts(file.data);

      if (input.options.autoOcr === true) {
        const scanned = result.layouts
          .filter(
            (layout) =>
              layout.paragraphs.reduce(
                (count, paragraph) => count + paragraph.text.replace(/\s/g, '').length,
                0,
              ) < OCR_LIMITS.minTextLayerChars,
          )
          .map((layout) => layout.index);

        if (scanned.length > 0) {
          if (scanned.length <= AUTO_OCR_MAX_PAGES) {
            try {
              const layer = await addOcrTextLayer(
                file.data,
                { pageIndexes: scanned },
                ctx,
                file.password,
              );
              // Read the document again: the text layer is what the layout model
              // needs, and it did not exist a moment ago.
              result = await extractLayouts(layer.data);
              ocr = {
                pages: layer.ocrPages,
                averageConfidence: layer.averageConfidence,
                skippedPages: layer.skippedPages.length,
              };
            } catch (error) {
              // OCR is an enhancement. If the host has no engine, the converter
              // still runs on the pages that do have text — unless the caller
              // cancelled, which must propagate.
              if (ctx.signal.aborted) throw error;
            }
          } else {
            ocr = { pages: [], averageConfidence: 0, skippedPages: 0, capped: true };
          }
        }
      }

      runs = result.runs;
      layouts = result.layouts;
      // The layout path has no page geometry of its own; only a page count is
      // cheaply available. AI callers use the runs-only path for both.
      if (includePageInfo) pageCount = await probePageCount(file.data, {
        ...(file.password !== undefined ? { password: file.password } : {}),
      });
    } else {
      const detailed = await extractTextRunsDetailed(file.data, pageIndexes, ctx, file.password, {
        ...(input.options?.maxPages !== undefined ? { maxPages: input.options.maxPages } : {}),
        includePageSize: includePageInfo,
      });
      runs = detailed.runs;
      if (includePageInfo) {
        pageCount = detailed.pageCount;
        pageSizes = detailed.pageSizes;
      }
    }

    let capabilities: PageTextCapability[] | undefined;
    let capabilityWarning: string | undefined;
    if (input.options?.includeCapabilities) {
      try {
        const module = await loadPdfiumModule();
        const inspected = inspectDocumentCapabilities(file.data, {
          module,
          pageIndexes: pageIndexes.length > 0 ? pageIndexes : undefined,
          ...(file.password ? { password: file.password } : {}),
        });
        capabilities = inspected.pages;
        if (inspected.warnings.length > 0) capabilityWarning = inspected.warnings.join(' ');
      } catch (error) {
        capabilityWarning = error instanceof Error ? error.message : String(error);
      }
    }

    return {
      runs,
      ...(layouts ? { layouts } : {}),
      ...(capabilities ? { capabilities } : {}),
      ...(capabilityWarning ? { capabilityWarning } : {}),
      ...(pageCount !== undefined ? { pageCount } : {}),
      ...(pageSizes ? { pageSizes } : {}),
      ...(ocr ? { ocr } : {}),
    };
  },
};
