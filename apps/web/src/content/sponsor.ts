/**
 * Sponsor copy shared by the SPA and the prerenderer.
 *
 * The FAQ appears twice by design: once as React on mount, and once as static
 * HTML plus `FAQPage` JSON-LD for a crawler that never runs JavaScript. Keeping
 * one array means the two can never disagree, which the SEO audit checks.
 */

export interface SponsorFaq {
  q: string;
  a: string;
}

export const SPONSOR_FAQ: readonly SponsorFaq[] = [
  {
    q: 'Is this an ad network?',
    a: 'No scripts, no pixels, no tracking. Your card is a labelled link rendered by pdfshush.',
  },
  {
    q: 'Where does my card appear?',
    a: 'All twelve cards sit between the hero and social proof on the home page. Six Featured in the gold row, six Standard in the silver row. Each slot is its own position.',
  },
  {
    q: 'What content is refused?',
    a: 'Document-uploading tools, fake download buttons and misleading claims.',
  },
  {
    q: 'How do I cancel or change the card?',
    a: 'Cancel anytime from your Dodo receipt. The card stays live until the paid month ends. Email us to change the logo or line.',
  },
] as const;

/** The crawlable body of `/sponsor`, minus the FAQ block the prerenderer adds. */
export const SPONSOR_STATIC_BODY = `
<p>pdfshush is a free PDF toolkit that runs entirely in the browser. Every tool is free, no account is required, and no document is uploaded.</p>
<p><strong>Twelve sponsor slots.</strong> All twelve cards sit between the hero and social proof on the home page: six Featured in the gold row and six Standard in the silver row. Each slot is its own position, sold separately, with your logo, a name of up to 40 characters, a line of up to 60 characters and one link marked <code>rel="sponsored"</code>. Cards are labelled and never imitate a download button or a system notice.</p>
<p><strong>Founding rates.</strong> Featured is $39/month and Standard is $19/month, locked for twelve months for the first sponsors. Prices rise as traffic grows. Payment is handled by Dodo Payments.</p>
`;
