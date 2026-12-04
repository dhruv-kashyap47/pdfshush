/**
 * HTML -> PDF at the HTTP boundary.
 *
 * The provider is stubbed; everything else is real: the JSON body, the D1
 * counters, the sanitizer and the PDF magic-byte check. That is enough to prove
 * the free-tier caps, the no-URL rule and the no-SSRF payload without spending a
 * browser minute.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import {
  HTML_TO_PDF_MAX_BYTES,
  htmlByteLength,
  sanitizeHtmlForPdf,
} from '../src/lib/html-sanitize.js';
import { TestD1 } from './support/db.js';
import { ORIGIN, executionContext, testEnv } from './support/env.js';

const PDF = new TextEncoder().encode('%PDF-1.7\nfixture\n%%EOF\n');

let db: TestD1;
let env: ReturnType<typeof testEnv>;

beforeEach(() => {
  db = new TestD1();
  env = testEnv(db, {
    CLOUDFLARE_ACCOUNT_ID: 'acct_test',
    BROWSER_RUN_API_TOKEN: 'browser_test_token',
    BROWSER_RUN_API_BASE: 'https://browser.test/client/v4',
    HTML_TO_PDF_DAILY_CAP: '60',
    HTML_TO_PDF_IP_DAILY_CAP: '10',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function post(
  body: unknown,
  options: { ip?: string; targetEnv?: ReturnType<typeof testEnv>; raw?: string } = {},
): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}/api/html-to-pdf`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'cf-connecting-ip': options.ip ?? '203.0.113.10',
      },
      body: options.raw ?? JSON.stringify(body),
    }),
    (options.targetEnv ?? env) as never,
    executionContext as never,
  );
}

function stubProvider(
  handler: (url: string, init: RequestInit) => Promise<Response> = async () =>
    new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } }),
) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return handler(url, init);
    }),
  );
  return calls;
}

describe('HTML to PDF', () => {
  it('answers 503 with an honest state when the provider is not configured', async () => {
    const response = await post({ html: '<p>Hello</p>' }, { targetEnv: testEnv(db) });
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe('browser_not_configured');
  });

  it('refuses URL mode, the SSRF path this tool does not have', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const response = await post({ url: 'https://example.com' });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe('url_mode_disabled');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sanitizes active content and returns the provider PDF', async () => {
    const calls = stubProvider();
    const response = await post({
      html: '<html><head><title>x</title></head><body onload="steal()"><script>alert(1)</script><iframe src="https://evil.test"></iframe><img src="https://evil.test/pixel.png"><p>Invoice</p></body></html>',
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toContain('document.pdf');
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');

    const sent = calls[0]!.body.html as string;
    expect(sent).not.toContain('<script');
    expect(sent).not.toContain('onload');
    expect(sent).not.toContain('evil.test');
    expect(sent).toContain('Content-Security-Policy');
    expect(calls[0]!.url).toBe('https://browser.test/client/v4/accounts/acct_test/browser-run/pdf');
    expect((calls[0]!.body.rejectResourceTypes as string[]).includes('image')).toBe(true);
  });

  it('refuses an oversized renderer response instead of buffering it', async () => {
    stubProvider(
      async () =>
        new Response('%PDF-1.7', {
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'content-length': String(30 * 1024 * 1024 + 1),
          },
        }),
    );
    const response = await post({ html: '<p>Hello</p>' });
    expect(response.status).toBe(502);
    expect(((await response.json()) as { code: string }).code).toBe('browser_failed');
  });

  it('limits one conversion per IP per 10 seconds', async () => {
    stubProvider();
    expect((await post({ html: '<p>One</p>' })).status).toBe(200);
    const second = await post({ html: '<p>Two</p>' });
    expect(second.status).toBe(429);
    expect(((await second.json()) as { code: string }).code).toBe('rate_limited');
    expect(second.headers.get('retry-after')).toBe('10');
  });

  it('enforces the shared daily cap across IPs', async () => {
    env = testEnv(db, {
      CLOUDFLARE_ACCOUNT_ID: 'acct_test',
      BROWSER_RUN_API_TOKEN: 'browser_test_token',
      BROWSER_RUN_API_BASE: 'https://browser.test/client/v4',
      HTML_TO_PDF_DAILY_CAP: '1',
    });
    stubProvider();
    expect((await post({ html: '<p>One</p>' }, { ip: '203.0.113.10' })).status).toBe(200);
    const second = await post({ html: '<p>Two</p>' }, { ip: '203.0.113.11' });
    expect(second.status).toBe(429);
    expect(((await second.json()) as { code: string }).code).toBe('daily_quota');
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('enforces the per-IP daily cap after the burst window', async () => {
    env = testEnv(db, {
      CLOUDFLARE_ACCOUNT_ID: 'acct_test',
      BROWSER_RUN_API_TOKEN: 'browser_test_token',
      BROWSER_RUN_API_BASE: 'https://browser.test/client/v4',
      HTML_TO_PDF_IP_DAILY_CAP: '1',
    });
    stubProvider();
    expect((await post({ html: '<p>One</p>' })).status).toBe(200);
    db.sqlite.prepare("UPDATE quota_counters SET expires_at = 0 WHERE key LIKE 'html-pdf:burst:%'").run();
    const second = await post({ html: '<p>Two</p>' });
    expect(second.status).toBe(429);
    expect(((await second.json()) as { code: string }).code).toBe('ip_daily_quota');
  });

  it('refuses an oversized body before the provider', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const response = await post({ html: '<p>x</p>'.repeat(HTML_TO_PDF_MAX_BYTES) });
    expect(response.status).toBe(413);
    expect(((await response.json()) as { code: string }).code).toBe('html_too_large');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('treats a non-PDF provider answer as a failure', async () => {
    stubProvider(async () => new Response('<html>nope</html>', { status: 200 }));
    const response = await post({ html: '<p>Hello</p>' });
    expect(response.status).toBe(502);
    expect(((await response.json()) as { code: string }).code).toBe('browser_failed');
  });

  it('maps a provider quota answer to the exhausted state', async () => {
    stubProvider(async () => new Response('quota', { status: 429 }));
    const response = await post({ html: '<p>Hello</p>' });
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe('browser_quota');
  });

  it('does not forward the provider error body', async () => {
    stubProvider(async () => new Response('internal secret stack', { status: 500 }));
    const response = await post({ html: '<p>Hello</p>' });
    expect(response.status).toBe(502);
    const body = await response.text();
    expect(body).not.toContain('secret');
    expect(body).not.toContain('stack');
  });

  it('rejects a cross-origin request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/html-to-pdf`, {
        method: 'POST',
        headers: { origin: 'https://evil.test', 'content-type': 'application/json' },
        body: JSON.stringify({ html: '<p>Hello</p>' }),
      }),
      env as never,
      executionContext as never,
    );
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('origin');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('serializes the shared daily cap under concurrent requests', async () => {
    env = testEnv(db, {
      CLOUDFLARE_ACCOUNT_ID: 'acct_test',
      BROWSER_RUN_API_TOKEN: 'browser_test_token',
      BROWSER_RUN_API_BASE: 'https://browser.test/client/v4',
      HTML_TO_PDF_DAILY_CAP: '1',
    });
    const calls = stubProvider();
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        post({ html: `<p>concurrent ${index}</p>` }, { ip: `203.0.113.${40 + index}` }),
      ),
    );
    const ok = responses.filter((response) => response.status === 200);
    const capped = responses.filter((response) => response.status === 429);
    expect(ok).toHaveLength(1);
    expect(capped).toHaveLength(5);
    expect(calls).toHaveLength(1);
  });

  it('enforces the per-IP daily cap after the burst window', async () => {
    env = testEnv(db, {
      CLOUDFLARE_ACCOUNT_ID: 'acct_test',
      BROWSER_RUN_API_TOKEN: 'browser_test_token',
      BROWSER_RUN_API_BASE: 'https://browser.test/client/v4',
      HTML_TO_PDF_IP_DAILY_CAP: '1',
    });
    stubProvider();
    expect((await post({ html: '<p>One</p>' })).status).toBe(200);
    db.sqlite.prepare("UPDATE quota_counters SET expires_at = 0 WHERE key LIKE 'html-pdf:burst:%'").run();
    const second = await post({ html: '<p>Two</p>' });
    expect(second.status).toBe(429);
    expect(((await second.json()) as { code: string }).code).toBe('ip_daily_quota');
  });
});

describe('HTML sanitizer', () => {
  it('removes scripts, frames, handlers and external sources, and injects a CSP', () => {
    const result = sanitizeHtmlForPdf(
      '<html><body onload="x()"><script>alert(1)</script><iframe src="https://e.test"></iframe><img src="https://e.test/a.png"><a href="javascript:alert(1)">x</a><p>Visible</p></body></html>',
    );
    expect(result.html).not.toContain('<script');
    expect(result.html).not.toContain('<iframe');
    expect(result.html).not.toContain('onload');
    expect(result.html).not.toContain('https://e.test');
    expect(result.html).not.toContain('javascript:');
    expect(result.html).toContain("default-src 'none'");
    expect(result.removed.scripts).toBe(1);
    expect(result.removed.frames).toBeGreaterThan(0);
    expect(result.removed.handlers).toBeGreaterThan(0);
    expect(result.removed.externalSources).toBeGreaterThan(0);
  });

  it('keeps inline style, data images and ordinary text', () => {
    const result = sanitizeHtmlForPdf(
      '<style>p{color:red}</style><p style="color:red">Hello</p><img src="data:image/png;base64,AAAA">',
    );
    expect(result.html).toContain('color:red');
    expect(result.html).toContain('data:image/png');
    expect(result.html).toContain('Hello');
  });

  it('measures UTF-8 bytes, not character count', () => {
    expect(htmlByteLength('é')).toBe(2);
  });

  it('removes every user meta tag, including an entity-encoded refresh', () => {
    const result = sanitizeHtmlForPdf(
      '<html><head><meta http-equiv="re&#102;resh" content="0;url=https://evil.test"><meta charset="utf-8"></head><body><p>Visible</p></body></html>',
    );
    expect(result.html).not.toContain('evil.test');
    expect(result.html).not.toContain('refresh');
    expect(result.html).toContain('Content-Security-Policy');
  });

  it('removes external href and xlink:href values but keeps fragments', () => {
    const result = sanitizeHtmlForPdf(
      '<svg><image xlink:href="https://evil.test/a.png"/><use href="//evil.test/b.svg"/></svg><a href="https://evil.test/page">link text</a><a href="#local">fragment</a>',
    );
    expect(result.html).not.toContain('evil.test');
    expect(result.html).toContain('link text');
    expect(result.html).toContain('#local');
  });

  it('strips a mixed srcset and external CSS urls/imports', () => {
    const result = sanitizeHtmlForPdf(
      '<img srcset="data:image/png;base64,AAAA 1x, https://evil.test/a.png 2x"><style>@import url("https://evil.test/x.css"); body{background:url(https://evil.test/bg.png)}</style>',
    );
    expect(result.html).not.toContain('evil.test');
    expect(result.html).not.toContain('@import');
  });

  it('neutralises foreignObject content and keeps data images', () => {
    const result = sanitizeHtmlForPdf(
      '<svg><foreignObject><img src="https://evil.test/x.png"><script>alert(1)</script></foreignObject></svg><img src="data:image/png;base64,AAAA">',
    );
    expect(result.html).not.toContain('evil.test');
    expect(result.html).not.toContain('<script');
    expect(result.html).toContain('data:image/png');
  });

  it('keeps the provider resource block list broad', async () => {
    const calls = stubProvider();
    await post({ html: '<p>Hello</p>' });
    const types = calls[0]!.body.rejectResourceTypes as string[];
    for (const type of ['image', 'media', 'font', 'stylesheet', 'script', 'xhr', 'fetch']) {
      expect(types).toContain(type);
    }
  });
});
