/**
 * The sponsor placements, shown as a grid of real slots.
 *
 * An occupied slot renders the sponsor's first-party card. An open slot is a
 * glowing tile that opens the reserve form in place, with that slot and its
 * price already chosen. Featured tiles glow gold, Standard tiles glow silver.
 */

import { useState } from 'react';
import { ArrowUpRight, Sparkles } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import {
  slotsForTier,
  useSponsorInventory,
  type SponsorSlotView,
  type SponsorTier,
} from '@/lib/sponsors';
import { cn } from '@/lib/utils';
import { SponsorReserveDialog } from './sponsor-reserve-dialog';
import './sponsor-showcase.css';

function formatUsd(cents: number): string {
  return `$${Math.round(cents / 100)}`;
}

function ShowcaseCard({
  view,
  tier,
  onReserve,
}: {
  view: SponsorSlotView;
  tier: SponsorTier;
  onReserve: (view: SponsorSlotView) => void;
}) {
  const { sponsor, slot } = view;
  const glow = cn('sponsor-glow', tier === 'featured' ? 'sponsor-glow--gold' : 'sponsor-glow--silver');

  if (sponsor) {
    return (
      <div className={glow}>
        <a
          href={sponsor.url}
          target="_blank"
          rel="sponsored nofollow noopener noreferrer"
          className="flex h-full min-h-26 flex-col rounded-[14px] border border-border/60 bg-card p-3 transition-colors hover:border-foreground/25"
        >
          <span className="text-[9px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
            Sponsored
          </span>
          <span className="mt-2.5 flex min-w-0 flex-1 items-start gap-2">
            {sponsor.hasLogo ? (
              <img
                src={`/api/sponsors/${sponsor.id}/logo`}
                alt=""
                width={28}
                height={28}
                loading="lazy"
                decoding="async"
                className="h-7 w-7 shrink-0 rounded-md object-contain"
              />
            ) : (
              <span
                aria-hidden="true"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted text-xs font-semibold"
                style={sponsor.brandColor ? { color: sponsor.brandColor } : undefined}
              >
                {sponsor.name.slice(0, 1).toUpperCase()}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold leading-tight">{sponsor.name}</span>
              <span className="mt-1 block text-[10px] leading-snug text-muted-foreground">
                {sponsor.blurb}
              </span>
            </span>
          </span>
          <span className="mt-2.5 flex items-center gap-1 text-[10px] font-medium text-primary">
            Visit <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
          </span>
        </a>
      </div>
    );
  }

  return (
    <div className={glow}>
      <button
        type="button"
        onClick={() => onReserve(view)}
        className="flex h-full min-h-26 w-full flex-col rounded-[14px] border border-border/60 bg-card p-3 text-left transition-colors hover:border-foreground/25"
      >
        <span className="flex items-center justify-between text-[9px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          Slot {String(slot.number).padStart(2, '0')}
          <Sparkles aria-hidden="true" className="h-3 w-3" />
        </span>
        <span className="mt-2.5 flex-1">
          <span className="block text-xs font-semibold leading-tight">Open slot</span>
          <span className="mt-1 block text-[10px] leading-snug text-muted-foreground">
            {tier === 'featured' ? 'Featured row' : 'Standard row'}
          </span>
        </span>
        <span className="mt-2.5 flex items-center justify-between text-[10px] font-medium text-primary">
          {formatUsd(slot.priceCents)}/month <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
        </span>
      </button>
    </div>
  );
}

export function SponsorShowcase({
  tier,
  className,
}: {
  tier: SponsorTier;
  className?: string;
}) {
  const { inventory } = useSponsorInventory();
  const { account, loading } = useAuth();
  const [selected, setSelected] = useState<SponsorSlotView | null>(null);

  // The existing promise holds: Pro visitors never see a sponsor placement.
  if (!loading && account?.plan === 'pro') return null;

  const views = slotsForTier(tier, inventory);

  return (
    <section
      aria-labelledby={`sponsor-showcase-${tier}`}
      className={cn('scroll-mt-20', className)}
    >
      <h2
        id={`sponsor-showcase-${tier}`}
        className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground"
      >
        {tier === 'featured' ? 'Featured sponsors' : 'Standard sponsors'}
      </h2>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-6">
        {views.map((view) => (
          <ShowcaseCard
            key={view.slot.id}
            view={view}
            tier={tier}
            onReserve={setSelected}
          />
        ))}
      </div>
      {selected ? (
        <SponsorReserveDialog
          view={selected}
          billingEnabled={inventory?.billing.sponsor ?? false}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </section>
  );
}
