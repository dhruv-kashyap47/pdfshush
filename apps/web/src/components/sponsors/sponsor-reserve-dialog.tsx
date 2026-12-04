/**
 * Reserve a slot from wherever the visitor found it.
 *
 * The slot is already chosen when this opens: name, link, line and logo go
 * straight to the same checkout route the /sponsor page uses. No navigation, no
 * second form to find, and no payment details touch pdfshush.
 */

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { CONTACT_EMAIL } from '@/lib/site-info';
import type { SponsorSlotView } from '@/lib/sponsors';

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

export function SponsorReserveDialog({
  view,
  billingEnabled,
  onClose,
}: {
  view: SponsorSlotView;
  billingEnabled: boolean;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [blurb, setBlurb] = useState('');
  const [email, setEmail] = useState('');
  const [brandColor, setBrandColor] = useState('#2f9e6a');
  const [logo, setLogo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstField.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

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
        body: {
          slot: view.slot.id,
          name,
          url,
          blurb,
          email,
          brandColor,
          logo,
        },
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

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sponsor-dialog-title"
        className="relative z-10 max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-border/70 bg-card p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
              {view.slot.label} {String(view.slot.number).padStart(2, '0')}
            </p>
            <h2 id="sponsor-dialog-title" className="mt-1 text-lg font-semibold">
              Reserve this slot
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {formatUsd(view.slot.priceCents)}/month. Live the day you pay.
            </p>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
        </div>

        {!billingEnabled ? (
          <div className="mt-6 rounded-xl border border-border/70 bg-muted/30 p-4 text-sm">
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
          <form onSubmit={reserve} className="mt-6 grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="dialog-sponsor-name">Name to show</Label>
              <Input
                ref={firstField}
                id="dialog-sponsor-name"
                required
                maxLength={40}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Your product"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="dialog-sponsor-url">Link</Label>
              <Input
                id="dialog-sponsor-url"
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
                <Label htmlFor="dialog-sponsor-blurb">What it does</Label>
                <span className="text-xs tabular-nums text-muted-foreground">{blurb.length}/60</span>
              </div>
              <Input
                id="dialog-sponsor-blurb"
                required
                maxLength={60}
                value={blurb}
                onChange={(event) => setBlurb(event.target.value)}
                placeholder="Private PDF tools that never upload"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="dialog-sponsor-email">Email (for the receipt)</Label>
                <Input
                  id="dialog-sponsor-email"
                  required
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="dialog-sponsor-color">Brand colour</Label>
                <input
                  id="dialog-sponsor-color"
                  type="color"
                  value={brandColor}
                  onChange={(event) => setBrandColor(event.target.value)}
                  className="h-9 w-full cursor-pointer rounded-md border border-input bg-transparent p-1"
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="dialog-sponsor-logo">Logo (optional)</Label>
              <input
                id="dialog-sponsor-logo"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                onChange={onLogo}
                className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-2 file:text-sm file:font-medium file:text-foreground"
              />
            </div>
            <Button type="submit" disabled={busy} className="mt-1">
              {busy ? 'Opening checkout…' : `Continue to payment (${formatUsd(view.slot.priceCents)}/month)`}
            </Button>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Payment by Dodo Payments. Questions?{' '}
              <a className="underline underline-offset-4" href={`mailto:${CONTACT_EMAIL}`}>
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}
