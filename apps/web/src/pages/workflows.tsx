import { Link } from 'react-router-dom';
import { InfoPage, InfoSection } from '@/components/layout/info-page';
import { usePageHead } from '@/seo/head';

/**
 * Legacy `/workflows` URL.
 *
 * The workflow runner was archived with the server tier. This URL used to
 * redirect through React after the prerendered document had already returned
 * 200, so a rendered crawl saw two identities (and GSC reported it as "Page
 * with redirect"). It is now a single stable noindex document: the archive
 * notice is the page, and it points at the permanent tool page.
 */
export function WorkflowsPage() {
  usePageHead({
    title: 'PDF Workflows Moved - Archived on This Deployment | PDFShush',
    description:
      'The workflow runner moved to its permanent page because the server tier is archived. It explains why and points at Batch run, which runs in your browser.',
    route: '/workflows',
    image: '/og/workflows.png',
    imageAlt: 'PDFShush workflows archive notice',
    keywords: ['pdf workflow', 'automate pdf tasks', 'pdf pipeline'],
    indexable: false,
  });

  return (
    <InfoPage
      eyebrow="Archived"
      title="PDF Workflows - Archived"
      summary="Workflow recipes are not available on this deployment. Every individual PDF tool still runs in your browser."
    >
      <InfoSection id="why" title="Why this page is here">
        <p>
          The workflow runner needed a server job queue, which was archived with the server tier.
          Keeping this URL explains what happened instead of showing a broken builder or a dead
          link.
        </p>
        <p>
          It is not a search result: the page is <code>noindex, follow</code> and is deliberately
          absent from the sitemap.
        </p>
      </InfoSection>

      <InfoSection id="next" title="What to use instead">
        <p>
          <Link
            className="font-medium text-foreground underline underline-offset-4"
            to="/tools/workflows"
          >
            The permanent workflows page
          </Link>{' '}
          names Batch run as the closest working path. Batch run processes many files at once,
          entirely in your browser.
        </p>
        <p>
          <Link
            className="font-medium text-foreground underline underline-offset-4"
            to="/#all-tools"
          >
            Browse all live PDF tools
          </Link>{' '}
          to pick the single-step tool you need.
        </p>
      </InfoSection>
    </InfoPage>
  );
}
