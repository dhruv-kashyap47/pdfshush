/**
 * The sponsorship page.
 *
 * Twelve self-serve slots: six Featured and six Standard, all on the home page.
 * The grids can be reserved in place through the
 * dialog; the form here is the same checkout for people who came straight here.
 *
 * Checkout is Dodo's hosted page. When billing is not configured, the page
 * degrades to an email address instead of a button that lands on a 503.
 */

import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SponsorShowcase } from '@/components/sponsors/sponsor-showcase';
import { api, ApiError } from '@/lib/api';
import { SPONSOR_FAQ } from '@/content/sponsor';
import { usePageHead } from '@/seo/head';
import { breadcrumbSchema, faqPageSchema, webPageSchema } from '@/seo/schema';
import { SITE_ORIGIN } from '@/seo/site';
import { CONTACT_EMAIL } from '@/lib/site-info';
import {
  FALLBACK_SLOT_VIEWS,
  slotViews,
  useSponsorInventory,
  type SponsorSlotId,
} from '@/lib/sponsors';

const TITLE = 'Sponsor PDFShush | Twelve Slots, Founding Rates From $19/mo';
const DESCRIPTION =
  'Put your brand in front of people who care about document privacy. Twelve first-party sponsor slots from $19/month. Founding rates locked for twelve months.';

const DONATION_AMOUNTS = [300, 1000, 2500] as const;
const PRESET_AMOUNTS: readonly number[] = DONATION_AMOUNTS;

function formatUsd(cents: number): string {
  return `$${Math.round(cents / 100)}`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(file);
  });
}

