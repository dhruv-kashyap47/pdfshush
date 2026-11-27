/**
 * PDF -> Excel benchmark gate.
 *
 * The fixture set is the contract: ruled tables, borderless tables, multiple
 * pages, a merged header and numeric columns. The score is matched expected
 * cells over total expected cells. Shipping below the threshold fails the
 * suite, so the exporter cannot regress silently into "some text in cells".
 */

import { describe, expect, test } from 'vitest';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { configurePdfjsRuntime, extractPageLayouts } from '@pdfshush/pdf-core';
import {
  parseNumericCell,
  tablesFromLayouts,
  type DetectedTable,
} from './pdf-to-excel-plan';

configurePdfjsRuntime({
  workerSrc: new URL('../../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url)
    .href,
});

interface CellSpec {
  text: string;
  x: number;
  y: number;
  width?: number;
}

interface PageSpec {
  rules?: { x1: number; y1: number; x2: number; y2: number }[];
  cells: CellSpec[];
}

async function buildPdf(pages: PageSpec[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const spec of pages) {
    const page = doc.addPage([595, 842]);
    for (const rule of spec.rules ?? []) {
      page.drawLine({
        start: { x: rule.x1, y: rule.y1 },
        end: { x: rule.x2, y: rule.y2 },
        thickness: 1,
      });
    }
    for (const cell of spec.cells) {
      page.drawText(cell.text, { x: cell.x, y: cell.y, size: 10, font });
    }
  }
  return doc.save();
}

function gridRules(xs: number[], ys: number[]) {
  return [
    ...ys.map((y) => ({ x1: xs[0]!, y1: y, x2: xs[xs.length - 1]!, y2: y })),
    ...xs.map((x) => ({ x1: x, y1: ys[ys.length - 1]!, x2: x, y2: ys[0]! })),
  ];
}

function cellsFrom(rows: string[][], xs: number[], ys: number[]): CellSpec[] {
  return rows.flatMap((row, r) =>
    row.map((text, c) => ({ text, x: xs[c]! + 6, y: ys[r]! - 20 })),
  );
}

const RULED_ROWS = [
  ['Region', 'Revenue', 'Change'],
  ['North', '1,200', '+4.2%'],
  ['South', '980', '-1.1%'],
  ['West', '1,540', '+8.0%'],
];
const RULED_XS = [50, 200, 350, 500];
const RULED_YS = [740, 710, 680, 650, 620];

function ruledPage(rows = RULED_ROWS): PageSpec {
  return {
    rules: gridRules(RULED_XS, RULED_YS),
    cells: cellsFrom(rows, RULED_XS, RULED_YS),
  };
}

function borderlessPage(): PageSpec {
  const rows = [
    ['Item', 'Quantity', 'Price'],
    ['Widget', '12', '4.50'],
    ['Gadget', '3', '19.00'],
    ['Cable', '25', '2.25'],
  ];
  const xs = [50, 240, 400];
  const ys = [740, 712, 684, 656];
  return { cells: cellsFrom(rows, xs, ys) };
}

function mergedHeaderPage(): PageSpec {
  const ys = [740, 710, 680, 650];
  return {
    rules: [
      ...ys.map((y) => ({ x1: 50, y1: y, x2: 450, y2: y })),
      { x1: 50, y1: 710, x2: 50, y2: 740 },
      { x1: 150, y1: 710, x2: 150, y2: 740 },
      { x1: 250, y1: 650, x2: 250, y2: 710 },
      { x1: 350, y1: 710, x2: 350, y2: 740 },
      { x1: 450, y1: 650, x2: 450, y2: 740 },
    ],
    cells: [
      { text: 'Region', x: 56, y: 720 },
      { text: 'Financials', x: 200, y: 720 },
      { text: 'Notes', x: 356, y: 720 },
      { text: 'North', x: 56, y: 690 },
      { text: '1,200', x: 156, y: 690 },
      { text: '980', x: 256, y: 690 },
      { text: 'Strong', x: 356, y: 690 },
      { text: 'South', x: 56, y: 660 },
      { text: '1,540', x: 156, y: 660 },
      { text: '760', x: 256, y: 660 },
      { text: 'Steady', x: 356, y: 660 },
    ],
  };
}

function numericPage(): PageSpec {
  const xs = [50, 250];
  const ys = [740, 710, 680, 650, 620];
  const rows = [
    ['Amount', 'Value'],
    ['1,200', '+4.2%'],
    ['980', '-1.1%'],
    ['007', '1.2.3'],
    ['0', '12.50'],
  ];
  return { rules: gridRules(xs, ys), cells: cellsFrom(rows, xs, ys) };
}

interface Fixture {
  name: string;
  pages: PageSpec[];
  expected: string[][][];
  minScore: number;
}

const FIXTURES: Fixture[] = [
  {
    name: 'ruled',
    pages: [ruledPage()],
    expected: [RULED_ROWS],
    minScore: 0.95,
  },
  {
    name: 'borderless',
    pages: [borderlessPage()],
    expected: [
      [
        ['Item', 'Quantity', 'Price'],
        ['Widget', '12', '4.50'],
        ['Gadget', '3', '19.00'],
        ['Cable', '25', '2.25'],
      ],
    ],
    minScore: 0.9,
  },
  {
    name: 'multi-page',
    pages: [
      ruledPage(RULED_ROWS),
      ruledPage([
        ['Region', 'Revenue', 'Change'],
        ['East', '2,100', '+2.4%'],
        ['Central', '700', '-0.5%'],
        ['West', '1,540', '+8.0%'],
      ]),
    ],
    expected: [
      RULED_ROWS,
      [
        ['Region', 'Revenue', 'Change'],
        ['East', '2,100', '+2.4%'],
        ['Central', '700', '-0.5%'],
        ['West', '1,540', '+8.0%'],
      ],
    ],
    minScore: 0.95,
  },
  {
    name: 'merged-header',
    pages: [mergedHeaderPage()],
    expected: [
      [
        ['Region', 'Financials', '', 'Notes'],
        ['North', '1,200', '980', 'Strong'],
        ['South', '1,540', '760', 'Steady'],
      ],
    ],
    minScore: 0.95,
  },
  {
    name: 'numeric-columns',
    pages: [numericPage()],
    expected: [
      [
        ['Amount', 'Value'],
        ['1,200', '+4.2%'],
        ['980', '-1.1%'],
        ['007', '1.2.3'],
        ['0', '12.50'],
      ],
    ],
    minScore: 0.95,
  },
];

function firstTable(tables: DetectedTable[]): DetectedTable | undefined {
  return tables[0];
}

function scoreTable(table: DetectedTable | undefined, expected: string[][]): number {
  if (!table) return 0;
  let matched = 0;
  let total = 0;
  for (let row = 0; row < expected.length; row += 1) {
    const expectedRow = expected[row]!;
    for (let column = 0; column < expectedRow.length; column += 1) {
      const value = expectedRow[column]!;
      if (value.length === 0) continue;
      total += 1;
      const actual = table.rows[row]?.[column]?.text ?? '';
      if (actual === value) matched += 1;
    }
  }
  return total === 0 ? 0 : matched / total;
}

describe('PDF to Excel benchmark', () => {
  test('every fixture clears its score and the overall threshold', async () => {
    let matched = 0;
    let total = 0;
    for (const fixture of FIXTURES) {
      const layouts = await extractPageLayouts(await buildPdf(fixture.pages), {});
      expect(layouts).toHaveLength(fixture.pages.length);
      const tables: DetectedTable[] = [];
      layouts.forEach((layout, pageIndex) => {
        const detected = tablesFromLayouts([layout]);
        tables.push(...detected);
        const expected = fixture.expected[pageIndex] ?? [];
        const score = scoreTable(firstTable(detected), expected);
        const expectedCells = expected.flat().filter((cell) => cell.length > 0).length;
        matched += Math.round(score * expectedCells);
        total += expectedCells;
        expect(score, `${fixture.name} page ${pageIndex + 1}`).toBeGreaterThanOrEqual(
          fixture.minScore,
        );
      });
      expect(tables.length, `${fixture.name} produced a table`).toBeGreaterThan(0);
    }
    const overall = total === 0 ? 0 : matched / total;
    expect(overall).toBeGreaterThanOrEqual(0.95);
  });

  test('numeric parsing is conservative', () => {
    expect(parseNumericCell('1,200')).toEqual({ kind: 'number', value: 1200 });
    expect(parseNumericCell('-4.5')).toEqual({ kind: 'number', value: -4.5 });
    expect(parseNumericCell('+4.2%')).toEqual({ kind: 'percent', value: 0.042 });
    expect(parseNumericCell('007')).toEqual({ kind: 'text' });
    expect(parseNumericCell('1.2.3')).toEqual({ kind: 'text' });
    expect(parseNumericCell('$1,200')).toEqual({ kind: 'text' });
    expect(parseNumericCell('12 Jan 2026')).toEqual({ kind: 'text' });
  });
});
