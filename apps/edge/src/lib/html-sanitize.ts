/**
 * HTML sanitization for server-side PDF rendering.
 *
 * This is defence in depth, not the only lock. The provider request also sets
 * `rejectResourceTypes` so the headless browser cannot fetch images, styles,
 * scripts, fonts or XHR, and the injected CSP says `default-src 'none'`. The
 * sanitizer removes the active content that would otherwise run inline:
 * scripts, frames, handlers and external resource sources.
 *
 * It is deliberately conservative. A pasted invoice with inline CSS and data:
 * images renders; a page that depends on a CDN stylesheet does not, and that is
 * the honest trade for not turning the Worker into an SSRF proxy.
 */

export const HTML_TO_PDF_MAX_BYTES = 512 * 1024;

export interface SanitizeResult {
  html: string;
  removed: {
    scripts: number;
    frames: number;
    handlers: number;
    externalSources: number;
    refresh: number;
  };
}

const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; base-uri 'none'; form-action 'none'";

/** Removes a whole element including its body, case-insensitively. */
function stripElement(source: string, tag: string): { html: string; count: number } {
  const pattern = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi');
  let count = 0;
  const html = source.replace(pattern, () => {
    count += 1;
    return '';
  });
  return { html, count };
}

export function sanitizeHtmlForPdf(input: string): SanitizeResult {
  let html = input.replace(/^\uFEFF/, '');
  const removed = { scripts: 0, frames: 0, handlers: 0, externalSources: 0, refresh: 0 };

  for (const tag of ['script', 'iframe', 'object', 'applet', 'frameset', 'noscript']) {
    const result = stripElement(html, tag);
    html = result.html;
    if (tag === 'script') removed.scripts += result.count;
    else removed.frames += result.count;
  }

  // Self-closing or unclosed active elements.
  html = html.replace(/<(?:script|iframe|object|embed|frame|base|link)\b[^>]*\/?>/gi, () => {
    removed.frames += 1;
    return '';
  });
  html = html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, () => {
    removed.refresh += 1;
    return '';
  });

  // Event handlers only inside tags; prose that mentions "onerror=" is left alone.
  html = html.replace(/<[^>]+>/g, (tag) =>
    tag.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, () => {
      removed.handlers += 1;
      return '';
    }),
  );

  // External resource sources. data:, blob: and fragments are allowed; the
  // provider would block the rest, but removing them keeps the payload smaller.
  html = html.replace(
    /\s(src|srcset|poster|data)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (whole, _attribute: string, _quoted: string, doubleValue: string, singleValue: string, bare: string) => {
      const value = (doubleValue ?? singleValue ?? bare ?? '').trim();
      if (/^(data:|#|about:blank$)/i.test(value) || value.length === 0) return whole;
      removed.externalSources += 1;
      return '';
    },
  );

  // A javascript: URL is a handler in link form.
  html = html.replace(
    /\s(href|xlink:href)\s*=\s*("javascript:[^"]*"|'javascript:[^']*')/gi,
    () => {
      removed.handlers += 1;
      return '';
    },
  );

  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
  if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(/<head\b[^>]*>/i, (head) => `${head}${meta}`);
  } else if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(/<html\b[^>]*>/i, (root) => `${root}<head>${meta}</head>`);
  } else {
    html = `<!doctype html><html><head>${meta}</head><body>${html}</body></html>`;
  }

  return { html, removed };
}

/** Text left after tags are stripped; used to refuse an empty document. */
export function htmlHasVisibleContent(html: string): boolean {
  const text = html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0;
}

export function htmlByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

