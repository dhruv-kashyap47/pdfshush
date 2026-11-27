import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { columnLetter, writeXlsx } from './xlsx-writer';
import { sanitizeSheetName, sheetPlanFor, type DetectedTable } from './pdf-to-excel-plan';

function table(): DetectedTable {
  return {
    id: '0:t1',
    pageIndex: 0,
    sheetName: 'Page 1 table 1',
    confidence: 0.8,
    columnCount: 3,
    rescuedHeader: false,
    merges: [{ startRow: 0, startColumn: 1, endRow: 0, endColumn: 2 }],
    rows: [
      [
        { text: 'Region', rowSpan: 1, colSpan: 1 },
        { text: 'Revenue', rowSpan: 1, colSpan: 2 },
        { text: '', rowSpan: 1, colSpan: 1 },
      ],
      [
        { text: 'North', rowSpan: 1, colSpan: 1 },
        { text: '1,200', rowSpan: 1, colSpan: 1 },
        { text: '+4.2%', rowSpan: 1, colSpan: 1 },
      ],
      [
        { text: '007', rowSpan: 1, colSpan: 1 },
        { text: '$-1', rowSpan: 1, colSpan: 1 },
        { text: '12.50', rowSpan: 1, colSpan: 1 },
      ],
    ],
  };
}

describe('XLSX writer', () => {
  it('writes columns beyond Z', () => {
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
    expect(columnLetter(26)).toBe('AA');
    expect(columnLetter(701)).toBe('ZZ');
  });

  it('produces a valid ZIP with the required OOXML parts', () => {
    const plan = sheetPlanFor(table(), 0);
    const zip = unzipSync(writeXlsx([plan]));
    for (const part of [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]) {
      expect(zip[part], part).toBeTruthy();
    }
    const sheet = strFromU8(zip['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('>Region<');
    expect(sheet).toContain('<v>1200</v>');
    expect(sheet).toContain('<v>0.042</v>');
    expect(sheet).toContain('s="2"');
    expect(sheet).toContain('<mergeCell ref="B1:C1"/>');
    expect(sheet).toContain('>007<');
    expect(sheet).toContain('>$-1<');
    expect(sheet).toContain('>12.5<');
  });

  it('sanitises sheet names to Excel rules', () => {
    expect(sanitizeSheetName('Page 1 table 1', 0)).toBe('Page 1 table 1');
    expect(sanitizeSheetName('a[b]:c*?/\\d', 0)).toBe('a b c d');
    expect(sanitizeSheetName('x'.repeat(40), 0)).toHaveLength(31);
  });
});
