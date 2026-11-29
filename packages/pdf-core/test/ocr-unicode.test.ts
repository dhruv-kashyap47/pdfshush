/**
 * The Unicode text layer.
 *
 * Recognition of Polish, Turkish, Czech, Russian and Ukrainian is measured in
 * `tests/ocr`, but recognizing a word is only half of "searchable": the layer
 * has to be able to *write* the characters. The standard 14 PDF fonts stop at
 * Latin-1, and the old code silently dropped everything past it, so a perfect
 * read of `zażółć` produced `zaó`.
 *
 * These tests pin the fix end to end:
 *
 *  - a page whose words need Latin Extended-A or Cyrillic is detected before
 *    any font is chosen;
 *  - the embedded face is a *subset*, not the whole 757 KB file;
 *  - pdf.js, a separate parser, reads the diacritics back out of the saved PDF;
 *  - without a Unicode font available, the layer degrades to the old behaviour
 *    instead of throwing.
 */

import { describe, expect, test, beforeAll } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import {
  buildOcrPlacements,
  canEncodeWinAnsi,
  configurePdfjsRuntime,
  configureOcrRuntime,
  drawOcrTextLayer,
  ensureOcrTextFont,
  extractTextRuns,
  ocrPageNeedsUnicode,
  resetOcrTextFontCache,
  sanitizeOcrText,
  sanitizeOcrTextForCoverage,
  type OcrPage,
} from '../src/index.js';
import { testContext } from './fixtures.js';

configurePdfjsRuntime({
  workerSrc: new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).href,
});

/**
 * pdf-core compiles with `"types": []`, so tests reach Node's built-ins through
 * the global instead of a `node:` import. The convention is shared with the
 * other fixture-reading tests.
 */
function unicodeFontBytes(): Uint8Array {
  const proc = (globalThis as unknown as {
    process: { getBuiltinModule(name: string): unknown };
  }).process;
  const fs = proc.getBuiltinModule('node:fs') as { readFileSync(url: URL): Uint8Array };
  return new Uint8Array(
    fs.readFileSync(new URL('../node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf', import.meta.url)),
  );
}

/** A page with one word per line, boxes wide enough to be legible. */
function pageOfWords(words: string[]): OcrPage {
  const lines = words.map((word, index) => ({
    text: word,
    confidence: 96,
    box: { x0: 20, y0: 20 + index * 40, x1: 240, y1: 52 + index * 40 },
    words: [
      {
        text: word,
        confidence: 96,
        box: { x0: 20, y0: 20 + index * 40, x1: 240, y1: 52 + index * 40 },
      },
    ],
  }));
  return { lines, confidence: 96 };
}

const MAPPING = {
  imageWidthPx: 1000,
  imageHeightPx: 1400,
  pageWidthPt: 500,
  pageHeightPt: 700,
};

describe('character coverage', () => {
  test('Latin-1 needs no special handling, Latin Extended-A does', () => {
    for (const char of ['a', 'Z', 'é', 'ß', 'ñ', 'ç', '\u2019']) {
      expect(canEncodeWinAnsi(char), char).toBe(true);
    }
    for (const char of ['ł', 'ą', 'ę', 'ś', 'ğ', 'ş', 'ı', 'č', 'ř', 'Ж', 'я', 'ї']) {
      expect(canEncodeWinAnsi(char), char).toBe(false);
    }
  });

  test('a page is flagged before any font is chosen', () => {
    expect(ocrPageNeedsUnicode(pageOfWords(['Total', '1,204.00', 'Paid']))).toBe(false);
    expect(ocrPageNeedsUnicode(pageOfWords(['Zażółć', 'gęślą', 'jaźń']))).toBe(true);
    expect(ocrPageNeedsUnicode(pageOfWords(['Привет', 'мир']))).toBe(true);
  });

  test('the coverage filter keeps diacritics and drops unmappable code points', () => {
    const full = new Set(Array.from('Zażółć gęślą jaźń'));
    expect(sanitizeOcrTextForCoverage('Zażółć gęślą jaźń', (char) => full.has(char))).toBe(
      'Zażółć gęślą jaźń',
    );

    // A face without `ć` loses exactly that glyph and keeps the rest, rather
    // than failing the whole page the way an unencodable `drawText` would.
    const withoutC = new Set(Array.from('Zażół gęślą jaźń'));
    expect(sanitizeOcrTextForCoverage('Zażółć gęślą jaźń', (char) => withoutC.has(char))).toBe(
      'Zażół gęślą jaźń',
    );

    // The WinAnsi filter would have destroyed the same string: every
    // Latin Extended-A letter is simply gone.
    expect(sanitizeOcrText('Zażółć gęślą jaźń')).toBe('Zaó gl ja');
  });
});

