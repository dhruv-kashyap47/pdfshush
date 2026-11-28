import { describe, expect, it } from 'vitest';
import {
  isChunkLoadError,
  shouldReloadForStaleBuild,
  stylesheetLooksFailed,
} from './build-recovery';

describe('build recovery', () => {
  it('recognizes the browser and bundler chunk failure messages', () => {
    expect(isChunkLoadError(new Error('Failed to fetch dynamically imported module: /assets/x.js'))).toBe(
      true,
    );
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 42 failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('A normal render error'))).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });

  it('allows one recovery reload per cooldown window', () => {
    const start = 1_000_000;
    expect(shouldReloadForStaleBuild(start)).toBe(true);
    expect(shouldReloadForStaleBuild(start + 1_000)).toBe(false);
    expect(shouldReloadForStaleBuild(start + 16_000)).toBe(true);
  });
});

describe('stylesheetLooksFailed', () => {
  it('treats a stylesheet that never produced a sheet as failed', () => {
    expect(stylesheetLooksFailed({ sheet: null })).toBe(true);
  });

  it('treats a sheet with no rules as failed', () => {
    expect(stylesheetLooksFailed({ sheet: { cssRules: [] } })).toBe(true);
  });

  it('keeps a sheet that carries rules', () => {
    expect(stylesheetLooksFailed({ sheet: { cssRules: [{ cssText: 'body{}' }] } })).toBe(false);
  });

  /**
   * Cloudflare Static Assets answers a missing `/assets/*.css` with the SPA
   * shell and a 200, and Chrome refuses to apply it. The link keeps a `sheet`
   * object, but reading `cssRules` throws. Every caller filters to same-origin
   * links first, so a throw here means the bytes were not CSS, never a
   * cross-origin sheet.
   */
  it('treats an unreadable same-origin sheet as failed', () => {
    const blocked = {
      get cssRules(): never {
        throw new Error('SecurityError: cssRules is not accessible');
      },
    };
    expect(stylesheetLooksFailed({ sheet: blocked })).toBe(true);
  });
});
