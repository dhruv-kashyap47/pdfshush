/**
 * Body-size guards. The middleware refuses a declared oversized JSON body
 * before a handler parses it, and the two streaming helpers bound a body that
 * omits `content-length`.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { BODY_LIMITS, readBytesLimited, readFormDataLimited } from '../src/lib/http.js';
import { TestD1 } from './support/db.js';
import { ORIGIN, executionContext, testEnv } from './support/env.js';

let db: TestD1;
let env: ReturnType<typeof testEnv>;

/** A request-shaped object with a stream the helper can cancel. */
function streamRequest(bytes: Uint8Array): Request {
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return;
      sent = true;
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return {
    url: `${ORIGIN}/upload`,
    method: 'POST',
    headers: new Headers(),
    body,
  } as unknown as Request;
}

beforeEach(() => {
  db = new TestD1();
  env = testEnv(db);
});

describe('request body limits', () => {
  it('refuses a declared JSON body over the default ceiling', async () => {
    const body = 'x'.repeat(BODY_LIMITS.default + 1);
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/account/preferences`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'content-length': String(body.length),
        },
        body,
      }),
      env as never,
      executionContext as never,
    );

    expect(response.status).toBe(413);
    expect(((await response.json()) as { code: string }).code).toBe('payload_too_large');
  });

  it('refuses a chunked JSON body over the ceiling without content-length', async () => {
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/sponsors/checkout`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        // Node sends a string body chunked, which is exactly the case the
        // declared-length middleware cannot see.
        body: 'x'.repeat(BODY_LIMITS.default + 1),
      }),
      env as never,
      executionContext as never,
    );

    expect(response.status).toBe(413);
    expect(((await response.json()) as { code: string }).code).toBe('payload_too_large');
  });

  it('reads bytes up to the ceiling and refuses one over it', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const make = () => new Request(`${ORIGIN}/upload`, { method: 'POST', body: bytes });

    expect(await readBytesLimited(make(), 5)).toEqual(bytes);
    // A fake request keeps Node's undici writer out of the cancel path: the
    // helper cancels the stream by design once the ceiling is crossed.
    expect(await readBytesLimited(streamRequest(bytes), 4)).toBeUndefined();
  });

  it('refuses a multipart form over the ceiling', async () => {
    // Content-length is the first check, so no body needs to be read.
    const request = {
      url: `${ORIGIN}/upload`,
      method: 'POST',
      headers: new Headers({ 'content-length': '100' }),
      body: new ReadableStream<Uint8Array>(),
    } as unknown as Request;

    expect(await readFormDataLimited(request, 10)).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });
});
