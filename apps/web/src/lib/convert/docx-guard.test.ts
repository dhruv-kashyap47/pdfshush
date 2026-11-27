import { describe, expect, it } from 'vitest';
import {
  DOCX_ACCEPT,
  WORD_TO_PDF_LIMITS,
  cssPxToPt,
  docxFileIssue,
  isCompoundFileMagic,
  isZipMagic,
  pageSizeFromCss,
  pdfNameFor,
} from './docx-guard';

const zip = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]);
const cfb = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

describe('Word to PDF guardrails', () => {
  it('refuses .doc and .docm with the honest instruction', () => {
    expect(docxFileIssue({ name: 'old.doc', size: 10 })).toContain('Save as');
    expect(docxFileIssue({ name: 'macro.docm', size: 10 })).toContain('.docx');
  });

  it('recognises a password-protected or legacy compound container', () => {
    expect(isCompoundFileMagic(cfb)).toBe(true);
    expect(docxFileIssue({ name: 'secret.docx', size: 10, magic: cfb })).toContain(
      'password-protected',
    );
  });

  it('accepts a healthy zip container', () => {
    expect(isZipMagic(zip)).toBe(true);
    expect(docxFileIssue({ name: 'letter.docx', size: 1000, magic: zip })).toBeUndefined();
  });

  it('refuses an empty, oversized or non-docx payload', () => {
    expect(docxFileIssue({ name: 'empty.docx', size: 0 })).toContain('empty');
    expect(
      docxFileIssue({ name: 'big.docx', size: WORD_TO_PDF_LIMITS.maxFileBytes + 1 }),
    ).toContain('25 MB');
    expect(docxFileIssue({ name: 'photo.png', size: 100 })).toContain('.docx');
    expect(docxFileIssue({ name: 'fake.docx', size: 100, magic: Uint8Array.from([1, 2, 3]) })).toContain(
      'not a valid',
    );
  });

  it('converts CSS pixels to points at 96 dpi', () => {
    expect(cssPxToPt(96)).toBe(72);
    expect(pageSizeFromCss(794, 1123)).toEqual({ widthPt: 595.5, heightPt: 842.25 });
  });

  it('names the result .pdf and exposes a .docx picker filter', () => {
    expect(pdfNameFor('Report.docx')).toBe('Report.pdf');
    expect(pdfNameFor('a/b.docx')).toBe('a-b.pdf');
    expect(DOCX_ACCEPT).toContain('.docx');
  });
});
