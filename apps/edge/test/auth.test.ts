/**
 * Auth start is the only unauthenticated route that writes a durable row per
 * request. It is cheap, but unbounded it is a free way to grow D1 with
 * transactions nobody finishes. This suite pins the ceiling and the fact that a
 * valid transaction still starts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import type { Env } from '../src/env.js';
import { TestD1 } from './support/db.js';
import { ORIGIN, executionContext, testEnv } from './support/env.js';

let db: TestD1;
let env: Env;

beforeEach(() => {
  db = new TestD1();
  env = testEnv(db, {
    GOOGLE_CLIENT_ID: 'client_test',
    GOOGLE_CLIENT_SECRET: 'secret_test',
    GOOGLE_REDIRECT_URI: `${ORIGIN}/api/auth/callback`,
  }) as Env;
});

function start(ip: string): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}/api/auth/google/start`, {
      redirect: 'manual',
      headers: { 'cf-connecting-ip': ip },
    }),
    env as never,
    executionContext as never,
  );
}

describe('auth start limits', () => {
  it('mints a login transaction and redirects to Google', async () => {
    const response = await start('203.0.113.50');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain('accounts.google.com');
    expect(
      db.get<{ n: number }>('SELECT COUNT(*) AS n FROM auth_transactions')?.n,
    ).toBe(1);
  });

  it('stops one address after twenty starts in an hour', async () => {
    for (let index = 0; index < 20; index += 1) {
      expect((await start('203.0.113.51')).status).toBe(302);
    }
    const blocked = await start('203.0.113.51');
    expect(blocked.status).toBe(429);
    expect(((await blocked.json()) as { code: string }).code).toBe('rate_limited');
  });
});
