/**
 * The small HTTP contract shared by every route: cookie names, the double-submit
 * CSRF check, and the error body the SPA already knows how to read
 * (`{ error, code }`, see apps/web/src/lib/api.ts).
 */

import { getCookie } from 'hono/cookie';
import type { Context, Env } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppEnv } from '../app-env.js';
import { tokensMatch } from './crypto.js';

export const SESSION_COOKIE = 'pdfshush_session';
export const CSRF_COOKIE = 'pdfshush_csrf';
export const CSRF_HEADER = 'x-csrf-token';
/**
 * Binds an OAuth transaction to the browser that started it. The value is a
 * hash of `state`, not the state itself: a leaked cookie cannot be replayed as
 * the state in a callback URL. See `/api/auth/google/start` and `/callback`.
 */
export const OAUTH_STATE_COOKIE = 'pdfshush_oauth_state';
/** Matches the ten-minute lifetime of an `auth_transactions` row. */
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Every non-2xx body in this Worker. `code` is the stable field callers branch
 * on; `error` is prose for humans. Same shape as the Express surface.
 */
export function fail<E extends Env>(
  c: Context<E>,
  status: ContentfulStatusCode,
  code: string,
  message: string,
) {
  return c.json({ error: message, code }, status);
}

/**
 * Double-submit check: the cookie must exist and the header must match it.
 * `SameSite=Lax` is the first lock; this is the one that still holds if a
 * deployment ever relaxes the cookie.
 */
export function csrfOk<E extends Env>(c: Context<E>): boolean {
  const expected = getCookie(c, CSRF_COOKIE) ?? '';
  const supplied = c.req.header(CSRF_HEADER) ?? '';
  return expected.length > 0 && supplied.length > 0 && tokensMatch(supplied, expected);
}

export function requireCsrf<E extends Env>(c: Context<E>): Response | undefined {
  if (csrfOk(c)) return undefined;
  return fail(c, 403, 'csrf', 'Missing or invalid CSRF token.');
}

/**
 * Only ever a same-origin path: `//evil.com`, `https://evil.com` and `/\evil.com`
 * are all refused, and control characters cannot smuggle a header split.
 */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string') return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (/[\u0000-\u001f\u007f]/.test(value)) return '/';
  return value.slice(0, 512);
}

/** Cookies are `Secure` unless a deployment explicitly says otherwise. */
export function cookieSecure(env: { SESSION_COOKIE_SECURE?: string }): boolean {
  return env.SESSION_COOKIE_SECURE !== 'false';
}

/** Absolute SPA origin, defaulting to whatever the request already arrived on. */
export function webOrigin(env: { WEB_ORIGIN?: string }, requestUrl: string): string {
  const configured = env.WEB_ORIGIN?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return new URL(requestUrl).origin;
}

/**
 * Whether a browser request came from this deployment.
 *
 * Both the configured canonical origin and the origin the request actually
 * arrived on are accepted. They differ during a domain migration — the Worker
 * can serve `*.workers.dev` while `WEB_ORIGIN` already names the custom domain —
 * and rejecting the serving origin would break checkout on the URL people are
 * using. A missing `Origin` is allowed for non-browser clients; a mismatched one
 * never is.
 */
export function sameOriginRequest(c: Context<AppEnv>): boolean {
  const origin = c.req.header('origin');
  if (!origin) return true;
  const requestOrigin = new URL(c.req.url).origin;
  return origin === requestOrigin || origin === webOrigin(c.env, c.req.url);
}

export type JsonObjectRead =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; tooLarge: boolean };

/**
 * A JSON object body with a hard byte ceiling. Never throws.
 *
 * `c.req.json()` buffers whatever the platform accepted, so a chunked request
 * that omits `content-length` could still make a handler parse an arbitrarily
 * large body. The bounded read is the second lock behind the middleware.
 */
export async function readJsonObjectResult<E extends Env>(
  c: Context<E>,
  maxBytes: number = BODY_LIMITS.default,
): Promise<JsonObjectRead> {
  const raw = await readTextLimited(c.req.raw, maxBytes);
  if (raw === undefined) return { ok: false, tooLarge: true };
  if (raw.trim() === '') return { ok: true, body: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { ok: true, body: parsed as Record<string, unknown> }
      : { ok: true, body: {} };
  } catch {
    return { ok: true, body: {} };
  }
}

