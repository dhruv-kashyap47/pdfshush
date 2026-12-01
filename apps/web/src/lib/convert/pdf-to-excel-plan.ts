/**
 * PDF -> Excel detection plan (pure).
 *
 * The reading-order engine already finds grid tables from ruling lines and
 * text geometry. This layer turns those models into a sheet grid, rescues a
 * merged header that a ruling-line detector drops, and decides which cells are
 * safe to write as numbers. Numeric coercion is conservative on purpose: a
 * number that is wrong is worse than a number stored as text.
 */

import type { PageLayout, TableModel } from '@pdfshush/pdf-core';

export const PDF_TO_EXCEL_LIMITS = {
  maxPages: 200,
  maxTables: 60,
  maxRowsPerSheet: 5000,
  maxColumns: 60,
  /** Below this structural confidence the UI asks the user to check the preview. */
  confidenceWarnBelow: 0.65,
} as const;

export interface DetectedCell {
  text: string;
  rowSpan: number;
  colSpan: number;
}

export interface CellMerge {
  startRow: number;
  startColumn: number;
  endRow: number;
  endColumn: number;
}

export interface DetectedTable {
  id: string;
  pageIndex: number;
  sheetName: string;
  confidence: number;
  rows: DetectedCell[][];
  columnCount: number;
  merges: CellMerge[];
  /** True when a header above the grid was rescued from paragraph geometry. */
  rescuedHeader: boolean;
}

export function normalizeCellText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function emptyCell(): DetectedCell {
  return { text: '', rowSpan: 1, colSpan: 1 };
}

function columnSpanFor(
  table: TableModel,
  left: number,
  right: number,
): { start: number; end: number } | null {
  const hits: number[] = [];
  const paragraphWidth = Math.max(1, right - left);
  table.columns.forEach((column, index) => {
    const overlap = Math.min(right, column.x1) - Math.max(left, column.x0);
    // Measured against the paragraph, not the column: a merged header usually
    // straddles a boundary that was inferred from the body cells, so a
    // column-width threshold would assign it to the wrong side.
    if (overlap / paragraphWidth >= 0.15) hits.push(index);
  });
  if (hits.length === 0) return null;
  return { start: Math.min(...hits), end: Math.max(...hits) };
}

/**
 * Rebuilds a grid from the engine's sparse cells, then adds a header row when
 * a merged header sits directly above the table and aligns with its columns.
 */
export function tableFromModel(layout: PageLayout, model: TableModel, ordinal: number): DetectedTable {
  const columnCount = Math.min(PDF_TO_EXCEL_LIMITS.maxColumns, Math.max(1, model.columnCount));
  const rowCount = Math.min(PDF_TO_EXCEL_LIMITS.maxRowsPerSheet, Math.max(1, model.rowCount));
  const rows: DetectedCell[][] = Array.from({ length: rowCount }, () =>
    Array.from({ length: columnCount }, emptyCell),
  );
  const merges: CellMerge[] = [];

  for (const row of model.rows) {
    if (row.index < 0 || row.index >= rowCount) continue;
    for (const cell of row.cells) {
      if (cell.column < 0 || cell.column >= columnCount) continue;
      const rowSpan = Math.max(1, Math.min(rowCount - row.index, cell.rowSpan));
      const colSpan = Math.max(1, Math.min(columnCount - cell.column, cell.colSpan));
      rows[row.index]![cell.column] = {
        text: normalizeCellText(cell.text),
        rowSpan,
        colSpan,
      };
      if (rowSpan > 1 || colSpan > 1) {
        merges.push({
          startRow: row.index,
          startColumn: cell.column,
          endRow: row.index + rowSpan - 1,
          endColumn: cell.column + colSpan - 1,
        });
      }
    }
  }

  // A merged header above a ruled grid is dropped by the ruling-line pass. It is
  // still text in the reading order, so recover it from paragraph geometry.
  //
  // Proximity is the discriminator, not weight: a merged header sits against the
  // grid (about one line gap), while an invoice's billing address is ordinary
  // body text a couple of lines above it. Treating that address as a header put
  // the whole paragraph inside the first cell.
  let rescuedHeader = false;
  const headerCells = layout.paragraphs
    .filter((paragraph) => {
      const text = normalizeCellText(paragraph.text);
      if (text.length === 0) return false;
      const bottom = paragraph.bbox.y + paragraph.bbox.height;
      const gap = model.bbox.y - bottom;
      if (gap < -2 || gap > 20) return false;
      if (paragraph.bbox.x < model.bbox.x - 6) return false;
      if (paragraph.bbox.x + paragraph.bbox.width > model.bbox.x + model.bbox.width + 6) return false;
      return columnSpanFor(model, paragraph.bbox.x, paragraph.bbox.x + paragraph.bbox.width) !== null;
    })
    .sort((a, b) => a.bbox.x - b.bbox.x);

  if (headerCells.length > 0) {
    const header = Array.from({ length: columnCount }, emptyCell);
    for (const paragraph of headerCells) {
      const span = columnSpanFor(
        model,
        paragraph.bbox.x,
        paragraph.bbox.x + paragraph.bbox.width,
      );
      if (!span) continue;
      if (header[span.start]!.text.length > 0) continue;
      const colSpan = span.end - span.start + 1;
      header[span.start] = {
        text: normalizeCellText(paragraph.text),
        rowSpan: 1,
        colSpan,
      };
      if (colSpan > 1) {
        merges.push({
          startRow: 0,
          startColumn: span.start,
          endRow: 0,
          endColumn: span.end,
        });
      }
    }
    if (header.some((cell) => cell.text.length > 0)) {
      rows.unshift(header);
      // Header merges were added at row 0; every body merge shifts down one.
      for (const merge of merges) {
        if (merge.startRow === 0 && merge.endRow === 0) continue;
        merge.startRow += 1;
        merge.endRow += 1;
      }
      rescuedHeader = true;
    }
  }

  return {
    id: `${layout.index}:${model.id}`,
    pageIndex: layout.index,
    sheetName: `Page ${layout.index + 1} table ${ordinal + 1}`,
    confidence: model.confidence,
    rows: rows.slice(0, PDF_TO_EXCEL_LIMITS.maxRowsPerSheet),
    columnCount,
    merges,
    rescuedHeader,
  };
}