describe('embedded Unicode face', () => {
  beforeAll(() => {
    configureOcrRuntime({
      createEngine: null,
      loadUnicodeFont: async () => unicodeFontBytes(),
    });
    resetOcrTextFontCache();
  });

  test('Polish and Cyrillic survive a save and a fresh parse', async () => {
    const words = ['Zażółć', 'gęślą', 'jaźń', 'Привет', 'мир'];
    const page = pageOfWords(words);

    const doc = await PDFDocument.create();
    const textFont = await ensureOcrTextFont(doc, true);
    expect(textFont.unicode).toBe(true);

    const placements = buildOcrPlacements(page, {
      ...MAPPING,
      sanitize: (text) => sanitizeOcrTextForCoverage(text, textFont.covers),
    });
    const pdfPage = doc.addPage([MAPPING.pageWidthPt, MAPPING.pageHeightPt]);
    drawOcrTextLayer(pdfPage, textFont.font, placements);

    const bytes = await doc.save({ useObjectStreams: false });

    // Extraction is done by pdf.js, not by pdf-lib: the claim is that a
    // *reader* can find these words, so the test reads them the hard way.
    const runs = (await extractTextRuns(bytes, [0], testContext()))[0]!;
    const text = runs.map((run) => run.text).join('\n');
    for (const word of words) {
      expect(text, word).toContain(word);
    }
  });

  test('the embedded face is a subset, not the whole font', async () => {
    const doc = await PDFDocument.create();
    const textFont = await ensureOcrTextFont(doc, true);
    const placements = buildOcrPlacements(pageOfWords(['Zażółć']), {
      ...MAPPING,
      sanitize: (text) => sanitizeOcrTextForCoverage(text, textFont.covers),
    });
    const pdfPage = doc.addPage([MAPPING.pageWidthPt, MAPPING.pageHeightPt]);
    drawOcrTextLayer(pdfPage, textFont.font, placements);

    const bytes = await doc.save({ useObjectStreams: false });
    // The source face is 757 KB. A one-word subset must be a small fraction of
    // that; anything near the source size means subsetting silently stopped.
    expect(bytes.byteLength).toBeLessThan(120_000);
    expect(unicodeFontBytes().byteLength).toBeGreaterThan(600_000);
  });
});

describe('without a Unicode font', () => {
  test('falls back to a standard font instead of throwing', async () => {
    configureOcrRuntime({ createEngine: null, loadUnicodeFont: null });
    resetOcrTextFontCache();

    const doc = await PDFDocument.create();
    const textFont = await ensureOcrTextFont(doc, true);
    expect(textFont.unicode).toBe(false);

    // The caller is expected to use the WinAnsi filter in this case, which is
    // lossy but never produces a page that cannot be saved.
    const placements = buildOcrPlacements(pageOfWords(['Zażółć']), MAPPING);
    const pdfPage = doc.addPage([MAPPING.pageWidthPt, MAPPING.pageHeightPt]);
    drawOcrTextLayer(pdfPage, textFont.font, placements);

    const bytes = await doc.save({ useObjectStreams: false });
    const runs = (await extractTextRuns(bytes, [0], testContext()))[0]!;
    expect(runs.map((run) => run.text).join(' ')).toContain('Za');
  });
});
