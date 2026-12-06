import { describe, expect, it } from 'vitest';
import {
  FEATURED_SLOT_IDS,
  STANDARD_SLOT_IDS,
  slotsForTier,
  sponsorPlacementFor,
  sponsorVisible,
  standardSlotForPath,
  type SponsorInventory,
  type SponsorSlotDef,
} from './sponsors';

function def(id: SponsorSlotDef['id'], tier: SponsorSlotDef['tier']): SponsorSlotDef {
  return {
    id,
    tier,
    number: Number(id.split('-')[1]),
    label: tier === 'featured' ? 'Featured' : 'Standard',
    priceCents: tier === 'featured' ? 3900 : 1900,
    currency: 'USD',
    placement: 'Test placement',
    summary: 'Test.',
  };
}

const SPONSOR = {
  id: 'spn_1',
  name: 'Acme',
  url: 'https://acme.example',
  blurb: 'Private PDF tools',
  brandColor: '#2f9e6a',
  hasLogo: true,
};

const INVENTORY: SponsorInventory = {
  slots: [
    { slot: def('featured-1', 'featured'), available: false, sponsor: SPONSOR },
    { slot: def('standard-1', 'standard'), available: false, sponsor: SPONSOR },
  ],
  billing: { enabled: true, sponsor: true },
};

describe('sponsorPlacementFor', () => {
  it('allowlists exactly the three content surfaces', () => {
    expect(sponsorPlacementFor('/')).toBe('home');
    expect(sponsorPlacementFor('/guides')).toBe('guides');
    expect(sponsorPlacementFor('/guides/redact-a-pdf')).toBe('article');
  });

  it('returns nothing for tools, results, checkout and account', () => {
    for (const path of [
      '/tools/merge-pdf',
      '/account',
      '/sponsor',
      '/privacy',
      '/guides/redact-a-pdf/extra',
      '/checkout',
    ]) {
      expect(sponsorPlacementFor(path), path).toBeUndefined();
    }
  });
});

describe('twelve slots', () => {
  it('has six Featured and six Standard slots', () => {
    expect(FEATURED_SLOT_IDS).toHaveLength(6);
    expect(STANDARD_SLOT_IDS).toHaveLength(6);
    expect(slotsForTier('featured', null)).toHaveLength(6);
    expect(slotsForTier('standard', null)).toHaveLength(6);
  });

  it('picks a stable Standard slot for each article', () => {
    expect(standardSlotForPath('/guides/redact-a-pdf')).toBe(
      standardSlotForPath('/guides/redact-a-pdf'),
    );
    expect(STANDARD_SLOT_IDS).toContain(standardSlotForPath('/guides/redact-a-pdf'));
  });
});

describe('sponsorVisible', () => {
  it('shows the sponsor in the requested slot to a free visitor', () => {
    expect(
      sponsorVisible({
        placement: 'home',
        slotId: 'featured-1',
        plan: 'free',
        inventory: INVENTORY,
      })?.id,
    ).toBe('spn_1');
  });

  it('never shows a card to Pro', () => {
    expect(
      sponsorVisible({
        placement: 'home',
        slotId: 'featured-1',
        plan: 'pro',
        inventory: INVENTORY,
      }),
    ).toBeNull();
  });

  it('waits while the session is unknown, rather than flashing a card at Pro', () => {
    expect(
      sponsorVisible({
        placement: 'home',
        slotId: 'featured-1',
        plan: undefined,
        inventory: INVENTORY,
      }),
    ).toBeNull();
  });

  it('respects the route allowlist passed by the caller', () => {
    expect(
      sponsorVisible({
        placement: 'home',
        slotId: 'featured-1',
        plan: 'free',
        only: ['guides'],
        inventory: INVENTORY,
      }),
    ).toBeNull();
    expect(
      sponsorVisible({
        placement: 'article',
        slotId: 'standard-1',
        plan: 'free',
        only: ['article'],
        inventory: INVENTORY,
      })?.name,
    ).toBe('Acme');
  });

  it('renders nothing when the inventory is missing or the slot is empty', () => {
    expect(
      sponsorVisible({ placement: 'home', slotId: 'featured-1', plan: 'free', inventory: null }),
    ).toBeNull();
    const empty: SponsorInventory = {
      slots: [{ slot: def('featured-2', 'featured'), available: true, sponsor: null }],
      billing: { enabled: true, sponsor: true },
    };
    expect(
      sponsorVisible({
        placement: 'home',
        slotId: 'featured-2',
        plan: 'free',
        inventory: empty,
      }),
    ).toBeNull();
  });
});
