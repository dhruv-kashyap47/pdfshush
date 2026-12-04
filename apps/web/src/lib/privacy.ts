import { toast } from 'sonner';

/**
 * One-time-per-session "this ran on your device" confirmation, shown on the
 * first success screen of the session. Part of the cross-pollination funnel:
 * users who came for one tool learn that every tool works this way.
 */
let announced = false;

export function announceLocalProcessing(pageCount?: number, local = true): void {
  if (announced) return;
  announced = true;
  const subject =
    pageCount === undefined
      ? 'File processed'
      : `${pageCount.toLocaleString()} page${pageCount === 1 ? '' : 's'} processed`;
  // Never claim "0 bytes uploaded" for an AI job: even BYOK sends the selected
  // text to the provider, and managed mode also passes it through our Worker.
  const receipt = local
    ? `${subject} on this device · 0 bytes uploaded`
    : `${subject} · document text left this device for AI processing`;
  toast.info(receipt, { duration: 6000 });
}

/** Test-only: the one-time notice is module state, so a suite needs a reset. */
export function resetLocalProcessingAnnouncement(): void {
  announced = false;
}
