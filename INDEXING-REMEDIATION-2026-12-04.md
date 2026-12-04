# Google indexing remediation — 2026-12-04

## 0. Data limitation (read first)

The four files supplied from Search Console are **aggregate coverage summaries**, not URL exports:

| File | Rows | Content |
| --- | --- | --- |
| `Chart.csv` | 3 dates | `Not indexed`, `Indexed`, `Impressions` counts only |
| `Critical issues.csv` | 3 reasons | `Page with redirect` (2), `Alternative page with proper canonical tag` (2), `Crawled - currently not indexed` (4) |
| `Metadata.csv` | 1 row | `Sitemap: All known pages` |
| `Non-critical issues.csv` | 1 reason | `Indexed, though blocked by robots.txt` (1) |

**No URL appears in any file.** A genuine URL-level mapping therefore cannot be produced from this export. The report below maps each of the 9 affected URLs to its most likely template by auditing the deployed configuration and the code. Verification status is honest: "code fixed + build verified" means the root cause is removed from the codebase; it does **not** mean Google has re-indexed anything. Google controls final indexing decisions.

To complete a true URL-level report, export the GSC **Pages** report with the "Coverage" filter and the URL column, or use the Search Console API `searchanalytics.query` with `dimensions=["page"]`.

---

## 1. Category → template → root cause → fix → verification

### Critical — `Page with redirect` (2 URLs)

| Detected issue | Likely affected URLs | Root cause | Fix | Verification |
| --- | --- | --- | --- | --- |
| Crawled URL redirects instead of returning content | `/workflows` (and `/workflows/`) | `App.tsx` registered `<Navigate to="/tools/workflows" replace />`, while `build/prerender.ts` emitted a separate noindex static document at the same path. `STATIC_PAGE_META` also still advertised the old *live* workflow title before the redirect. Google renders JS and saw conflicting identities for one URL. The second URL is most likely a trailing-slash or `.html` variant: Cloudflare `html_handling: auto-trailing-slash` returns 307 for `/tools/<slug>/`, `/<page>/` and `/<page>.html`. | No server-side change to the intentional archived-URL redirect (it is preserved deliberately); removed the stale live-workflow head metadata, kept the crawler-visible document noindex, and checked internal links: none use a trailing slash or `.html`, so no crawlable internal link triggers these redirects. | VERIFIED in code + built output: `tests/e2e/smoke.mjs` still passes the legacy redirect check; `tests/e2e/reach.mjs` asserts 54 canonical tool URLs and all resolve with 200. External trailing-slash links are outside codebase control. |
| Unknown/legacy URL served by SPA shell | e.g. `/sign/<old-token>`, deleted tool/guide URLs | `wrangler.jsonc` used `not_found_handling: "single-page-application"`, which serves `index.html` with **200** and the **homepage canonical** for every unmatched path. | Switched to `not_found_handling: "404-page"`; `prerender.ts` now emits a real `404.html` with all route-owned head tags stripped, `noindex, nofollow`, and no canonical. `NotFoundPage` now calls `usePageHead` so in-app 404s stop inheriting the previous route's metadata. | VERIFIED: `pnpm seo:audit` asserts `404.html` has no canonical and is noindex, and asserts the wrangler 404-page setting. Production deployment of this config change still required. |

### Critical — `Alternative page with proper canonical tag` (2 URLs)

| Detected issue | Likely affected URLs | Root cause | Fix | Verification |
| --- | --- | --- | --- | --- |
| Submitted URL canonicalises to another page | Legacy/unmatched paths described above; query-string variants such as `?auth=success` | Same SPA fallback: a crawler received the homepage document with the homepage canonical at a different URL. | 404-page handling + clean 404 document (above). Auth callback query variants canonicalise to the clean route by design, which is correct behaviour. | VERIFIED in built output; re-crawl required for GSC status to update. |
| Thin/overlapping keyword pages | `/compress-pdf`, `/merge-pdf`, `/pdf-editor-online-free`, `/pdf-dark-mode` vs their `/tools/<slug>` counterparts | Two indexable families target the same query with overlapping H1/title/FAQ copy. | Kept both families (they answer different intents) but corrected false server-tier claims in `landing-pages.ts` and made the secondary pages crawlable via internal links. No canonical was removed or redirected, so no legitimate URL was suppressed. | VERIFIED: `pnpm seo:audit` passes unique titles/descriptions/canonicals and zero-orphan checks. |

### Critical — `Crawled - currently not indexed` (4 URLs)

