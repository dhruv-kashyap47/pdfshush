/**
 * HTML to PDF client helpers (pure).
 *
 * The conversion itself is a Worker POST; these functions own the file guard,
 * the filename, the byte cap and the mapping from the route's stable error
 * codes to copy a person can act on.
 */

export const HTML_TO_PDF_LIMITS = {
  /** Matches the Worker's body cap. UTF-8 bytes, not characters. */
  maxHtmlBytes: 512 * 1024,
  /** The provider timeout; a long document can hit this. */
  providerTimeoutMs: 60_000,
} as const;

export const HTML_ACCEPT = '.html,.htm,text/html';

export function htmlByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export interface HtmlFileProbe {
  name: string;
  size: number;
}

export function htmlFileIssue(file: HtmlFileProbe): string | undefined {
  const name = file.name.toLowerCase();
  if (!name.endsWith('.html') && !name.endsWith('.htm')) {
    return 'Choose an .html or .htm file. A URL cannot be rendered here: only pasted or uploaded HTML is accepted.';
  }
  if (file.size <= 0) return 'That file is empty.';
  if (file.size > HTML_TO_PDF_LIMITS.maxHtmlBytes) {
    return 'That HTML file is over the 512 KB limit for this tool. Remove large inline images or split the document.';
  }
  return undefined;
}

/** Reads an uploaded HTML file, stripping a BOM so the parser sees a tag first. */
export async function readHtmlFile(file: File): Promise<string> {
  const text = await file.text();
  return text.replace(/^\uFEFF/, '');
}

export function titleFromHtml(html: string, fallback = 'document'): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = match?.[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return title && title.length > 0 ? title : fallback;
}

export function pdfFileNameFor(name: string): string {
  const stem = name
    .replace(/\.(html?|txt)$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .trim();
  return `${stem || 'document'}.pdf`;
}

export type HtmlToPdfErrorKind =
  | 'not_configured'
  | 'daily_quota'
  | 'ip_daily_quota'
  | 'rate_limited'
  | 'too_large'
  | 'empty'
  | 'timeout'
  | 'failed'
  | 'network';

export interface HtmlToPdfError {
  kind: HtmlToPdfErrorKind;
  title: string;
  message: string;
  retryAfterSeconds?: number;
  /** A quota state gets the "come back later" treatment, not a red error. */
  quota: boolean;
}

/** Maps the Worker's stable `code` (or a transport failure) to honest copy. */
export function mapHtmlToPdfError(
  status: number,
  body: { code?: string; error?: string } | undefined,
  retryAfter?: string | null,
): HtmlToPdfError {
  const code = body?.code ?? '';
  const retryAfterSeconds = Number(retryAfter) > 0 ? Number(retryAfter) : undefined;

  if (code === 'browser_not_configured') {
    return {
      kind: 'not_configured',
      title: 'Not switched on for this deployment',
      message:
        body?.error ??
        'HTML to PDF needs a Cloudflare Browser Run token this deployment does not have. Use your browser’s Print → Save as PDF for now.',
      quota: false,
    };
  }
  if (code === 'daily_quota' || code === 'ip_daily_quota' || code === 'browser_quota') {
    return {
      kind: code === 'browser_quota' ? 'daily_quota' : (code as HtmlToPdfErrorKind),
      title:
        code === 'ip_daily_quota'
          ? 'Your free conversions for today are used'
          : 'Today’s free rendering budget is used',
      message:
        body?.error ??
        'Cloudflare Browser Run has a small free daily budget. Try again after 00:00 UTC, or use your browser’s Print → Save as PDF.',
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      quota: true,
    };
  }
  if (code === 'rate_limited') {
    return {
      kind: 'rate_limited',
      title: 'One conversion every 10 seconds',
      message: body?.error ?? 'Wait a moment, then try again.',
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      quota: false,
    };
  }
  if (code === 'html_too_large' || status === 413) {
    return {
      kind: 'too_large',
      title: 'This HTML is too large',
      message: body?.error ?? 'The limit is 512 KB. Remove large inline images or split the document.',
      quota: false,
    };
  }
  if (code === 'html_empty' || status === 400) {
    return {
      kind: 'empty',
      title: 'Nothing to render',
      message: body?.error ?? 'Paste some HTML or choose an .html file with visible content.',
      quota: false,
    };
  }
  if (code === 'browser_timeout' || status === 504) {
    return {
      kind: 'timeout',
      title: 'The renderer ran out of time',
      message:
        body?.error ??
        'Cloudflare’s browser did not finish within 60 seconds. Try a smaller or simpler document.',
      quota: false,
    };
  }
  if (status >= 500) {
    return {
      kind: 'failed',
      title: 'The renderer could not finish',
      message:
        body?.error ??
        'Cloudflare’s browser could not render this HTML. Check the markup and try again.',
      quota: false,
    };
  }
  return {
    kind: 'network',
    title: 'The conversion service is not reachable',
    message:
      'The Worker that renders HTML is not running in this preview. Start it with pnpm dev:edge, or use your browser’s Print → Save as PDF.',
    quota: false,
  };
}


