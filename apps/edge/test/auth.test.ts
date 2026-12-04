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

  it('stops one address after sixty starts in an hour', async () => {
    for (let index = 0; index < 60; index += 1) {
      expect((await start('203.0.113.51')).status).toBe(302);
    }
    const blocked = await start('203.0.113.51');
    expect(blocked.status).toBe(429);
    expect(((await blocked.json()) as { code: string }).code).toBe('rate_limited');
  });

  it('binds the transaction to the starting browser with a hashed state cookie', async () => {
    // The shared test env runs over plain HTTP; this case pins the production
    // cookie attributes as well as the binding.
    env = { ...env, SESSION_COOKIE_SECURE: 'true' } as Env;
    const response = await start('203.0.113.52');
    const cookies = response.headers.get('set-cookie') ?? '';
    expect(cookies).toContain('pdfshush_oauth_state=');
    expect(cookies).toContain('HttpOnly');
    expect(cookies).toContain('SameSite=Lax');
    expect(cookies).toContain('Secure');

    const state = new URL(response.headers.get('location') ?? '').searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThan(0);
    expect(cookies).not.toContain(`pdfshush_oauth_state=${state}`);
  });
});

describe('auth callback state binding', () => {
  function callback(state: string, cookie?: string): Promise<Response> {
    return app.fetch(
      new Request(`${ORIGIN}/api/auth/callback?code=stolen&state=${encodeURIComponent(state)}`, {
        redirect: 'manual',
        headers: cookie ? { cookie } : {},
      }),
      env as never,
      executionContext as never,
    );
  }

  it('refuses a callback whose state was not minted for this browser', async () => {
    const response = await callback('a-state-initiated-by-someone-else');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain('reason=invalid_request');
    expect(response.headers.get('set-cookie') ?? '').not.toContain('pdfshush_session=');
  });

  it('refuses a callback with a mismatched bound-state cookie', async () => {
    const response = await callback('a-state-initiated-by-someone-else', 'pdfshush_oauth_state=wrong');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain('reason=invalid_request');
    expect(response.headers.get('set-cookie') ?? '').not.toContain('pdfshush_session=');
  });
});
