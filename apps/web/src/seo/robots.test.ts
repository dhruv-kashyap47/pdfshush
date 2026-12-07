import { describe, expect, it } from 'vitest';
import {
  PREVIEW_HEADERS_RULE,
  isPreviewOrigin,
  robotsTxtFor,
} from '../../build/robots.ts';

/**
 * `VITE_SITE_ORIGIN` decides canonical URLs, the sitemap and robots.txt. A
 * `*.workers.dev` origin is a staging or preview deployment: it is public, so it
 * must not be crawled as a second copy of the site. Production and localhost
 * builds keep the real policy.
 */
describe('isPreviewOrigin', () => {
  it('treats a workers.dev host as a preview', () => {
    expect(isPreviewOrigin('https://pdfshush-staging.example.workers.dev')).toBe(true);
    expect(isPreviewOrigin('https://example.workers.dev')).toBe(true);
  });

  it('leaves production and local builds alone', () => {
    expect(isPreviewOrigin('https://pdfshush.com')).toBe(false);
    expect(isPreviewOrigin('https://www.pdfshush.com')).toBe(false);
    expect(isPreviewOrigin('http://localhost:8787')).toBe(false);
  });

  it('does not match a host that merely ends in the string', () => {
    expect(isPreviewOrigin('https://workers.dev.example.com')).toBe(false);
    expect(isPreviewOrigin('https://notworkers.dev')).toBe(false);
  });

  it('treats an unparseable origin as not a preview', () => {
    expect(isPreviewOrigin('not a url')).toBe(false);
  });
});

describe('robotsTxtFor', () => {
  it('blocks every crawler on a preview origin and advertises no sitemap', () => {
    const robots = robotsTxtFor('https://pdfshush-staging.example.workers.dev');
    expect(robots).toBe('User-agent: *\nDisallow: /\n');
    expect(robots).not.toContain('Allow: /');
    expect(robots).not.toContain('Sitemap:');
  });

  it('keeps the production policy, including the sitemap for its own origin', () => {
    const robots = robotsTxtFor('https://pdfshush.com');
    expect(robots).toContain('User-agent: *');
    expect(robots).toContain('Allow: /');
    expect(robots).toContain('Disallow: /api/');
    // The only first-party image under /api/ must stay crawlable.
    expect(robots).toContain('Allow: /api/sponsors/*/logo');
    expect(robots).toContain('Sitemap: https://pdfshush.com/sitemap.xml');
  });

  it('lets Googlebot crawl the noindex account page instead of blocking it', () => {
    const robots = robotsTxtFor('https://pdfshush.com');
    // Blocking a URL hides its noindex meta tag, which is why GSC reported
    // "Indexed, though blocked by robots.txt" for /account.
    expect(robots).not.toMatch(/Disallow:\s*\/account\b/);
  });
});

describe('PREVIEW_HEADERS_RULE', () => {
  it('is a catch-all rule that marks every response noindex', () => {
    expect(PREVIEW_HEADERS_RULE.trimStart().startsWith('/*')).toBe(true);
    expect(PREVIEW_HEADERS_RULE).toContain('X-Robots-Tag: noindex, nofollow');
  });
});
