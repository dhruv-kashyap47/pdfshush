/**
 * Sponsor inventory and the rules for showing a card.
 *
 * The server owns price, availability and creative; this module only fetches it
 * once per page load and decides whether the current route and visitor may see
 * a card. Keeping the decision pure makes the rules testable: no card for Pro,
 * no card off an allowlisted route, and no card while the session is still
 * loading (so a Pro visitor never sees a flash of one).
 *
 * The twelve slot definitions below are a fallback for a build with no Worker
 * behind it. They mirror `apps/edge/src/sponsors/catalog.ts` and are replaced by
 * the live inventory whenever `/api/sponsors` answers.
 */

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { serverDeployed } from '@/lib/deployment';

export type SponsorTier = 'featured' | 'standard';
export type SponsorSlotId =
  | `featured-${1 | 2 | 3 | 4 | 5 | 6}`
  | `standard-${1 | 2 | 3 | 4 | 5 | 6}`;
export type SponsorPlacement = 'home' | 'guides' | 'article';

export interface PublicSponsor {
  id: string;
  name: string;
  url: string;
  blurb: string;
  brandColor: string | null;
  hasLogo: boolean;
}

export interface SponsorSlotDef {
  id: SponsorSlotId;
  tier: SponsorTier;
  number: number;
  label: string;
  priceCents: number;
  currency: 'USD';
  placement: string;
  summary: string;
}

export interface SponsorSlotView {
  slot: SponsorSlotDef;
  available: boolean;
  sponsor: PublicSponsor | null;
}

export interface SponsorInventory {
  slots: SponsorSlotView[];
  billing: { enabled: boolean; sponsor: boolean };
}

export const FEATURED_SLOT_IDS: readonly SponsorSlotId[] = [
  'featured-1',
  'featured-2',
  'featured-3',
  'featured-4',
  'featured-5',
  'featured-6',
];

export const STANDARD_SLOT_IDS: readonly SponsorSlotId[] = [
  'standard-1',
  'standard-2',
  'standard-3',
  'standard-4',
  'standard-5',
  'standard-6',
];

function fallbackTier(
  tier: SponsorTier,
  priceCents: number,
  surface: string,
  summary: string,
): SponsorSlotView[] {
  return (tier === 'featured' ? FEATURED_SLOT_IDS : STANDARD_SLOT_IDS).map((id, index) => ({
    slot: {
      id,
      tier,
      number: index + 1,
      label: tier === 'featured' ? 'Featured' : 'Standard',
      priceCents,
      currency: 'USD',
      placement: `${surface}, position ${index + 1} of 6`,
      summary,
    },
    available: true,
    sponsor: null,
  }));
}

/** Used by the page and the showcase when the API is unavailable. */
export const FALLBACK_SLOT_VIEWS: readonly SponsorSlotView[] = [
  ...fallbackTier(
    'featured',
    3_900,
    'The home page, featured row, between the hero and social proof',
    'Your brand on the busiest page on the site. The most visible placement we sell.',
  ),
  ...fallbackTier(
    'standard',
    1_900,
    'The home page, standard row, between the hero and social proof',
    'Your brand on the home page, reaching every free visitor.',
  ),
];

/** Merge the live inventory over the fallback so every slot always has a view. */
export function slotViews(
  inventory: SponsorInventory | null,
  ids: readonly SponsorSlotId[],
): SponsorSlotView[] {
  return ids.map(
    (id) =>
      inventory?.slots.find((entry) => entry.slot.id === id) ??
      FALLBACK_SLOT_VIEWS.find((entry) => entry.slot.id === id) ??
      FALLBACK_SLOT_VIEWS[0]!,
  );
}

export function slotsForTier(
  tier: SponsorTier,
  inventory: SponsorInventory | null,
): SponsorSlotView[] {
  return slotViews(inventory, tier === 'featured' ? FEATURED_SLOT_IDS : STANDARD_SLOT_IDS);
}

/**
 * An allowlist, like the ad gate it replaces: a new route is sponsor-free by
 * default, which is the direction that cannot go wrong. The tool workspace and
 * every result, account and checkout screen are absent on purpose. A sponsor
 * buys content pages, not a working session.
 */
export function sponsorPlacementFor(pathname: string): SponsorPlacement | undefined {
  if (pathname === '/') return 'home';
  if (pathname === '/guides' || pathname === '/guides/') return 'guides';
  if (/^\/guides\/[a-z0-9-]+\/?$/.test(pathname)) return 'article';
  return undefined;
}

/** Articles share the six Standard slots, one per article, chosen stably. */
export function standardSlotForPath(pathname: string): SponsorSlotId {
  let hash = 0;
  for (let i = 0; i < pathname.length; i += 1) hash = (hash * 31 + pathname.charCodeAt(i)) | 0;
  return STANDARD_SLOT_IDS[Math.abs(hash) % STANDARD_SLOT_IDS.length]!;
}

export function sponsorVisible(input: {
  placement: SponsorPlacement | undefined;
  slotId: SponsorSlotId;
  /** `undefined` means the session is still loading. */
  plan: 'free' | 'pro' | undefined;
  only?: readonly SponsorPlacement[];
  inventory: SponsorInventory | null;
}): PublicSponsor | null {
  const { placement, slotId, plan, only, inventory } = input;
  if (!placement) return null;
  if (plan !== 'free') return null;
  if (only && !only.includes(placement)) return null;
  if (!inventory) return null;

  return inventory.slots.find((entry) => entry.slot.id === slotId)?.sponsor ?? null;
}

/* ------------------------------------------------------------- fetching */

const TTL_MS = 60_000;

let cache: { at: number; value: SponsorInventory | null } | undefined;
let inflight: Promise<SponsorInventory | null> | undefined;

/**
 * One request per page load, shared by every slot. A failure is cached as
 * `null` for the same minute: a broken inventory must hide the card, not retry
 * on every navigation.
 */
export async function sponsorInventory(): Promise<SponsorInventory | null> {
  if (!serverDeployed) return null;
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.value;
  if (inflight) return inflight;

  inflight = api<SponsorInventory>('/api/sponsors')
    .then((result) => result ?? null)
    .catch(() => null)
    .then((value) => {
      cache = { at: Date.now(), value };
      inflight = undefined;
      return value;
    });

  return inflight;
}

/** The `/sponsor` page needs a live view, so it bypasses the cache once. */
export async function refreshSponsorInventory(): Promise<SponsorInventory | null> {
  cache = undefined;
  return sponsorInventory();
}

export function useSponsorInventory(): {
  inventory: SponsorInventory | null;
  loading: boolean;
  reload: () => void;
} {
  const [inventory, setInventory] = useState<SponsorInventory | null>(() => cache?.value ?? null);
  const [loading, setLoading] = useState(cache === undefined);

  const load = useCallback(() => {
    setLoading(true);
    void refreshSponsorInventory().then((value) => {
      setInventory(value);
      setLoading(false);
    });
  }, []);

  useEffect(() => {
    if (cache) {
      setInventory(cache.value);
      setLoading(false);
      return;
    }
    let cancelled = false;
    void sponsorInventory().then((value) => {
      if (cancelled) return;
      setInventory(value);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return { inventory, loading, reload: load };
}
