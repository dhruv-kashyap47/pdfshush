/**
 * PDF -> Excel (lazy chunk).
 *
 * Detection happens in the worker (`text-runs` with layouts); this module turns
 * the grid models into sheet plans and writes a small XLSX. The result carries
 * the tables themselves so the UI can show a preview and a confidence label
 * before the download button.
 */

import type { JobInputFile, JobProgress, PageLayout, TextRunsOutput } from '@pdfshush/pdf-core';
import { jobPool } from '@/lib/job-pool';
import {
  PDF_TO_EXCEL_LIMITS,
  confidenceLabel,
  sheetPlanFor,
  tablesFromLayouts,
  xlsxNameFor,
  type DetectedTable,
  type SheetPlan,
} from './pdf-to-excel-plan';
import { writeXlsx } from './xlsx-writer';

export interface PdfToExcelOptions {
  signal?: AbortSignal;
  onProgress?: (progress: JobProgress) => void;
}

export interface PdfToExcelResult {
  /** Null when no table was detected; the UI shows the empty state instead. */
  data: Uint8Array | null;
  fileName: string;
  pageCount: number;
  tables: DetectedTable[];
  sheets: SheetPlan[];
  confidence: number;
  confidenceLabel: ReturnType<typeof confidenceLabel>;
  warnings: string[];
}

function uniqueSheetName(name: string, used: Set<string>): string {
  let candidate = name;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const tail = ` (${suffix})`;
    candidate = `${name.slice(0, 31 - tail.length)}${tail}`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export async function convertPdfToExcel(
  file: JobInputFile,
  options: PdfToExcelOptions = {},
): Promise<PdfToExcelResult> {
  const { signal, onProgress } = options;
  onProgress?.({ phase: 'Finding tables', ratio: 0.04 });

  const text = await jobPool.run<TextRunsOutput>(
    'text-runs',
    [{ ...file, data: new Uint8Array(file.data) }],
    { includeLayout: true, autoOcr: true },
    { timeoutMs: 5 * 60_000, ...(signal ? { signal } : {}), ...(onProgress ? { onProgress } : {}) },
  );
  const layouts: PageLayout[] = text.layouts ?? [];
  if (layouts.length === 0) throw new Error('No pages could be read from this PDF.');
  if (layouts.length > PDF_TO_EXCEL_LIMITS.maxPages) {
    throw new Error(
      `This PDF has ${layouts.length} pages; PDF to Excel handles ${PDF_TO_EXCEL_LIMITS.maxPages}. Split it first.`,
    );
  }

  onProgress?.({ phase: 'Clustering rows and columns', ratio: 0.55 });
  const tables = tablesFromLayouts(layouts);
  const warnings: string[] = [];
  if (text.ocr?.capped) {
    warnings.push(
      'More than 25 pages had no text layer. Run OCR first, then convert, so the automatic pass cannot stall the tab.',
    );
  } else if (text.ocr && text.ocr.pages.length > 0) {
    warnings.push(
      `Page${text.ocr.pages.length === 1 ? '' : 's'} ${text.ocr.pages.join(', ')} had no text layer; OCR added one automatically at ${Math.round(text.ocr.averageConfidence)}% confidence. Check those cells.`,
    );
  }

  if (tables.length === 0) {
    warnings.push(
      'No table was detected. This can happen with whitespace-only columns or a scan. PDF to Text gives you the words in reading order without pretending they are cells.',
    );
    onProgress?.({ phase: 'Done', ratio: 1 });
    return {
      data: null,
      fileName: xlsxNameFor(file.name),
      pageCount: layouts.length,
      tables: [],
      sheets: [],
      confidence: 0,
      confidenceLabel: confidenceLabel(0),
      warnings,
    };
  }

  const used = new Set<string>();
  const sheets = tables.map((table, index) => {
    const plan = sheetPlanFor(table, index);
    return { ...plan, name: uniqueSheetName(plan.name, used) };
  });

  if (tables.some((table) => table.rescuedHeader)) {
    warnings.push(
      'A merged header above a ruled table was recovered from the text geometry. Check a merged title cell against the original.',
    );
  }
  const minimumConfidence = Math.min(...tables.map((table) => table.confidence));
  if (minimumConfidence < PDF_TO_EXCEL_LIMITS.confidenceWarnBelow) {
    warnings.push(
      'Table structure confidence is low. Numbers are only converted when the whole cell parses safely, but check the preview before you rely on the file.',
    );
  }
  if (tables.some((table) => table.rows.some((row) => row.some((cell) => /^[$€£₹]/.test(cell.text))))) {
    warnings.push(
      'Currency cells are kept as text on purpose: dropping the symbol would silently change the meaning.',
    );
  }

  onProgress?.({ phase: 'Writing the spreadsheet', ratio: 0.9 });
  const data = writeXlsx(sheets);
  onProgress?.({ phase: 'Done', ratio: 1 });

  return {
    data,
    fileName: xlsxNameFor(file.name),
    pageCount: layouts.length,
    tables,
    sheets,
    confidence: minimumConfidence,
    confidenceLabel: confidenceLabel(minimumConfidence),
    warnings,
  };
}