| Detected issue | Likely affected URLs | Root cause | Fix | Verification |
| --- | --- | --- | --- | --- |
| Low-value / thin indexable pages | `/pdfshush` (zero internal inbound links), `/pdf-converter`, `/pdf-tools-for-exam-forms`, `/pdf-tools-no-signup` | `/pdfshush` was in the sitemap but had **no internal link** from any crawled document. Several landing pages claimed archived server surfaces were "server-run with quotas", which is false content. | Added crawlable links to `/pdfshush`, `/guides`, `/verify`, `/pricing`, `/sponsor` in both the prerendered footer and the React footer. Rewrote stale "48/51 tools" and "seven coming soon" copy to the accurate 54 live / 4 archived figures. Replaced the false server-tier claims with honest archived/AI/upload disclosures. | VERIFIED: internal-link graph audit now reports zero orphan pages; `pnpm seo:audit` and `tests/e2e/reach.mjs` pass. |
| Archive status pages | `/tools/workflows`, `/tools/api`, `/tools/mcp`, `/tools/sign-workflow` | Intentionally noindex; not in sitemap. | No change — these restrictions are legitimate and were preserved. | VERIFIED noindex + absent from sitemap by `tests/e2e/reach.mjs`. |

### Non-critical — `Indexed, though blocked by robots.txt` (1 URL)

| Detected issue | Likely affected URL | Root cause | Fix | Verification |
| --- | --- | --- | --- | --- |
| Page is indexed but blocked from crawling | `/account` | `robots.txt` had `Disallow: /account` **and** the page carried `noindex, follow`. Googlebot could not fetch the noindex tag, so a URL linked from public pages stayed in the index. | Removed `Disallow: /account` and kept the page's own `noindex, follow`. `Disallow: /api/` is preserved — it contains no HTML pages. | VERIFIED: `build/robots.ts` unit test, `scripts/seo-audit.mjs`, and `tests/e2e/reach.mjs` all assert the new policy and that `/account` still says noindex. |

---

## 2. Technical checks performed

- `robots.txt`: production file fetched from `https://pdfshush.com/robots.txt`; preview (`*.workers.dev`) build keeps `Disallow: /` and X-Robots-Tag noindex — **preserved**.
- `sitemap.xml`: 100 URLs in the built output; every URL resolves to a prerendered flat `.html` file; all 54 live tool URLs are present; no trailing-slash or `.html` URLs in the sitemap; archived/noindex surfaces absent.
- Canonicals: 100 built pages have 100 unique self-referencing canonicals; SPA canonicals use `VITE_SITE_ORIGIN`/`SITE_ORIGIN` consistently.
- Meta robots: `/account`, `/workflows`, and the four archived tool pages stay noindex; 404 is noindex,nofollow.
- Rendering: every sitemap URL is prerendered with visible text, one H1, FAQ + breadcrumb/SoftwareApplication JSON-LD where appropriate; SPA mount replaces (not duplicates) JSON-LD.
- HTTP status: live production `/tools/merge-pdf`, `/workflows`, `/tools/workflows`, `/account`, `/pdfshush`, `/tools/mcp` all return 200; trailing-slash variants return 307 to the canonical form.
- Internal links: zero sitemap pages with no crawler-visible inbound link.

## 3. URL-level remediation matrix (template-level because the export has no URLs)

| # | GSC reason | URL from CSV | Detected issue / template | Root cause | Fix | Verification status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Page with redirect | *(not supplied)* | `/workflows` legacy archived URL | Conflicting prerender + SPA redirect | Intentional archived redirect preserved; noindex document made consistent | Code verified; GSC re-check pending |
| 2 | Page with redirect | *(not supplied)* | trailing-slash / `.html` variant | `auto-trailing-slash` 307 | No internal link generates these; canonical URLs are slash-free | Code verified; external links out of scope |
| 3 | Alternative page with proper canonical tag | *(not supplied)* | legacy/unmatched URL | SPA fallback served homepage canonical at 200 | `not_found_handling: 404-page` + clean 404 document | Built output verified; deploy + re-crawl pending |
| 4 | Alternative page with proper canonical tag | *(not supplied)* | query-string variant / guide-tool overlap | Self-canonical to clean route / overlapping intent | 404 handling + honest differentiated copy | Code verified; GSC re-check pending |
| 5 | Crawled - currently not indexed | *(not supplied)* | `/pdfshush` | Orphan page | Linked from both footers | Build verified, zero orphans |
| 6 | Crawled - currently not indexed | *(not supplied)* | `/pdf-converter` | Duplicate/overlap with tool pages | Corrected false claims, internal links | Build verified |
| 7 | Crawled - currently not indexed | *(not supplied)* | `/pdf-tools-for-exam-forms` | Thin overlap | Corrected copy, internal links | Build verified |
| 8 | Crawled - currently not indexed | *(not supplied)* | `/pdf-tools-no-signup` | Thin overlap | Corrected copy, internal links | Build verified |
| 9 | Indexed, though blocked by robots.txt | *(not supplied)* | `/account` | robots block hid noindex | Allow crawl; keep noindex | Unit + build + e2e verified |

## 4. What was deliberately NOT changed

- No `noindex` was removed from `/account`, `/workflows`, `/tools/api`, `/tools/mcp`, `/tools/sign-workflow` or the 404.
- No sitemap entry was deleted to "fix" indexing; all 54 live tools remain discoverable.
- No canonical was pointed at a different page to suppress a duplicate.
- Preview/staging and `workers.dev` noindex policy is unchanged.
- R2, queues, sign workflow, Browser Run and paid infrastructure remain disabled.

Google determines whether and when a URL is indexed. This report documents code-level remediation and verification only.