/**
 * A JSON object body, or `{}` for anything else. Never throws.
 *
 * Every route that accepts a body wants this exact behaviour: a form post, an
 * empty body and a JSON array are all "no usable fields", not a 500.
 */
export async function readJsonObject<E extends Env>(
  c: Context<E>,
  maxBytes: number = BODY_LIMITS.default,
): Promise<Record<string, unknown>> {
  const result = await readJsonObjectResult(c, maxBytes);
  return result.ok ? result.body : {};
}

/**
 * Per-route request-body ceilings.
 *
 * Cloudflare caps a request at 100 MB, which is far more than any JSON route
 * needs and more than a 128 MB Worker can parse safely alongside its own state.
 * The guard in `app.ts` refuses a declared `content-length` over these before a
 * handler reads the body; stream-level caps still cover a chunked request that
 * omits the header.
 */
export const BODY_LIMITS = {
  /** JSON and form routes: preferences, workflows, void reasons, etc. */
  default: 1 * 1024 * 1024,
  /** The chat payload is capped at 2 MB while it is read. */
  ai: 2 * 1024 * 1024,
  /** A Standard Webhooks envelope is tiny. */
  webhook: 256 * 1024,
  /** 512 KB of HTML plus JSON escaping overhead. */
  htmlToPdf: 2 * 1024 * 1024,
} as const;

/**
 * The generic ceiling for a body sent to `pathname`.
 *
 * The AI, HTML, webhook and sign routes read their bodies through their own
 * bounded readers, which also cover a chunked request without a
 * `content-length`. Returning `undefined` here lets those routes keep their
 * specific error code (`body_too_large`, `html_too_large`, `file_too_large`)
 * instead of the generic one.
 */
export function bodyLimitFor(pathname: string): number | undefined {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  if (path === '/api/sign/documents') return undefined;
  if (path.startsWith('/api/sign/documents/') && path.endsWith('/sealed')) return undefined;
  if (path === '/api/ai/chat') return undefined;
  if (path === '/api/billing/webhook') return undefined;
  if (path === '/api/html-to-pdf') return undefined;
  return BODY_LIMITS.default;
}

/**
 * Read a request body as UTF-8 with a hard byte ceiling.
 *
 * `content-length` is checked first, but a chunked request has none, so the
 * stream itself is bounded. A body over the limit is cancelled and reported as
 * `undefined`; the caller answers 413 without allocating the whole payload.
 * This is for the webhook, which must hash the exact bytes but never needs a
 * body anywhere near the Worker's memory limit.
 */
export async function readTextLimited(
  request: Request,
  maxBytes: number,
): Promise<string | undefined> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) return undefined;
  if (!request.body) return '';

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Read a request body as raw bytes with a hard ceiling. Same contract as
 * `readTextLimited`, without a UTF-8 decode: binary uploads must not be
 * transcoded before they are hashed or stored.
 */
export async function readBytesLimited(
  request: { headers: Headers; body: ReadableStream<Uint8Array> | null },
  maxBytes: number,
): Promise<Uint8Array | undefined> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) return undefined;
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Parse a multipart/form-data body with a hard byte ceiling.
 *
 * `request.formData()` buffers the whole body before a handler can inspect
 * `file.size`, so a chunked upload could allocate far more than the document
 * limit. The stream is wrapped in a counting transform that errors before the
 * parser sees an oversized chunk; the route answers 413.
 *
 * A refusal says whether the body exceeded the ceiling or was malformed, so a
 * route can answer 413 or 400 without guessing.
 */
export type LimitedFormData =
  | { ok: true; form: FormData }
  | { ok: false; reason: 'too_large' | 'invalid' };

export async function readFormDataLimited(
  request: Request,
  maxBytes: number,
): Promise<LimitedFormData> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, reason: 'too_large' };
  }
  if (!request.body) return { ok: false, reason: 'invalid' };

  let total = 0;
  let tooLarge = false;
  const limited = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          tooLarge = true;
          controller.error(new Error('request body too large'));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );

  try {
    // `duplex` is required when a body is a stream in Node and ignored by
    // workerd; the cast keeps both type environments honest.
    const wrapped = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: limited,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    return { ok: true, form: await wrapped.formData() };
  } catch {
    return { ok: false, reason: tooLarge ? 'too_large' : 'invalid' };
  }
}
