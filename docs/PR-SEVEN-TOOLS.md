# PR draft — seven tools (`feat/seven-tools`)

> Status: **draft only.** Nothing in this branch is deployed and no pull request
> has been opened. `docs/UPGRADE-PLAN.md` stays untracked and untouched.

## Summary

Adds the seven-tool release to the Cloudflare-only product:

1. **Word → PDF** — `.docx` laid out in the tab, pages captured as 2× JPEGs, optional
   OCR layer, bundled Carlito/Caladea metrics, A4 output.
2. **PDF → Word** — real `.docx` from reading order, headings, lists, bold/italic
   and inline images; columns linearize and scans are flagged for OCR.
3. **PDF → PowerPoint** — one high-resolution page image per slide, 16:9 or
   page-shaped, no editable text.
4. **PDF → Excel** — structural table detection with a confidence preview and a
   real `.xlsx`; unsafe numbers stay text.
5. **HTML → PDF** — Cloudflare Browser Run render of pasted/uploaded HTML, with a
   512 KB cap, blocked remote assets, a D1 daily cap and an explicit upload
   notice.
6. **Batch convert** — bounded queue over the client-side conversions, per-file
   status and retry, one ZIP.
7. **Sign & route** — D1 + R2 + Queue/Cron signing flow with expiring links,
   hashed-IP audit events, a sealed PDF and an HMAC-chained audit trail.

Warning panels were removed from the seven new pages and from the shared
“Worth knowing” list **by owner decision**. This PR does not restore them; the
honest limits live in the FAQ and trust copy instead.

## Audit trail: HMAC chain (migration `0009`)

`sign_events` now stores `prev_hash` and `chain_hash`:

```
chain_hash = HMAC-SHA256(SIGN_TOKEN_KEY, prev_hash || canonical event fields)
```

- The first event of a document uses an empty `prev_hash`.
- A unique `(document_id, prev_hash)` index stops two concurrent writers from
  forking the chain; the losing insert re-reads and retries.
- The owner's document endpoint verifies the chain in audit order and returns
  `intact`, `broken at event N`, `unchained` (pre-`0009` or no key) or
  `unverifiable` (hashes present, no key).
- The dashboard and the sealed audit page state that this detects edits to the
  stored rows by anyone without the key, and that it is **not** a qualified
  signature or a certificate.
- Tamper, deletion, reorder and legacy-degrade cases are covered in
  `apps/edge/test/sign.test.ts`; the copy states are covered in
  `apps/web/src/lib/sign-workflow.test.ts`.

Migration `0009` is additive: two nullable columns and one index, no row
rewrite. It has no down migration; the safe rollback is to leave the columns and
drop `sign_events_chain_link` if needed. Rotating `SIGN_TOKEN_KEY` makes existing
chains unverifiable; that is documented in the runbook and the security note.

## Risks

| Risk | Severity | Mitigation / status |
| --- | --- | --- |
| **Sealed-content verification is not server-side.** The Worker checks `%PDF-`, the 30 MB cap and the client-supplied sealed SHA-256. It cannot prove the sealed PDF embeds the recorded original, signature PNGs or audit page. A sender who controls the workspace key could upload different bytes. | Medium | **Accepted risk**, documented in `docs/SIGN-WORKFLOW-SECURITY.md` under “Sealed-content verification is accepted risk”. Relying parties can hash the received file and compare with the dashboard/D1. Server-side verification is future work, not a shipped claim. |
| Audit chain detects row edits, not signer identity; deleting the last row or all rows is undetectable by a chain alone. | Medium | Stated on the audit page and in the docs. Not presented as a qualified signature or certificate. |
| Rotating `SIGN_TOKEN_KEY` breaks existing chain verification. | Medium | Called out in the runbook, security note and rotation checklist; keep the old key for offline verification. |
| HTML → PDF uploads the HTML to Browser Run. | Low | Explicit FAQ, trust note and SEO copy; remote assets blocked; 512 KB cap; D1 daily cap. |
| Sign documents and signatures are stored in R2/D1 for up to 30 days. | Medium | Explicit consent copy; retention sweep; private bucket; no public URL. |
| Free-tier quotas (R2, Queues, Email, Browser Run, D1) can be exhausted. | Low | Small caps, Cron outbox drain fallback, honest 429/503 states. |
| PDF → PPT and Word → PDF outputs are raster images; text is not selectable unless OCR is used. | Low | Stated in FAQ, limit notes and batch target descriptions. |

