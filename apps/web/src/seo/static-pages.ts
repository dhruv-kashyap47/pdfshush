/**
 * Head metadata for the static information routes.
 *
 * The prerenderer emits the same values in the static HTML a crawler receives;
 * this map keeps SPA navigation from leaving the previous page's title in the
 * tab. When one of these strings changes, update both this file and the route
 * entry in `build/prerender.ts` (the SEO audit checks the built output).
 */

export interface StaticPageHead {
  title: string;
  description: string;
  image: string;
  imageAlt: string;
  keywords: string[];
  indexable?: boolean;
}

export const STATIC_PAGE_META: Record<string, StaticPageHead> = {
  // `/workflows` is a legacy archived URL with its own noindex page. It
  // deliberately has no entry here: the page owns its head (including the
  // no-canonical rule), and giving it "live workflow" metadata is what made a
  // crawler see several identities for one URL.
  '/trust': {
    title: 'How PDFShush Proves Privacy – Live Proof | PDFShush',
    description:
      'The Content-Security-Policy is part of the build, the service worker is versioned, and the trust page runs a live proof with zero body-bearing requests.',
    image: '/og/home.png',
    imageAlt: 'How PDFShush proves that PDF files are not uploaded',
    keywords: ['private pdf tools in browser', 'pdf privacy', 'no upload pdf tools'],
  },
  '/verify': {
    title: 'Verify a Redacted PDF – SHA-256 Receipt | PDFShush',
    description:
      'Run the same independent verifier the Redact tool uses on any PDF and get a SHA-256 receipt of the exact bytes it checked, plus what it could not check.',
    image: '/og/home.png',
    imageAlt: 'PDFShush redaction verifier with a SHA-256 receipt',
    keywords: ['verify redacted pdf', 'pdf redaction verifier', 'sha256 pdf'],
  },
  '/privacy': {
    title: 'Privacy Policy – Files Stay on Your Device | PDFShush',
    description:
      'How PDFShush handles your data: what stays in the browser, the narrow cases where data can leave it, and how to remove local history, drafts and signatures.',
    image: '/og/home.png',
    imageAlt: 'PDFShush privacy policy – PDF tools that run in your browser',
    keywords: ['pdfshush privacy', 'private pdf tools', 'pdf tools no upload'],
  },
  '/terms': {
    title: 'Terms of Use – Free, Open Source PDF Tools | PDFShush',
    description:
      'The plain-language terms for using PDFShush: free, open source, provided as-is, with your documents always staying yours and no account is ever required.',
    image: '/og/home.png',
    imageAlt: 'PDFShush terms of use',
    keywords: ['pdfshush terms', 'free pdf tools terms'],
  },
  '/about': {
    title: 'About PDFShush – Free, Private, Open-Source PDF Tools',
    description:
      'Why PDFShush exists: ordinary PDF tasks should not require uploading the document. An independent, open-source workspace with 54 live tools you can audit.',
    image: '/og/home.png',
    imageAlt: 'About PDFShush – an open-source PDF workspace',
    keywords: ['about pdfshush', 'open source pdf tools', 'private pdf workspace'],
  },
  '/contact': {
    title: 'Contact PDFShush – Support and Security | PDFShush',
    description:
      'Email foundersoffice@proton.me, open a GitHub issue for a reproducible bug, or use the private security advisory form for a security vulnerability report.',
    image: '/og/home.png',
    imageAlt: 'Contact PDFShush',
    keywords: ['contact pdfshush', 'pdfshush support'],
  },
  '/sponsor': {
    title: 'Sponsor PDFShush | Twelve Slots, Founding Rates From $19/mo',
    description:
      'Put your brand in front of people who care about document privacy. Twelve first-party sponsor slots from $19/month. Founding rates locked for twelve months.',
    image: '/og/home.png',
    imageAlt: 'Sponsor PDFShush first-party sponsor slots',
    keywords: ['sponsor pdfshush', 'pdf tool sponsorship', 'privacy friendly sponsorship'],
  },
  '/pricing': {
    title: 'Pricing: Free PDF Tools, Pro AI from $6/month | PDFShush',
    description:
      'Every PDF tool is free and runs in your browser. Pro adds 500 managed AI messages a month for $6, or $48 a year. Prices exclude tax. Dodo handles checkout.',
    image: '/og/home.png',
    imageAlt: 'PDFShush pricing: free tools, Pro for more managed AI',
    keywords: ['pdfshush pricing', 'pdf tools price', 'pro pdf subscription'],
  },
  '/status': {
    title: 'Service Status – All Client PDF Tools Online | PDFShush',
    description:
      'The static app and all 54 live PDF tools are operational. Workflows, the REST API and MCP are archived with the server tier and explained on their permanent pages. No login is needed.',
    image: '/og/home.png',
    imageAlt: 'PDFShush service status',
    keywords: ['pdfshush status', 'pdf tools status'],
  },
  '/account': {
    title: 'Account – Optional Sync for Free PDF Tools | PDFShush',
    description:
      'Accounts are optional. Every client-side PDF tool works without one; an account only syncs preferences and workflow recipes. No document is ever uploaded.',
    image: '/og/home.png',
    imageAlt: 'Optional PDFShush account',
    keywords: ['pdfshush account'],
    indexable: false,
  },
};
