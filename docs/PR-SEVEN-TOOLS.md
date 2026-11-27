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

See the final section of this file. Fill from the release run:

```
pnpm typecheck
pnpm test
pnpm build
pnpm test:bundle
pnpm test:deploy-config
pnpm test:guardrails
pnpm test:provenance
pnpm seo:audit
# all E2E scripts
```

Bundle budget: main chunk must stay **166.7 kB** with **0 engines**; the lazy
chunks must also carry no PDF engine.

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