## Verification

Run on 2026-11-28 against `feat/seven-tools`, rebased on `origin/main` at
`09529e7` with no merge commits:

| Gate | Result |
| --- | --- |
| `pnpm typecheck` | pass — pdf-core, ai-agent, ai-provider, web, edge |
| `pnpm test` | pass — 1,794 tests (pdf-core 715 + 1 expected fail, ai-agent 152, ai-provider 375, edge 117, web 434) |
| `pnpm build` | pass — 105 prerendered routes, 100 in the sitemap |
| `pnpm test:bundle` | pass — main chunk **166.7 kB**, 68 modules, **0 engines**; 41 lazy app chunks, 0 engines; pad lazy; engines in worker chunks |
| `pnpm test:deploy-config` | pass |
| `pnpm test:guardrails` | pass — 5 scanners + 5 planted self-tests |
| `pnpm test:provenance` | pass — 0 derived files, notice present |
| `pnpm seo:audit` | pass — 105 pages, 100/100 sitemap URLs, 0 warnings |
| E2E | pass — smoke, sign, text-edit, text-model, text-ux, ai, plain-tools, next-tools, bookmark-batch, offline, reach, a11y, account-avatar, seo, keyboard, cross-browser, editor-touch, editor-unmount, editor-cancel, editor-parity, editor-rail, signature-upload, stale-build, verify, forms-bookmarks, dark-mode, deskew, ocr, sprint6, word-to-pdf, pdf-to-word, pdf-to-ppt, pdf-to-excel, html-to-pdf, convert-batch, sign-workflow, sweep |

The sign E2E needed a local `SIGN_TOKEN_KEY` in `.dev.vars`; without it the
dashboard correctly says “No audit chain”, so the suite now documents the
requirement and asserts “Audit chain intact (N events)”.

## Phase 1 limits audit (read-only)

Every tool still states its honest limits and privacy path on the page:

- **Word → PDF** — raster/not selectable and OCR in the FAQ and limit note; `.docx`
  only, page-break caveat, 200 pages / 25 MB in the limit note; no upload.
- **PDF → Word** — structural (not pixel) layout, scans flagged for OCR, 30 inline
  images, 200-page cap; no upload.
- **PDF → PowerPoint** — image per slide, text not editable, 200 pages at 1600 px,
  links/animations lost; no upload.
- **PDF → Excel** — text layer required, structural confidence only, safety-first
  number rules, 200 pages / 60 tables / 5,000 rows per sheet; no upload (shared
  trust note).
- **HTML → PDF** — upload disclosed, 512 KB cap, blocked remote assets, daily
  quota and timeout; no URL mode.
- **Convert batch** — 20-file cap, per-file ceilings, no upload, honest per-row
  failure. **One gap:** its PDF → Excel target writes detected tables without the
  single-file preview/confidence score, and the page does not say that table
  structure is inferred and unverified. Proposed one-line FAQ addition (not
  applied, pending owner approval): “Is a batch Excel extraction checked? — No.
  A batch run writes the detected tables directly, without the single-file
  preview or confidence score. Re-run important tables through PDF to Excel and
  check the grid before relying on the numbers.”
- **Sign & route** — 20 MB / 80 pages / 10 signers / 40 fields, 14-day links,
  30-day retention, R2 + D1 storage, not a qualified signature; the new audit
  chain states both what it detects and what it does not prove.

No FAQ or warning-panel change was made in this pass.

## Deploy

1. Follow `docs/DEPLOY-SEVEN-TOOLS.md` for production, or
   `docs/STAGING-DEPLOY-SEVEN-TOOLS.md` first.
2. Apply migration `0009` with `0007`/`0008`.
3. Set `SIGN_TOKEN_KEY` before relying on the chain.
4. Create the R2 bucket and queue once.
5. Roll back Worker code with `wrangler rollback`; leave the additive columns.

## Explicitly not done

- No production deploy.
- No pull request opened.
- No warning panel restored.
- No FAQ change without owner approval (see the Phase 1 audit).