export function SponsorPage() {
  const [params] = useSearchParams();
  const { inventory, loading } = useSponsorInventory();
  const status = params.get('status');
  const sponsorId = params.get('sponsor');
  const [checkoutState, setCheckoutState] = useState<
    'checking' | 'pending' | 'live' | 'closed' | 'unknown'
  >('checking');

  // A return URL is only a hint. Poll the sponsor's public status endpoint so
  // the page reports what the verified webhook actually did.
  useEffect(() => {
    if (!sponsorId) return;
    let cancelled = false;
    let tries = 0;
    let timer = 0;
    const check = async () => {
      try {
        const result = await api<{ status: string }>(
          `/api/sponsors/${encodeURIComponent(sponsorId)}/status`,
        );
        if (cancelled) return;
        if (!result) throw new Error('No status returned.');
        if (result.status === 'active') {
          setCheckoutState('live');
          return;
        }
        if (result.status === 'cancelled' || result.status === 'expired') {
          setCheckoutState('closed');
          return;
        }
        setCheckoutState('pending');
      } catch {
        if (!cancelled) setCheckoutState('unknown');
      }
      tries += 1;
      if (!cancelled && tries < 20) timer = window.setTimeout(check, 3_000);
    };
    timer = window.setTimeout(check, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sponsorId]);

  // Footer links and Dodo return URLs land on `#donate`. The router leaves hash
  // targets to the page that owns them, so this page owns this one.
  useEffect(() => {
    const id = window.location.hash.replace(/^#/, '');
    if (!id) return;
    const timer = window.setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const allViews = useMemo(
    () => slotViews(inventory, FALLBACK_SLOT_VIEWS.map((view) => view.slot.id)),
    [inventory],
  );

  const [selected, setSelected] = useState<SponsorSlotId>('featured-2');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [blurb, setBlurb] = useState('');
  const [email, setEmail] = useState('');
  const [brandColor, setBrandColor] = useState('#2f9e6a');
  const [logo, setLogo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [donation, setDonation] = useState<number>(1000);
  const [donorEmail, setDonorEmail] = useState('');
  const [donating, setDonating] = useState(false);

  const billingEnabled = inventory?.billing.sponsor ?? false;
  const chosen = allViews.find((entry) => entry.slot.id === selected) ?? allViews[0]!;
  const successMessage = sponsorId
    ? {
        checking: 'Checking your payment…',
        pending: 'Payment received. Your card goes live as soon as payment is confirmed.',
        live: 'Payment confirmed. Your card is live.',
        closed: 'That payment did not go through. Nothing was charged.',
        unknown: 'We could not check the payment status. Refresh this page shortly.',
      }[checkoutState]
    : 'Payment received. Your card goes live within a minute.';

  // Move off a taken slot instead of showing a disabled button for one already
  // sold to somebody else.
  useEffect(() => {
    if (!inventory) return;
    const current = inventory.slots.find((entry) => entry.slot.id === selected);
    if (current?.available) return;
    const open = inventory.slots.find((entry) => entry.available);
    if (open) setSelected(open.slot.id);
  }, [inventory, selected]);

  usePageHead({
    title: TITLE,
    description: DESCRIPTION,
    route: '/sponsor',
    keywords: ['sponsor pdfshush', 'pdf tool sponsorship', 'privacy friendly sponsorship'],
    jsonLd: [
      webPageSchema({ name: TITLE, description: DESCRIPTION, route: '/sponsor' }, SITE_ORIGIN),
      breadcrumbSchema(
        [
          { name: 'Home', route: '/' },
          { name: 'Sponsor', route: '/sponsor' },
        ],
        SITE_ORIGIN,
      ),
      faqPageSchema(
        SPONSOR_FAQ.map((entry) => ({ question: entry.q, answer: entry.a })),
        SITE_ORIGIN,
        '/sponsor',
      ),
    ],
  });

  async function onLogo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 64 * 1024) {
      toast.error('Logo must be 64 KB or smaller.');
      event.target.value = '';
      return;
    }
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) {
      toast.error('Logo must be PNG, JPG, WebP or SVG.');
      event.target.value = '';
      return;
    }
    setLogo(await readFileAsDataUrl(file));
  }

  async function reserve(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const result = await api<{ url: string }>('/api/sponsors/checkout', {
        method: 'POST',
        body: { slot: selected, name, url, blurb, email, brandColor, logo },
      });
      if (!result?.url) throw new Error('The checkout did not return a link.');
      window.location.assign(result.url);
    } catch (error) {
      const message =
        error instanceof ApiError && error.code === 'slot_taken'
          ? 'Someone reserved that slot first. Pick another one.'
          : error instanceof Error
            ? error.message
            : 'Could not start checkout.';
      toast.error(message);
      setBusy(false);
    }
  }

  async function donate(event: FormEvent) {
    event.preventDefault();
    if (donating) return;
    setDonating(true);
    try {
      const result = await api<{ url: string }>('/api/billing/donate', {
        method: 'POST',
        body: { amountCents: donation, email: donorEmail },
      });
      if (!result?.url) throw new Error('The checkout did not return a link.');
      window.location.assign(result.url);
    } catch (error) {
      const message =
        error instanceof ApiError && error.code === 'billing_disabled'
          ? 'Donations open shortly. Thank you for the thought.'
          : error instanceof Error
            ? error.message
            : 'Could not start checkout.';
      toast.error(message);
      setDonating(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-14 sm:px-6 lg:px-8">
      <p className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
        Sponsorship
      </p>
      <h1 className="mt-2 max-w-3xl text-3xl font-bold tracking-tight sm:text-4xl">
        Put your product in front of people who care where their files go.
      </h1>
      {status === 'success' ? (
        <p className="mt-6 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          {successMessage}
        </p>
      ) : null}
      {status === 'cancelled' ? (
        <p className="mt-6 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          Checkout cancelled. Nothing was charged.
        </p>
      ) : null}
      {status === 'thanks' ? (
        <p className="mt-6 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          Thank you. That keeps the tools free.
        </p>
      ) : null}

      <section id="slots" className="mt-14 scroll-mt-20">
        <h2 className="text-xl font-semibold tracking-tight">Twelve slots, founding rates</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Six Featured and six Standard, all on the home page. Rates locked for twelve months.
        </p>
        <div className="mt-8 grid gap-10">
          <SponsorShowcase tier="featured" />
          <SponsorShowcase tier="standard" />
        </div>
        {loading ? (
          <p className="mt-3 text-xs text-muted-foreground">Checking availability…</p>
        ) : null}
      </section>

      <section id="reserve" className="mt-14 scroll-mt-20">
        <h2 className="text-xl font-semibold tracking-tight">Reserve a slot</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Pay by card. Your card goes live the same day and renews monthly until you cancel.
        </p>

        {!billingEnabled ? (
          <div className="mt-6 rounded-xl border border-border/70 bg-muted/30 p-5 text-sm">
            <p className="font-medium">Checkout is not switched on yet.</p>
            <p className="mt-1 text-muted-foreground">
              Email{' '}
              <a className="underline underline-offset-4" href={`mailto:${CONTACT_EMAIL}`}>
                {CONTACT_EMAIL}
              </a>{' '}
              with the slot you want and we will reserve it manually.
            </p>
          </div>
        ) : (
          <form onSubmit={reserve} className="mt-6 grid gap-5 rounded-2xl border border-border/70 p-6">
            <div className="grid gap-1.5">
              <Label htmlFor="sponsor-slot">Slot</Label>
              <select
                id="sponsor-slot"
                value={selected}
                onChange={(event) => setSelected(event.target.value as SponsorSlotId)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
              >
                {allViews.map((view) => (
                  <option key={view.slot.id} value={view.slot.id} disabled={!view.available}>
                    {view.slot.label} {String(view.slot.number).padStart(2, '0')} ·{' '}
                    {formatUsd(view.slot.priceCents)}/month
                    {view.available ? '' : ' · taken'}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="sponsor-name">Name to show</Label>
              <Input
                id="sponsor-name"
                required
                maxLength={40}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Your product"
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="sponsor-url">Link</Label>
              <Input
                id="sponsor-url"
                required
                type="url"
                inputMode="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://example.com"
              />
            </div>

            <div className="grid gap-1.5">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="sponsor-blurb">What it does</Label>
                <span className="text-xs tabular-nums text-muted-foreground">{blurb.length}/60</span>
              </div>
              <Input
                id="sponsor-blurb"
                required
                maxLength={60}
                value={blurb}
                onChange={(event) => setBlurb(event.target.value)}
                placeholder="Private PDF tools that never upload"
              />
            </div>

            <div className="grid gap-5 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="sponsor-email">Email (for the receipt)</Label>
                <Input
                  id="sponsor-email"
                  required
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sponsor-color">Brand colour</Label>
                <input
                  id="sponsor-color"
                  type="color"
                  value={brandColor}
                  onChange={(event) => setBrandColor(event.target.value)}
                  className="h-9 w-full cursor-pointer rounded-md border border-input bg-transparent p-1"
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="sponsor-logo">Logo (optional)</Label>
              <input
                id="sponsor-logo"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                onChange={onLogo}
                className="block w-full text-sm text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-2 file:text-sm file:font-medium file:text-foreground"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-5">
              <p className="text-sm text-muted-foreground">
                {chosen.slot.label} {String(chosen.slot.number).padStart(2, '0')} ·{' '}
                {formatUsd(chosen.slot.priceCents)}/month
              </p>
              <Button type="submit" disabled={busy || !chosen.available}>
                {busy
                  ? 'Opening checkout…'
                  : `Continue to payment (${formatUsd(chosen.slot.priceCents)}/month)`}
              </Button>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Payment by Dodo Payments. Questions?{' '}
              <a className="underline underline-offset-4" href={`mailto:${CONTACT_EMAIL}`}>
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          </form>
        )}
      </section>

      <section id="donate" className="mt-14 scroll-mt-20">
        <h2 className="text-xl font-semibold tracking-tight">Or just buy us a coffee</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Keep the tools free with a one-time donation.
        </p>

        <form
          onSubmit={donate}
          className="mt-6 grid gap-4 rounded-2xl border border-border/70 p-6 sm:max-w-xl"
        >
          <div className="flex flex-wrap gap-2">
            {DONATION_AMOUNTS.map((amount) => (
              <Button
                key={amount}
                type="button"
                variant={donation === amount ? 'default' : 'outline'}
                onClick={() => setDonation(amount)}
              >
                {formatUsd(amount)}
              </Button>
            ))}
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">$</span>
              <Input
                aria-label="Custom amount in dollars"
                type="number"
                min={1}
                max={500}
                placeholder="Custom"
                value={PRESET_AMOUNTS.includes(donation) ? '' : Math.round(donation / 100)}
                onChange={(event) => {
                  const dollars = Number(event.target.value);
                  setDonation(
                    Number.isFinite(dollars) && dollars > 0
                      ? Math.min(50_000, Math.max(100, Math.round(dollars * 100)))
                      : 100,
                  );
                }}
                className="w-24"
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="donor-email">Email (for the receipt)</Label>
            <Input
              id="donor-email"
              required
              type="email"
              value={donorEmail}
              onChange={(event) => setDonorEmail(event.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">No account needed.</p>
            <Button type="submit" disabled={donating}>
              {donating ? 'Opening checkout…' : `Donate ${formatUsd(donation)}`}
            </Button>
          </div>
        </form>
      </section>

      <section className="mt-14">
        <h2 className="text-xl font-semibold tracking-tight">Questions</h2>
        <dl className="mt-6 space-y-6">
          {SPONSOR_FAQ.map((entry) => (
            <div key={entry.q}>
              <dt className="text-sm font-semibold">{entry.q}</dt>
              <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{entry.a}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
