# SEO implementation — 2026-12-14 (`seo_update_1.md`)

## 1. Decisions applied

- **Page strategy:** selective new pages. Only `/resize-pdf` was created — the single suggested top-level path with no equivalent landing page, guide or tool. The other nine suggested paths already resolve to `/unlock-pdf`, `/pdf-dark-mode`, `/guides/sign-pdf-on-iphone`, `/tools/chat-with-pdf`, `/pdf-to-jpg`, `/guides/fill-pdf-form-without-printing`, `/merge-pdf`, `/guides/bates-numbering-guide` and `/tools/extract-pages`; creating them would cannibalize those URLs.
- **Localization:** infrastructure only. Locale registry and hreflang plumbing are in place; **zero localized pages are published**, so no incomplete translation is served.

## 2. Keyword → URL architecture (approved basis)

All 200 queries map to 12 existing canonical URLs plus the one new page:

| Cluster | Canonical | Queries |
|---|---|---|
| Password removal / unlock | `/unlock-pdf` | EN 1, 2, 17; each other language 1, 2 |
| Shrink toward 100 KB | `/pdf-under-100kb`, `/compress-pdf` | EN 3, 4; each other language 3, 4 |
| Dark mode / invert | `/pdf-dark-mode` | EN 5, 6; each other language 5, 6 |
| Sign on iPhone | `/guides/sign-pdf-on-iphone` | EN 7, 8; each other language 7, 8 |
| Chat with PDF | `/tools/chat-with-pdf` | EN 9, 10; each other language 9, 10 |
| PDF → JPG resolution | `/pdf-to-jpg` | EN 11, 12; each other language 11, 12 |
| Fill / add text | `/guides/fill-pdf-form-without-printing`, `/tools/fill-sign` | EN 13, 14; each other language 13, 14 |
| Merge on Mac | `/guides/merge-pdfs-on-mac`, `/merge-pdf` | EN 15; each other language 15 |
| Bates numbering | `/guides/bates-numbering-guide` | EN 16; each other language 16 |
| A4 page size | `/resize-pdf` (new) + `/tools/resize-pdf` | EN 18; each other language 17 |
| Extract pages | `/tools/extract-pages`, `/split-pdf` | EN 19; each other language 18 |
| Page numbers | `/tools/page-numbers` | EN 20 |

## 3. Completed work

**New page**
- `/resize-pdf`: a genuine guide (unique H1, 2 intro paragraphs, 3 sections, 3 steps, 6 FAQs, breadcrumb + WebPage/FAQPage JSON-LD, `/og/resize-pdf.png`) targeting A4/page-dimension intent. It explicitly separates page size from file size to prevent cannibalization of `/pdf-under-100kb` and `/compress-pdf`.
- Crawlable internal links added from `/compress-pdf`, `/pdf-under-100kb`, `/split-pdf`, the prerendered footer and the React footer, so the new URL is not an orphan.

**Honesty fixes (GEO/AEO)**
- `/pdf-to-jpg`: removed the false `2480 px` option (the tool offers 960/1600/2560). Print quality is now described as 2560 px ≈ 300 DPI on A4, and a new FAQ states that 600 DPI is not supported because it would need ~4960 px.
- `/tools/chat-with-pdf`: stated one-document-at-a-time operation in the tool summary; added FAQs for multi-PDF comparison (not supported) and scanned PDFs (run OCR first).
- `/unlock-pdf`, `/pdf-dark-mode`, `/compress-pdf` already carried honest limitations from earlier work (no password cracking, theme remap vs negative, no exact-KB guarantee) and were preserved.

**Internationalization infrastructure (no pages published)**
- `apps/web/src/seo/locales.ts`: registry of all 11 required locales with BCP 47 codes, `og:locale`, endonyms and `dir` (Arabic `rtl`); `PUBLISHED_LOCALES = []`; `TranslationBundle` and `isCompleteTranslation()` gate; `localizedRoute()` and `alternatesFor()`.
- `apps/web/src/seo/head.ts`, `apps/web/build/prerender.ts` and the sitemap generator now derive hreflang/xhtml alternates from `alternatesFor()`. With no published locales the emitted tags are unchanged (`en` + `x-default`), so there are no dead alternate URLs.
- `apps/web/src/seo/locales.test.ts`: asserts 11-locale coverage, Arabic RTL, zero published locales, full field requirements, and rejection of stub/partial translations.

**No changes to:** any existing route, redirect, canonical target, `noindex` rule, robots policy, analytics, or dependencies.

## 4. Validation performed

| Check | Result |
|---|---|
| `pnpm build` | PASS — 107 routes prerendered, 101 sitemap URLs (was 106/100) |
| `pnpm seo:audit` | PASS — 107 unique titles/descriptions, 101 unique canonicals, 101/101 sitemap URLs resolve, zero orphans |
| `pnpm typecheck` | PASS — all workspaces |
| `pnpm --filter @pdfshush/web test` | PASS — 471 tests (63 files), including 8 new locale tests |
| `node tests/e2e/reach.mjs` | PASS — all checks, including www→apex, robots, noindex surfaces, all 54 tools |
| `node tests/e2e/seo-smoke.mjs` | PASS — render, title, canonical, hreflang, JSON-LD, SPA head sync, no console errors |

## 5. Remaining issues / honest limitations

1. **No localized pages are live** by decision. The 11 languages are supported in code but no translated URLs exist. Publishing requires complete, human-reviewed bundles and adding each code to `PUBLISHED_LOCALES`.
2. **Unsupported high-intent claims are deliberately unanswered**: forgotten-password recovery, multi-PDF comparison, 600 DPI export, exact-KB guarantee. These are documented as limitations rather than separate thin pages.
3. **Google re-crawl is not controllable from code.** Search Console statuses will change only after Google re-fetches the new/updated pages.
4. **P1 clusters (Bates, extract, fill, Mac merge, JPG DPI) got internal-link and honesty improvements only**, not new pages, pending measurement.

## 6. Measurable next steps

1. Deploy, resubmit `https://pdfshush.com/sitemap.xml` and request indexing for `/resize-pdf`.
2. Track impressions, clicks, CTR and actual tool completions for `/resize-pdf`, `/tools/resize-pdf` and the P0 pages for 28 days before expanding P1 content.
3. Author complete translations for the five P0 clusters; add each locale to `PUBLISHED_LOCALES` only after `isCompleteTranslation()` passes and a human review is recorded. Update the locale test gate in the same change.
4. Export GSC **Pages** with the URL column to replace the template-level indexing assumptions in the two earlier remediation reports.
