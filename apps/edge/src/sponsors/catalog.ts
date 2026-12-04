/**
 * The sponsor catalogue: what can be bought, for how much, and where it shows.
 *
 * This is the server's source of truth. The `/sponsor` page reads it through
 * `GET /api/sponsors` rather than keeping a second price list that could drift
 * (the same rule the plan catalogue follows for subscriptions).
 *
 * Twelve slots: six Featured and six Standard, both rows on the home page.
 * Each slot id is separately purchasable and holds one live sponsor.
 * Both tiers share their tier's Dodo product; the exact slot travels in
 * checkout metadata, so no extra products or env vars are needed.
 *
 * Prices are in cents so no floating point ever touches money.
 */

export const SPONSOR_TIERS = ['featured', 'standard'] as const;
export type SponsorTier = (typeof SPONSOR_TIERS)[number];

export type SponsorSlotId =
  | `featured-${1 | 2 | 3 | 4 | 5 | 6}`
  | `standard-${1 | 2 | 3 | 4 | 5 | 6}`;

export type SponsorStatus = 'draft' | 'active' | 'cancelled' | 'expired';

export interface SponsorSlotDef {
  id: SponsorSlotId;
  tier: SponsorTier;
  number: number;
  label: string;
  /** Founding rate, locked for 12 months. Raise after ~10k sessions. */
  priceCents: number;
  currency: 'USD';
  /** Where the card renders. One slot owns one surface position. */
  placement: string;
  summary: string;
}

const POSITIONS = [1, 2, 3, 4, 5, 6] as const;

export const SPONSOR_SLOTS_PER_TIER = POSITIONS.length;

function buildSlots(
  tier: SponsorTier,
  priceCents: number,
  surface: string,
  summary: string,
): readonly SponsorSlotDef[] {
  return POSITIONS.map((number) => ({
    id: `${tier}-${number}` as SponsorSlotId,
    tier,
    number,
    label: tier === 'featured' ? 'Featured' : 'Standard',
    priceCents,
    currency: 'USD' as const,
    placement: `${surface}, position ${number} of ${SPONSOR_SLOTS_PER_TIER}`,
    summary,
  }));
}

export const SPONSOR_SLOTS: readonly SponsorSlotDef[] = [
  ...buildSlots(
    'featured',
    3_900,
    'The home page, featured row, between the hero and social proof',
    'Your brand on the busiest page on the site. The most visible placement we sell.',
  ),
  ...buildSlots(
    'standard',
    1_900,
    'The home page, standard row, between the hero and social proof',
    'Your brand on the home page, reaching every free visitor.',
  ),
];

export const SPONSOR_BLURB_MAX = 60;
export const SPONSOR_NAME_MAX = 40;
export const SPONSOR_URL_MAX = 300;
export const SPONSOR_EMAIL_MAX = 200;
export const SPONSOR_LOGO_MAX_BYTES = 64 * 1024;

export const SPONSOR_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] as const;

export function sponsorSlot(id: unknown): SponsorSlotDef | undefined {
  if (typeof id !== 'string') return undefined;
  return SPONSOR_SLOTS.find((slot) => slot.id === id);
}

export function slotsForTier(tier: SponsorTier): readonly SponsorSlotDef[] {
  return SPONSOR_SLOTS.filter((slot) => slot.tier === tier);
}

/** The tier a slot id belongs to, for picking the Dodo product. */
export function tierOfSlot(id: unknown): SponsorTier | undefined {
  return sponsorSlot(id)?.tier;
}
