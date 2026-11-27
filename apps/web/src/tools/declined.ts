/**
 * The parity-debt decisions (PLAN.md §31.5, M5.7).
 *
 * The seven tools that used to live here shipped on 2026-11-27; the map is now
 * empty on purpose. When a future catalog entry is declined, add its real
 * blocker, the closest live path, and no invented date. The test next to this
 * file fails if a declined tool has no reason.
 */

export interface DeclinedCopy {
  what: string;
  why: string;
  alternative?: { slug: string; note: string } | { note: string };
}

export const DECLINED_COPY: Record<string, DeclinedCopy> = {};
