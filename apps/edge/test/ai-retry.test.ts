/**
 * Managed-AI failover policy.
 *
 * The provider order is `config.ts`'s job. These tests pin the two decisions
 * that make the chain cheap: which failures are worth another target, and how a
 * just-failed target is ordered behind a healthy one.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  isRetryableProviderError,
  markTargetFailed,
  markTargetHealthy,
  orderTargets,
  resetTargetHealth,
} from '../src/ai/retry.js';

const openRouter = { label: 'openrouter', model: 'openrouter/free' };
const go = { label: 'opencode-go', model: 'beam-free' };
const free = { label: 'opencode-free', model: 'beam-free' };

beforeEach(() => resetTargetHealth());

describe('isRetryableProviderError', () => {
  it('retries capacity, gateway, transport and target-specific failures', () => {
    expect(isRetryableProviderError(new Error('HTTP 429: rate limit'))).toBe(true);
    expect(isRetryableProviderError(new Error('HTTP 500: internal error'))).toBe(true);
    expect(isRetryableProviderError(new Error('HTTP 502: bad gateway'))).toBe(true);
    expect(isRetryableProviderError(new Error('fetch failed cause=ECONNRESET'))).toBe(true);
    // Each target has its own key and quota, so these can differ per attempt.
    expect(isRetryableProviderError(new Error('HTTP 401: invalid api key'))).toBe(true);
    expect(isRetryableProviderError(new Error('HTTP 402: insufficient credits'))).toBe(true);
    expect(isRetryableProviderError(new Error('HTTP 403: forbidden'))).toBe(true);
    expect(isRetryableProviderError(new Error('HTTP 404: model not found'))).toBe(true);
    expect(isRetryableProviderError(new Error('HTTP 400: Invalid model kimi-k9'))).toBe(true);
    expect(isRetryableProviderError(new Error('The model returned no content (empty stream)'))).toBe(
      true,
    );
  });

  it('stops on a request-shape failure that every target would repeat', () => {
    expect(
      isRetryableProviderError(new Error('HTTP 400: invalid request: messages must not be empty')),
    ).toBe(false);
    expect(isRetryableProviderError(new Error('HTTP 413: payload too large'))).toBe(false);
    expect(isRetryableProviderError(new Error('HTTP 422: invalid argument'))).toBe(false);
  });

  it('fails open for an error it does not recognise', () => {
    expect(isRetryableProviderError(new Error('something new went wrong'))).toBe(true);
  });
});

describe('orderTargets / cooldown', () => {
  it('puts a cooling target behind the healthy ones, still as a last resort', () => {
    markTargetFailed(openRouter, new Error('HTTP 429: rate limit'), 1_000);
    expect(orderTargets([openRouter, go, free], 1_001)).toEqual([go, free, openRouter]);
  });

  it('restores the configured order once the cooldown expires', () => {
    markTargetFailed(openRouter, new Error('HTTP 429: rate limit'), 1_000);
    expect(orderTargets([openRouter, go], 60 * 60_000)).toEqual([openRouter, go]);
  });

  it('backs off further after repeated failures and caps it', () => {
    for (let i = 0; i < 10; i += 1) {
      markTargetFailed(openRouter, new Error('HTTP 503: overloaded'), 1_000);
    }
    // Ten failures would be hours without the cap; it stays at five minutes.
    expect(orderTargets([openRouter, go], 1_000 + 4 * 60_000)).toEqual([go, openRouter]);
    expect(orderTargets([openRouter, go], 1_000 + 5 * 60_000)).toEqual([openRouter, go]);
  });

  it('does not cool a target for a transport failure', () => {
    markTargetFailed(openRouter, new Error('fetch failed'), 1_000);
    expect(orderTargets([openRouter, go], 1_001)).toEqual([openRouter, go]);
  });

  it('clears the cooldown after a successful turn', () => {
    markTargetFailed(openRouter, new Error('HTTP 429: rate limit'), 1_000);
    markTargetHealthy(openRouter);
    expect(orderTargets([openRouter, go], 1_001)).toEqual([openRouter, go]);
  });
});
