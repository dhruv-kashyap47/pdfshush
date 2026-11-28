/**
 * Public site facts for SEO output.
 *
 * One origin, one name, one locale. `build/prerender.ts` imports this module
 * with plain Node, so it must stay free of React and browser APIs.
 *
 * `SITE_ORIGIN` is the canonical origin. The deployed origin can still be
 * overridden with `VITE_SITE_ORIGIN` (self-hosters do exactly that); the
 * default is the public production domain.
 */
export const SITE_ORIGIN = 'https://pdfshush.com';
export const SITE_NAME = 'PDFShush';
export const SITE_LOCALE = 'en_US';
export const SITE_DESCRIPTION =
  'Free online PDF tools to compress, merge, split, edit and convert PDFs in your browser. No signup, no watermark, and your files never leave your device.';
export const GITHUB_URL = 'https://github.com/dhruv-kashyap47/pdfshush';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;

/** Absolute URL for a route, with a trailing slash only on the root. */
export function absoluteUrl(route: string, origin: string = SITE_ORIGIN): string {
  const base = origin.replace(/\/$/, '');
  if (route === '/' || route === '') return `${base}/`;
  return `${base}/${route.replace(/^\//, '')}`;
}

