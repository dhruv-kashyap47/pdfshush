/**
 * HTML -> PDF through Cloudflare Browser Run.
 *
 * One POST, one page, no URL mode. A URL input would make this Worker an SSRF
 * proxy; accepting only HTML means the headless browser never chooses where to
 * go. Rendering still happens off-device, so the page and the privacy policy
 * say so instead of repeating the local-only claim.
 *
 * Free-tier posture:
 *   - Browser Run is about 10 browser-minutes per day. A 10s conversion is ~60
 *     runs, so the default global cap is 60 attempts; raise it with an env var
 *     once the account's real budget is known.
 *   - One request per IP per 10 seconds, plus a small per-IP daily ceiling.
 *   - A 60s provider timeout and a 512 KB HTML cap.
 *   - Counters live in D1, the same atomic table the AI meter uses.
 */

import { Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import type { Env } from '../env.js';
import {
  BODY_LIMITS,
  fail,
  readBytesLimited,
  readTextLimited,
  sameOriginRequest,
} from '../lib/http.js';
import { underWindowLimit } from '../lib/rate-limit.js';
import {
  HTML_TO_PDF_MAX_BYTES,
  htmlByteLength,
  htmlHasVisibleContent,
  sanitizeHtmlForPdf,
} from '../lib/html-sanitize.js';

export const htmlToPdfRoutes = new Hono<AppEnv>();

const DEFAULT_DAILY_CAP = 60;
const DEFAULT_IP_DAILY_CAP = 10;
const RATE_WINDOW_MS = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 60_000;
// The HTML cap applies to the decoded string. JSON escaping can double a
// quote-heavy document, so a body of `MAX + 16 KB` falsely rejected legitimate
// 512 KB HTML made mostly of attributes.
const MAX_BODY_BYTES = BODY_LIMITS.htmlToPdf;
/** The renderer's response is bounded too: a 128 MB Worker must not buffer an
 * arbitrarily large body just because the request was small. */
const MAX_OUTPUT_BYTES = 30 * 1024 * 1024;

/** Browser Run rejects any request type not explicitly allowed; block them all. */
const BLOCKED_RESOURCE_TYPES = [
  'image',
  'media',
  'font',
  'stylesheet',
  'script',
  'xhr',
  'fetch',
  'eventsource',
  'websocket',
  'manifest',
  'other',
] as const;

function capFrom(value: string | undefined, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(max, Math.max(1, Math.floor(parsed)));
}

function providerConfig(env: Env): { accountId: string; token: string; base: string } | undefined {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = env.BROWSER_RUN_API_TOKEN?.trim();
  if (!accountId || !token) return undefined;
  return {
    accountId,
    token,
    base: (env.BROWSER_RUN_API_BASE?.trim() || 'https://api.cloudflare.com/client/v4').replace(
      /\/+$/,
      '',
    ),
  };
}

function secondsUntilNextDay(now = Date.now()): number {
  const next = Math.floor(now / DAY_MS) * DAY_MS + DAY_MS;
  return Math.max(1, Math.ceil((next - now) / 1000));
}

htmlToPdfRoutes.post('/api/html-to-pdf', async (c) => {
  if (!sameOriginRequest(c)) {
    return fail(c, 403, 'origin', 'This endpoint only accepts same-origin requests.');
  }

  const config = providerConfig(c.env);
  if (!config) {
    return fail(
      c,
      503,
      'browser_not_configured',
      'HTML to PDF is not switched on for this deployment. Use your browser’s Print → Save as PDF for now.',
    );
  }

  const raw = await readTextLimited(c.req.raw, MAX_BODY_BYTES);
  if (raw === undefined) {
    return fail(c, 413, 'html_too_large', 'That HTML is over the 512 KB limit for this tool.');
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fail(c, 400, 'invalid_body', 'Send a JSON object with an html string.');
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return fail(c, 400, 'invalid_json', 'The request body was not valid JSON.');
  }

  // A URL mode is the SSRF risk this tool exists without. Refuse it loudly if an
  // older client or a script tries the field.
  if (body.url !== undefined) {
    return fail(
      c,
      400,
      'url_mode_disabled',
      'URL mode is not available. Paste HTML or upload an .html file; URL rendering would let this Worker fetch arbitrary hosts.',
    );
  }

  const html = typeof body.html === 'string' ? body.html : '';
  if (html.trim().length === 0) {
    return fail(c, 400, 'html_empty', 'Paste some HTML or upload an .html file first.');
  }
  if (htmlByteLength(html) > HTML_TO_PDF_MAX_BYTES) {
    return fail(c, 413, 'html_too_large', 'That HTML is over the 512 KB limit for this tool.');
  }

  const sanitized = sanitizeHtmlForPdf(html);
  if (!htmlHasVisibleContent(sanitized.html)) {
    return fail(c, 400, 'html_empty', 'That HTML has no visible text to print.');
  }

  const dailyCap = capFrom(c.env.HTML_TO_PDF_DAILY_CAP, DEFAULT_DAILY_CAP, 500);
  const ipDailyCap = capFrom(c.env.HTML_TO_PDF_IP_DAILY_CAP, DEFAULT_IP_DAILY_CAP, 200);

  // Burst first: it is cheap and it is the limit a double-click hits.
  if (!(await underWindowLimit(c, 'html-pdf:burst', 1, RATE_WINDOW_MS))) {
    const response = fail(
      c,
      429,
      'rate_limited',
      'One HTML conversion every 10 seconds. Wait a moment and try again.',
    );
    response.headers.set('Retry-After', '10');
    return response;
  }

  if (!(await underWindowLimit(c, 'html-pdf:ip-day', ipDailyCap, DAY_MS))) {
    const response = fail(
      c,
      429,
      'ip_daily_quota',
      'This browser has used its free HTML conversions for today. Try again after 00:00 UTC.',
    );
    response.headers.set('Retry-After', String(secondsUntilNextDay()));
    return response;
  }

  if (!(await underWindowLimit(c, 'html-pdf:global', dailyCap, DAY_MS, 'global'))) {
    const response = fail(
      c,
      429,
      'daily_quota',
      'Today’s shared free browser-rendering budget is used. Try again after 00:00 UTC, or use your browser’s Print → Save as PDF.',
    );
    response.headers.set('Retry-After', String(secondsUntilNextDay()));
    return response;
  }

  const started = Date.now();
  let provider: Response;
  try {
    provider = await fetch(
      `${config.base}/accounts/${encodeURIComponent(config.accountId)}/browser-run/pdf`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          html: sanitized.html,
          rejectResourceTypes: BLOCKED_RESOURCE_TYPES,
          pdfOptions: {
            format: 'a4',
            printBackground: true,
            preferCSSPageSize: true,
            margin: { top: '12mm', bottom: '12mm', left: '12mm', right: '12mm' },
            timeout: PROVIDER_TIMEOUT_MS,
          },
          gotoOptions: { waitUntil: 'load', timeout: 30_000 },
        }),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      },
    );
  } catch (error) {
    const timedOut = error instanceof Error && /timeout|abort/i.test(`${error.name} ${error.message}`);
    console.warn('html-to-pdf provider failed', {
      code: timedOut ? 'timeout' : 'network',
      ms: Date.now() - started,
    });
    return fail(
      c,
      timedOut ? 504 : 502,
      timedOut ? 'browser_timeout' : 'browser_failed',
      timedOut
        ? 'Cloudflare’s browser did not finish within 60 seconds. Try a smaller or simpler HTML file.'
        : 'The browser renderer could not be reached. Try again shortly.',
    );
  }

  if (!provider.ok) {
    console.warn('html-to-pdf provider status', {
      status: provider.status,
      ms: Date.now() - started,
    });
    return fail(
      c,
      provider.status === 429 ? 503 : 502,
      provider.status === 429 ? 'browser_quota' : 'browser_failed',
      provider.status === 429
        ? 'Cloudflare’s browser quota is exhausted right now. Try again later, or use Print → Save as PDF.'
        : 'Cloudflare’s browser could not render this HTML. Check the markup and try again.',
    );
  }

  const bytes = await readBytesLimited(provider, MAX_OUTPUT_BYTES);
  if (bytes === undefined) {
    console.warn('html-to-pdf provider body exceeded the output ceiling', {
      ms: Date.now() - started,
    });
    return fail(
      c,
      502,
      'browser_failed',
      'The renderer returned a file that is too large to deliver. Try a smaller document.',
    );
  }
  const magic = new TextDecoder('latin1').decode(bytes.subarray(0, 5));
  if (bytes.byteLength < 5 || magic !== '%PDF-') {
    console.warn('html-to-pdf provider returned a non-PDF', {
      bytes: bytes.byteLength,
      ms: Date.now() - started,
    });
    return fail(c, 502, 'browser_failed', 'The renderer returned no usable PDF. Try again.');
  }

  console.log('html-to-pdf rendered', {
    bytes: bytes.byteLength,
    ms: Date.now() - started,
    removed: sanitized.removed,
  });

  return new Response(bytes as BodyInit, {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="document.pdf"',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex',
    },
  });
});
