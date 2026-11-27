import { describe, expect, it } from 'vitest';
import type { PageLayout, Paragraph } from '@pdfshush/pdf-core';
import {
  buildWordPlan,
  cropRectForImage,
  docxFileNameFor,
  wordFontFor,
} from './pdf-to-word-plan';

function paragraph(overrides: Partial<Paragraph> & { id: string; text: string }): Paragraph {
  const { id, text, ...rest } = overrides;
  return {
    id,
    pageIndex: 0,
    lineIds: [],
    text,
    lineSpans: [],
    bbox: { x: 72, y: 72, width: 400, height: 18 },
    pdfBox: { x: 72, y: 72, width: 400, height: 18 },
    typography: {
      fontName: 'g_d0_f1',
      fontFamily: 'helvetica',
      fontFamilyLabel: 'Helvetica',
      fontSize: 11,
      fontWeight: 400,
      bold: false,
      italic: false,
      direction: 'ltr',
      rotationDeg: 0,
    },
    alignment: 'left',
    indentPt: 0,
    role: 'body',
    confidence: 0.9,
    ambiguous: false,
    ...rest,
  };
}

function layout(
  paragraphs: Paragraph[],
  images: PageLayout['images'] = [],
  overrides: Partial<PageLayout> = {},
): PageLayout {
  return {
    id: 'page-0',
    index: 0,
    widthPt: 595,
    heightPt: 842,
    rotation: 0,
    mediaBox: { x: 0, y: 0, width: 595, height: 842 },
    cropBox: { x: 0, y: 0, width: 595, height: 842 },
    geometry: { x0: 0, y0: 0, x1: 595, y1: 842, rot: 0 },
    glyphs: [],
    words: [],
    lines: [],
    paragraphs,
    blocks: [],
    regions: [],
    tables: [],
    columns: [],
    images,
    readingOrder: paragraphs.map((entry) => entry.id),
    blockOrder: [],
    stats: {
      medianFontSize: 11,
      medianLineGap: 2,
      lineHeight: 14,
      wordGap: 3,
      columnCount: 1,
      glyphCount: 0,
      wordCount: 0,
      lineCount: 0,
      paragraphCount: paragraphs.length,
      blockCount: 0,
      textCoverage: 0.2,
      buildMs: 1,
    },
    confidence: 0.9,
    confidenceParts: {},
    ...overrides,
  } as unknown as PageLayout;
}

describe('PDF to Word plan', () => {
  it('maps headings, bold, italic, lists and page size', () => {
    const plan = buildWordPlan([
      layout([
        paragraph({
          id: 'h',
          text: 'Quarterly Report',
          role: 'heading',
          headingLevel: 1,
          typography: {
            fontName: 'f1',
            fontFamily: 'helvetica',
            fontFamilyLabel: 'Helvetica-Bold',
            fontSize: 20,
            fontWeight: 700,
            bold: true,
            italic: false,
            direction: 'ltr',
            rotationDeg: 0,
          },
        }),
        paragraph({
          id: 'p',
          text: 'Prepared for the board',
          bbox: { x: 72, y: 120, width: 400, height: 18 },
          typography: {
            fontName: 'f2',
            fontFamily: 'helvetica',
            fontFamilyLabel: 'Helvetica-Oblique',
            fontSize: 11,
            fontWeight: 400,
            bold: false,
            italic: true,
            direction: 'ltr',
            rotationDeg: 0,
          },
        }),
        paragraph({
          id: 'li',
          text: 'First item',
          bbox: { x: 72, y: 160, width: 300, height: 18 },
          role: 'list-item',
          list: { ordered: true, level: 1, marker: '1.', body: 'First item', indentPt: 12 },
        }),
      ]),
    ]);

    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]!.widthPt).toBe(595);
    const [heading, body, list] = plan.pages[0]!.items;
    expect(heading?.kind).toBe('paragraph');
    if (heading?.kind === 'paragraph') {
      expect(heading.headingLevel).toBe(1);
      expect(heading.style.bold).toBe(true);
      expect(heading.style.fontSizePt).toBe(20);
    }
    if (body?.kind === 'paragraph') expect(body.style.italic).toBe(true);
    if (list?.kind === 'paragraph') expect(list.list).toEqual({ ordered: true, level: 1 });
  });

  it('inserts an image before the paragraph that follows it', () => {
    const plan = buildWordPlan([
      layout(
        [
          paragraph({ id: 'a', text: 'Intro', bbox: { x: 72, y: 72, width: 300, height: 18 } }),
          paragraph({ id: 'b', text: 'After the figure', bbox: { x: 72, y: 400, width: 300, height: 18 } }),
        ],
        [{ bbox: { x: 72, y: 120, width: 200, height: 100 }, pdfBox: { x: 0, y: 0, width: 200, height: 100 }, kind: 'image' }],
      ),
    ]);
    expect(plan.pages[0]!.items.map((item) => item.kind)).toEqual(['paragraph', 'image', 'paragraph']);
    expect(plan.imageCount).toBe(1);
  });

  it('warns honestly when every page looks scanned', () => {
    const plan = buildWordPlan([
      layout([paragraph({ id: 'stamp', text: 'CONFIDENTIAL' })]),
    ]);
    expect(plan.scannedPages).toEqual([1]);
    expect(plan.warnings.join(' ')).toMatch(/no real text layer/i);
  });

  it('crops a display-space box into a rendered bitmap', () => {
    const rect = cropRectForImage(
      { x: 100, y: 200, width: 100, height: 50 },
      { widthPt: 500, heightPt: 1000 },
      { width: 1000, height: 2000 },
    );
    expect(rect).toEqual({ sx: 200, sy: 400, sw: 200, sh: 100 });
  });

  it('maps fonts and file names', () => {
    expect(wordFontFor('Times-Roman')).toBe('Times New Roman');
    expect(wordFontFor('Courier')).toBe('Courier New');
    expect(wordFontFor('Calibri')).toBe('Calibri');
    expect(pdfToWordName('a/b.pdf')).toBe('a-b.docx');
  });
});

function pdfToWordName(name: string): string {
  return docxFileNameFor(name);
}
