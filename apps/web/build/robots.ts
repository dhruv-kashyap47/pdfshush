/**
 * Crawl policy for the origin a build is published to.
 *
 * `VITE_SITE_ORIGIN` decides canonical URLs, Open Graph, the sitemap and
 * robots.txt. Production is the one origin that should be crawlable. A
 * `*.workers.dev` origin is a staging or preview deployment: it is public even
 * without a custom domain, so a crawler that finds it would index a second copy
 * of every page (and any copy that has not shipped yet). Those builds answer
 * `Disallow: /`, carry `noindex` on every document, list no URLs in the sitemap
 * and send `X-Robots-Tag` through the generated `_headers`.
 *
 * A developer's localhost build keeps the real policy: the reach and SEO suites
 * run against it and need a crawlable shape.
 */

/** True for a `*.workers.dev` host, the shape of every preview deployment. */
export function isPreviewOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return hostname === 'workers.dev' || hostname.endsWith('.workers.dev');
  } catch {
    return false;
  }
}

/** The `robots.txt` body for one build origin. */
export function robotsTxtFor(origin: string): string {
  if (isPreviewOrigin(origin)) {
    // No `Sitemap:` line: the sitemap is empty and every URL is disallowed.
    return ['User-agent: *', 'Disallow: /', ''].join('\n');
  }
  return [
    'User-agent: *',
    'Allow: /',
    // `/account` used to be disallowed here as well as carrying `noindex`.
    // That combination is self-defeating: Googlebot cannot see the noindex
    // directive on a disallowed URL, so a linked account URL stayed in the
    // index. Keep the page crawlable and let its own `noindex, follow` do the
    // work. `/api/` has no HTML pages and stays blocked, except the one
    // first-party image route: sponsor logos are rendered by the app and a
    // blocked `/api/...` image is exactly what GSC files under
    // "Blocked by robots.txt".
    'Disallow: /api/',
    'Allow: /api/sponsors/*/logo',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
}

/**
 * Appended to `dist/_headers` for a preview build. robots.txt blocks the crawl;
 * this header covers a document that is reached some other way, since static
 * assets are served without the Worker and cannot add their own headers.
 */
export const PREVIEW_HEADERS_RULE = ['', '/*', '\tX-Robots-Tag: noindex, nofollow', ''].join(
  '\n',
);
