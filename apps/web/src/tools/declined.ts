/**
 * The parity-debt decisions (PLAN.md §31.5, M5.7).
 *
 * These seven URLs stay reachable, but the pages say **coming soon** and explain
 * the real blocker. They are not an indefinite "in development": there is no
 * date and no email capture. Each names the closest live path instead. When a
 * tool ships, its entry moves to `LIVE` in the registry and this record loses a
 * row; the test next to this file fails if a non-live tool has no reason.
 */

export interface DeclinedCopy {
  what: string;
  why: string;
  alternative?: { slug: string; note: string } | { note: string };
}

export const DECLINED_COPY: Record<string, DeclinedCopy> = {
  'sign-workflow': {
    what: 'would send a document to several signers in order, then file the completed copy.',
    why: 'Routing needs accounts, stored documents, email delivery and an audit trail — a server product with a retention policy, not something a tab can honestly promise.',
    alternative: {
      slug: 'fill-sign',
      note: 'signs locally with a drawn or typed signature, and the file never leaves the browser.',
    },
  },
};
