import { describe, expect, it } from 'vitest';
import {
  HTML_TO_PDF_LIMITS,
  htmlByteLength,
  htmlFileIssue,
  mapHtmlToPdfError,
  pdfFileNameFor,
  titleFromHtml,
} from './html-to-pdf';

describe('HTML to PDF guards', () => {
  it('accepts .html and .htm, refuses a URL or other file', () => {
    expect(htmlFileIssue({ name: 'page.html', size: 100 })).toBeUndefined();
    expect(htmlFileIssue({ name: 'page.htm', size: 100 })).toBeUndefined();
    expect(htmlFileIssue({ name: 'page.pdf', size: 100 })).toContain('URL cannot be rendered');
    expect(htmlFileIssue({ name: 'empty.html', size: 0 })).toContain('empty');
    expect(htmlFileIssue({ name: 'big.html', size: HTML_TO_PDF_LIMITS.maxHtmlBytes + 1 })).toContain(
      '512 KB',
    );
  });

  it('measures UTF-8 bytes and derives a title and filename', () => {
    expect(htmlByteLength('é')).toBe(2);
    expect(titleFromHtml('<html><head><title>  Q3 Invoice </title></head></html>')).toBe('Q3 Invoice');
    expect(titleFromHtml('<p>no title</p>', 'fallback')).toBe('fallback');
    expect(pdfFileNameFor('Q3 Invoice.html')).toBe('Q3 Invoice.pdf');
    expect(pdfFileNameFor('a/b.htm')).toBe('a-b.pdf');
  });

  it('maps the quota and configuration states to honest copy', () => {
    const configured = mapHtmlToPdfError(503, {
      code: 'browser_not_configured',
      error: 'not on',
    });
    expect(configured.kind).toBe('not_configured');
    expect(configured.quota).toBe(false);

    const daily = mapHtmlToPdfError(429, { code: 'daily_quota' }, '3600');
    expect(daily.quota).toBe(true);
    expect(daily.retryAfterSeconds).toBe(3600);

    const rate = mapHtmlToPdfError(429, { code: 'rate_limited' }, '10');
    expect(rate.kind).toBe('rate_limited');
    expect(rate.quota).toBe(false);

    expect(mapHtmlToPdfError(504, { code: 'browser_timeout' }).kind).toBe('timeout');
    expect(mapHtmlToPdfError(502, { code: 'browser_failed' }).kind).toBe('failed');
    expect(mapHtmlToPdfError(0, undefined).kind).toBe('network');
    expect(mapHtmlToPdfError(413, { code: 'html_too_large' }).kind).toBe('too_large');
  });
});

