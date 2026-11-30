/**
 * Managed-AI failover policy.
 *
 * The provider chain in `config.ts` is the availability story: OpenRouter
 * first, then the two OpenCode legs. This module makes that chain cheap to
 * run:
 *
 *   - A failure that can never succeed on another target (a request-shape
 *     400/413/422) stops the chain immediately instead of paying for the same
 *     rejection three times. Every other failure stays retryable: each target
 *     has its own key and quota, so an auth, credit or 403 failure on one says
 *     nothing about the next.
 *   - A target that just failed is tried last for a short cooldown. The common
 *     case (OpenRouter rate-limited, OpenCode Go healthy) then costs one call
 *     per request instead of a doomed primary call every time.
 *   - A transport failure does not cool a target: it says nothing about the
 *     model, and both OpenCode legs share a host anyway.
 *
 * The state is per isolate and therefore a hint, not durable routing state.
 */

import { isAiNetworkError, isAiOverloadedError } from '@pdfshush/ai-provider';

export interface ManagedAiTargetKey {
  /** Stable name used in logs and the meta event. */
  label: string;
  model: string;
}

const MAX_TRACKED_TARGETS = 64;
const BASE_COOLDOWN_MS = 15_000;
const MAX_COOLDOWN_MS = 5 * 60_000;

/** Capacity, gateway and per-target availability markers. */
const RETRYABLE_STATUS = /\bHTTP (401|402|403|404|408|409|425|429|5\d\d)\b/i;

/**
 * Model-specific availability failures. A rotating free catalogue retires ids
 * without warning; that is exactly what the next target is for.
 */
const MODEL_UNAVAILABLE =
  /\bHTTP 404\b|(?:invalid|unknown|unsupported)\s+model\b|model[^\n]{0,40}(?:not found|not available|does not exist|is not supported|has been retired)|no endpoints found/i;

/** The model answered with no usable content; nothing reached the caller. */
const EMPTY_TURN =
  /returned no content|empty stream|stream ended before a finish_reason|unparseable JSON body/i;

/**
 * A malformed request is malformed for every target. These are the only
 * failures worth surfacing without trying the rest of the chain; note that
 * model-specific 400s match {@link MODEL_UNAVAILABLE} first.
 */
const REQUEST_SHAPE_ERROR = /\bHTTP (400|413|422)\b/i;

/** Collect the message chain (provider wrappers embed the cause in the text). */
function errorText(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current === 'string') {
      parts.push(current);
      break;
    }
    const value = current as { message?: unknown; cause?: unknown };
    if (typeof value.message === 'string') parts.push(value.message);
    current = value.cause;
  }
  return parts.join('\n');
}

/**
 * Whether moving to the next target can plausibly help. Unknown failures fail
 * open (retry), preserving the pre-existing behaviour for provider errors this
 * module has not seen before.
 */
export function isRetryableProviderError(error: unknown): boolean {
  if (isAiNetworkError(error) || isAiOverloadedError(error)) return true;
  const text = errorText(error);
  if (MODEL_UNAVAILABLE.test(text) || EMPTY_TURN.test(text) || RETRYABLE_STATUS.test(text)) {
    return true;
  }
  if (REQUEST_SHAPE_ERROR.test(text)) return false;
  return true;
}

interface TargetHealth {
  failures: number;
  until: number;
}

const health = new Map<string, TargetHealth>();

function healthKey(target: ManagedAiTargetKey): string {
  return `${target.label}\u0000${target.model}`;
}

/**
 * Healthy targets in configured order, then any cooling target as the
 * least-bad last resort. Skipping a cooling target entirely would turn a
 * shuffle into an outage if every target is cooling.
 */
export function orderTargets<T extends ManagedAiTargetKey>(
  targets: readonly T[],
  now = Date.now(),
): T[] {
  const healthy: T[] = [];
  const cooling: Array<{ target: T; until: number }> = [];

  for (const target of targets) {
    const entry = health.get(healthKey(target));
    if (!entry || entry.until <= now) healthy.push(target);
    else cooling.push({ target, until: entry.until });
  }

  cooling.sort((a, b) => a.until - b.until);
  return [...healthy, ...cooling.map((entry) => entry.target)];
}

/**
 * Record a retryable failure. Transport errors are shared infrastructure, not a
 * statement about the target, so they do not cool it.
 */
export function markTargetFailed(
  target: ManagedAiTargetKey,
  error: unknown,
  now = Date.now(),
): void {
  if (isAiNetworkError(error)) return;
  const key = healthKey(target);
  const previous = health.get(key);
  const failures = (previous?.failures ?? 0) + 1;
  const cooldown = Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * 2 ** (failures - 1));

  // Delete + re-insert keeps insertion order as the LRU order.
  health.delete(key);
  health.set(key, { failures, until: now + cooldown });
  while (health.size > MAX_TRACKED_TARGETS) {
    const oldest = health.keys().next().value;
    if (oldest === undefined) break;
    health.delete(oldest);
  }
}

/** Clear the cooldown after a successful turn. */
export function markTargetHealthy(target: ManagedAiTargetKey): void {
  health.delete(healthKey(target));
}

/** Tests only. */
export function resetTargetHealth(): void {
  health.clear();
}
