# Google indexing remediation — 2026-12-07

## 0. Data limitation (read first)

The supplied Search Console export is still aggregate coverage data, not a URL
list:

| File | Content |
| --- | --- |
| `Chart.csv` | daily `Not indexed` / `Indexed` / `Impressions` counts only |
| `Critical issues.csv` | 4 reasons and page counts only |
| `Metadata.csv` | one row: `Sitemap: All known pages` |
| `Non-critical issues.csv` | one reason with `0` pages |

**No URL appears in any file.** Search Console's own UI says `Last update:
04/12/2026`, i.e. the snapshot predates the 2026-12-04 remediation deploy. The
16 not-indexed URLs are exactly the four buckets below (8 + 5 + 1 + 2), which
is why the fixes below are template-level and the verification is honest:
code/build verified, Google re-crawl still pending.

To get a true URL-level report, export GSC → Pages with the URL column, or use
the Search Console API (`searchanalytics.query`, `dimensions=["page"]`).

## 1. Summary table

| GSC reason | URLs | Sample URL | URL pattern |
| --- | ---: | --- | --- |
| Alternative page with proper canonical tag | 8 | *(not supplied)* | legacy/unmatched paths served by the old SPA fallback; 404s with the homepage canonical; noindex pages carrying self-canonicals |
| Page with redirect | 5 | *(not supplied)* | `/workflows` (old client redirect); trailing-slash and `.html` variants (`/tools/x/`, `/tools/x.html`) |
| Blocked by robots.txt | 1 | *(not supplied)* | `/api/*` (the only disallow left), including `/api/sponsors/:id/logo` images |
| Crawled - currently not indexed | 2 | *(not supplied)* | thin/overlapping landing pages (e.g. `/pdf-converter`, `/pdf-tools-no-signup`, `/pdf-tools-for-exam-forms`) |
| Indexed, though blocked by robots.txt | 0 | n/a | resolved: `/account` is crawlable and noindex |

## 2. Root cause → fix → files

| Issue group | Root cause | Change |
| --- | --- | --- |
| Stale deploy (all buckets) | `apps/web/dist` in the checkout was built 2026-11-29, before the 12-04 fix: it still had `Disallow: /account` and a `404.html` with the homepage canonical. A deploy from that directory re-creates the regression. | Rebuilt `dist`; `pnpm deploy` now runs `pnpm seo:audit` after `pnpm build`, so a stale or broken build cannot deploy. `package.json` |
| Alternative page with proper canonical tag | Noindex URLs (`/workflows`, `/account`, four archived tools, the 404) emitted `<link rel="canonical">` + `hreflang` pointing at themselves. A 404 is not a canonical page. | Canonical and hreflang are emitted only for indexable routes, in both the prerender (`apps/web/build/prerender.ts`) and SPA head (`apps/web/src/seo/head.ts`). 404/archived pages now carry `noindex` and no canonical. |
| Page with redirect | `/workflows` returned a 200 prerendered document but React then replaced it with `/tools/workflows`; a rendered crawl saw two identities. | Removed the client-side redirect. `/workflows` is now a stable noindex archive page with a link to the permanent tool page. `apps/web/src/pages/workflows.tsx`, `apps/web/src/App.tsx` |
| Blocked by robots.txt | `Disallow: /api/` blocks the first-party sponsor logo image rendered by `sponsor-slot.tsx`. No HTML page exists under `/api/`. | Kept `Disallow: /api/` but added `Allow: /api/sponsors/*/logo`. `apps/web/build/robots.ts` |
| Crawled - currently not indexed | Thin/overlapping landing pages; no URL supplied to identify which two. | No page deleted. Flagged in §3 for a URL-level re-check; the pages remain indexable and linked, with differentiated copy from the 12-04 pass. |
| Staging soft-404 risk | Staging used `not_found_handling: "single-page-application"`. | Aligned with production: `"404-page"`. `wrangler.staging.jsonc`, `wrangler.staging.jsonc.example` |
| Regression guard | The audit did not assert that sitemap URLs are indexable/canonical, or that noindex pages omit canonicals. | Added those checks, plus no trailing slash / `.html` / query strings in the sitemap, unique URLs, and canonical-origin checks. `scripts/seo-audit.mjs` |

## 3. What could not be fixed from code

1. **The 5 redirect URLs are external/legacy spellings.** Sitemap and every
   internal link use the canonical slash-free URL (verified by crawling all 100
   sitemap pages: 114 unique links, zero suspicious). `/tools/x/` and
   `/tools/x.html` are 307s produced by Cloudflare `auto-trailing-slash`.
   Nothing in the repo links to them. Options: ignore (harmless), or add
   Cloudflare Bulk Redirects for the specific legacy spellings if they matter.
2. **The 2 "Crawled - currently not indexed" URLs need URL-level data.** Export
   the URL column, then either strengthen those two pages with unique first-hand
   content or consolidate one into its canonical counterpart. No page was
   deleted.
3. **www / http normalization lives in Cloudflare, not this repo.** The
   `reach` suite verifies `www → apex` 301 with path and query preserved.
4. **GSC's index is stale.** The report is dated 04/12/2026, before the fixes
   were deployed. Only Google can update the buckets.

## 4. Verification performed

- `pnpm build` — 106 routes prerendered, 100 in the sitemap, no errors.
- `pnpm seo:audit` — PASS: 100 unique canonicals, 100/100 sitemap URLs resolve,
  noindex pages have no canonical/hreflang, sitemap contains no noindex,
  redirect-shaped, or query URLs.
- `pnpm --filter @pdfshush/web test` — 462 tests pass.
- `node tests/e2e/reach.mjs` — all checks pass, including `/workflows` stable
  noindex, `/account` no canonical, sponsor-logo allow rule, all 54 live tools.
- `E2E_BASE_URL=http://localhost:4173 node tests/e2e/smoke.mjs` — all checks
  pass, including the new `/workflows` assertion.
- `node scripts/check-deploy-config.mjs` — OK.
- Live production check (2026-12-07): all 100 sitemap URLs return 200 with a
  self-referencing canonical and `index, follow`; no X-Robots-Tag; 404 paths
  return real 404s.

## 5. After-deploy checklist

1. `pnpm deploy` (the build + audit now run first).
2. Search Console → Sitemaps → resubmit `https://pdfshush.com/sitemap.xml`.
3. Search Console → Page indexing → each issue → **Validate Fix**.
4. URL Inspection → **Request Indexing** for the home page, `/compress-pdf`,
   `/merge-pdf`, `/tools/merge-pdf`, `/guides`, and the newest guide.
5. Monitor for 2–4 weeks:
   - "Page with redirect" should fall as old slash/`.html` links age out.
   - "Alternative page with proper canonical tag" should fall as the new 404
     and noindex documents are re-crawled.
   - "Blocked by robots.txt" should reach 0 after the sponsor-logo allow rule.
   - "Crawled - currently not indexed" needs the URL-level export before any
     content decision.
6. If any bucket grows again, first check that `apps/web/dist/robots.txt` and
   `apps/web/dist/404.html` are the fresh ones (`pnpm seo:audit` fails loudly).
