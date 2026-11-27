/**
 * A small write limiter on D1.
 *
 * Both unauthenticated checkout routes need one: they create rows and call a
 * payment provider, and neither should be a free script target. The counter is
 * the same `quota_counters` mechanism the AI meter uses, so there is one place
 * that knows how to increment a window atomically.
 */

import type { Context } from 'hono';
import type { AppEnv } from '../app-env.js';
import { sha256Hex } from './crypto.js';

export function clientAddress(c: Context<AppEnv>): string {
  return (
    c.req.header('cf-connecting-ip') ??
    c.req.header('x-real-ip') ??
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}

/**
 * Counts this address in the current hour and reports whether it is still under
 * `limit`. A refusal still costs a count, which is the safe direction: a client
 * that keeps hammering stays locked out instead of resetting its window.
 *
 * `subject` overrides the address when a signed-in route wants a per-account
 * ceiling that survives a change of IP. Both keys are hashed, so no address or
 * account id is stored in the counter table.
 */
export async function underHourlyLimit(
  c: Context<AppEnv>,
  prefix: string,
  limit: number,
  subject?: string,
): Promise<boolean> {
  return underWindowLimit(c, prefix, limit, 60 * 60 * 1000, subject);
}

/**
 * The same atomic counter over an arbitrary window.
 *
 * The HTML renderer needs two clocks: a 10-second burst limit and a daily
 * ceiling. Both are one row per (key, window), so two Workers cannot both see
 * "one request left" and spend it twice.
 */
export async function underWindowLimit(
  c: Context<AppEnv>,
  prefix: string,
  limit: number,
  windowMs: number,
  subject?: string,
): Promise<boolean> {
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const expiresAt = windowStart + windowMs;
  const key = `${prefix}:${await sha256Hex(subject ?? clientAddress(c))}:${windowStart}`;
  const row = await c.env.DB.prepare(
    `INSERT INTO quota_counters (key, count, expires_at)
     VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN quota_counters.expires_at <= ? THEN 1 ELSE quota_counters.count + 1 END,
       expires_at = CASE WHEN quota_counters.expires_at <= ? THEN ? ELSE quota_counters.expires_at END
     RETURNING count`,
  )
    .bind(key, expiresAt, now, now, expiresAt)
    .first<{ count: number }>();
  return (row?.count ?? 1) <= limit;
}