/** Every table on every page, in page then vertical order. */
export function tablesFromLayouts(layouts: PageLayout[]): DetectedTable[] {
  const tables: DetectedTable[] = [];
  for (const layout of layouts) {
    const ordered = [...layout.tables].sort((a, b) => a.bbox.y - b.bbox.y);
    ordered.forEach((model, index) => {
      if (tables.length >= PDF_TO_EXCEL_LIMITS.maxTables) return;
      const table = tableFromModel(layout, model, index);
      // A table with no text at all is a ruled empty box, not data.
      if (table.rows.some((row) => row.some((cell) => cell.text.length > 0))) {
        tables.push(table);
      }
    });
  }
  return tables;
}

export type ParsedCell =
  | { kind: 'text' }
  | { kind: 'number'; value: number }
  | { kind: 'percent'; value: number };

/**
 * Conservative numeric parsing.
 *
 * Accepted: plain integers/decimals, thousands separators, a leading sign, and
 * percentages. Everything else stays text, including currency (dropping a
 * symbol silently would change the meaning), leading-zero IDs, dates and any
 * string with internal spaces.
 */
export function parseNumericCell(raw: string): ParsedCell {
  const text = normalizeCellText(raw);
  if (text.length === 0) return { kind: 'text' };

  const percent = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)%$/.exec(text);
  if (percent) {
    const value = Number(percent[1]!.replace(/,/g, ''));
    return Number.isFinite(value) ? { kind: 'percent', value: value / 100 } : { kind: 'text' };
  }

  // Leading zeros are identifiers (007, 0042), not numbers.
  if (/^[+-]?0\d/.test(text)) return { kind: 'text' };
  if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(text)) return { kind: 'text' };
  const value = Number(text.replace(/,/g, ''));
  return Number.isFinite(value) ? { kind: 'number', value } : { kind: 'text' };
}

/** Cell grid plus the per-cell number format for the XLSX writer. */
export interface SheetPlan {
  name: string;
  rows: (string | number)[][];
  merges: CellMerge[];
  percentCells: Array<{ row: number; column: number }>;
  columnWidths: number[];
  headerRows: number;
}

export function sheetPlanFor(table: DetectedTable, index: number): SheetPlan {
  const rows: (string | number)[][] = [];
  const percentCells: Array<{ row: number; column: number }> = [];
  const widths = Array.from({ length: table.columnCount }, () => 8);

  table.rows.forEach((row, rowIndex) => {
    const out: (string | number)[] = [];
    row.forEach((cell, columnIndex) => {
      const text = cell.text;
      const parsed = parseNumericCell(text);
      if (parsed.kind === 'number') {
        out.push(parsed.value);
        widths[columnIndex] = Math.max(widths[columnIndex]!, 12);
      } else if (parsed.kind === 'percent') {
        out.push(parsed.value);
        percentCells.push({ row: rowIndex, column: columnIndex });
        widths[columnIndex] = Math.max(widths[columnIndex]!, 10);
      } else {
        out.push(text);
        widths[columnIndex] = Math.max(widths[columnIndex]!, Math.min(48, Math.max(8, text.length + 2)));
      }
    });
    rows.push(out);
  });

  return {
    name: sanitizeSheetName(table.sheetName, index),
    rows,
    merges: table.merges,
    percentCells,
    columnWidths: widths,
    headerRows: rows.length > 0 ? 1 : 0,
  };
}

/** Excel sheet names: 31 chars, no `[]:*?/\\`, unique per workbook. */
export function sanitizeSheetName(name: string, index: number): string {
  const cleaned = name.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const base = (cleaned || `Table ${index + 1}`).slice(0, 31);
  return base.length > 0 ? base : `Table ${index + 1}`;
}

export function xlsxNameFor(name: string): string {
  return `${name.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'tables'}.xlsx`;
}

/** Overall confidence label for the UI. */
export function confidenceLabel(value: number): { label: string; tone: 'high' | 'medium' | 'low' } {
  if (value >= 0.85) return { label: 'High confidence', tone: 'high' };
  if (value >= PDF_TO_EXCEL_LIMITS.confidenceWarnBelow) return { label: 'Check the preview', tone: 'medium' };
  return { label: 'Low confidence', tone: 'low' };
}
