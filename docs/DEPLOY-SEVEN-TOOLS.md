# Deploy seven tools

Deployment runbook for `feat/seven-tools`: Word→PDF, PDF→Word, PDF→PowerPoint,
PDF→Excel, HTML→PDF, batch convert and Sign & route.

This document is for a human operator. Nothing here is executed by the branch's
tests. Commands assume the repository root, a Cloudflare account with Workers,
D1, R2, Queues and (optionally) Email Service, and `wrangler` authenticated.

For a non-production run, use `docs/STAGING-DEPLOY-SEVEN-TOOLS.md` instead of
steps 1–4 here. It uses a separate `wrangler.staging.jsonc` so a staging command
cannot inherit the `pdfshush.com` custom domain.

> **Destructive steps are marked ⚠.** D1 migrations have no automatic down
> migration; R2/queue deletion and secret rotation cannot be undone.

## 0. Pre-flight (read-only)

```bash
git switch feat/seven-tools
git status --short                      # should be clean except docs/UPGRADE-PLAN.md
pnpm install --frozen-lockfile
pnpm -r typecheck
pnpm test
pnpm build
pnpm test:bundle                        # main chunk must stay 166.7 kB / 0 engines
pnpm test:deploy-config
pnpm test:guardrails
pnpm test:provenance
pnpm seo:audit
```

Expected signals:

- every command exits 0;
- `test:bundle` prints `main chunk ... (166.7 kB)` and `0 engines` on the main
  and every lazy app chunk;
- `seo:audit` prints `105 pages`, `100/100 sitemap URLs` and 0 failures.
- `pnpm test` includes the new edge sign/html tests, the web guard tests and the
  PDF/DOCX/PPTX/XLSX fixture tests.

Check the Cloudflare side before changing anything:

```bash
npx wrangler whoami
npx wrangler d1 list
npx wrangler r2 bucket list
npx wrangler queues list
```

You should see the `pdfshush` D1 database. The R2 bucket and queue are created in
step 1.

## 1. Create the new resources (safe if they do not exist)

```bash
npx wrangler r2 bucket create pdfshush-documents
npx wrangler queues create pdfshush-sign-email
```

Expected signal: each command reports the resource name. If it already exists,
do **not** delete/recreate it; skip the command after confirming it is the one in
`wrangler.jsonc`.

Do not enable public access, a custom domain or a public bucket URL for
`pdfshush-documents`. The only read path is the token-checked Worker route.

## 2. Back up D1, then apply migrations ⚠

```bash
npx wrangler d1 export pdfshush --remote --output=pdfshush-before-0007.sql
npx wrangler d1 migrations apply pdfshush --remote
```

Expected signal: the migration table lists `0007_sign.sql`,
`0008_sign_signature_key.sql` and `0009_sign_event_chain.sql` as applied. D1
reports the commands executed.

**Irreversible:** none of the three migrations has a down file. `0007` creates
the sign tables; `0008` adds `sign_signers.signature_key`; `0009` adds
`sign_events.prev_hash` and `chain_hash` plus the unique
`sign_events_chain_link` index. A code rollback can leave them in place (old
code ignores the new columns and the index), but dropping them is destructive:

```sql
-- ONLY on staging, only when no sign document is live.
DROP TABLE IF EXISTS sign_outbox;
DROP TABLE IF EXISTS sign_events;
DROP TABLE IF EXISTS sign_fields;
DROP TABLE IF EXISTS sign_signers;
DROP TABLE IF EXISTS sign_documents;
-- 0008 is reversed by rebuilding sign_signers without signature_key; SQLite
-- cannot reliably DROP COLUMN through D1. Prefer leaving the column.
-- 0009 is reversed by DROP INDEX sign_events_chain_link and by leaving the two
-- nullable columns in place. Dropping the columns is also a table rebuild; do
-- not do it while audit rows matter.
```

### 2.1 What `0009` changes in the audit trail

- It only adds: `sign_events.prev_hash`, `sign_events.chain_hash` and the unique
  index `sign_events_chain_link`. No existing row is rewritten.
- New events are chained with
  `HMAC-SHA256(SIGN_TOKEN_KEY, prev_hash || canonical fields)`. The key must be
  the same across writes and verification.
- Pre-`0009` rows keep `NULL` in both columns and show as “No audit chain”.
  They are not reported as tampering. The first post-migration event starts a
  chain with an empty `prev_hash`.
- If `SIGN_TOKEN_KEY` is absent, events are still written but unchained; the
  dashboard says the chain cannot be checked. Set the secret before relying on
  the chain.
- The unique `(document_id, prev_hash)` index is what prevents two concurrent
  signers from forking the chain. Do not drop it while documents are live.

## 3. Secrets ⚠ (changes take effect immediately)

```bash
# 32 bytes, hex. Encrypts reminder tokens and peppers the stored IP hash.
openssl rand -hex 32
npx wrangler secret put SIGN_TOKEN_KEY

# Browser Run REST token: create with "Browser Run - Edit" permission.
npx wrangler secret put BROWSER_RUN_API_TOKEN

# Account id. Either a secret or a plain var in wrangler.jsonc; a secret is fine.
npx wrangler secret put CLOUDFLARE_ACCOUNT_ID
```

Optional email delivery:

1. Onboard a sender domain in Cloudflare Email Service and wait for it to become
   active. Without this, leave `SIGN_FROM_EMAIL` unset: the sender still gets
   copyable links and the dashboard says email is not configured.
2. Add the verified sender to `wrangler.jsonc` under `vars`:

   ```jsonc
   "SIGN_FROM_EMAIL": "sign@your-domain.example"
   ```

   or set it as a secret with `npx wrangler secret put SIGN_FROM_EMAIL`.
3. Redeploy with step 4. Email sends remain skipped until both the binding and
   the variable exist.

Expected signal: `wrangler secret list` shows the names (values are hidden).

Rotation note: rotating `SIGN_TOKEN_KEY` makes old reminder ciphertext
undecryptable and changes new IP-hash peppers. Existing **hashed** signer links
keep working. It is also the audit-chain HMAC key, so rotating it makes every
existing chain unverifiable and the dashboard reports a broken chain at the
first event. Do not rotate during an active signing request or while an audit
trail must stay verifiable.

## 4. Deploy

```bash
pnpm deploy
```

`pnpm deploy` runs `pnpm build`, `node scripts/check-deploy-config.mjs` and
`npx wrangler deploy`. Expected signal: the Worker version id and the custom
domain `pdfshush.com` are reported. Record the version id for rollback.

## 5. Post-deploy smoke checklist

Use the deployed staging origin (or production) as `BASE`. Prefer staging for the
sign and HTML flows; they write real R2/D1 rows.

### 5.1 Shell and catalog

```bash
curl -fsS "$BASE/api/health" | jq .
curl -fsS "$BASE/api/tools" | jq '.accounts, .capabilities'
```

Expected: `status: "ok"`, the catalog reports the deployment shape, and no
500/503 from a resource that should be configured.

Open `$BASE/tools` and confirm all seven pages render without a “Coming soon”
placeholder.

### 5.2 Word to PDF

- upload a 1-page `.docx`;
- press **Convert to PDF**;
- expected signal: a `%PDF-` download, 1 page, A4 size (595.5 × 842.3 pt).

### 5.3 PDF to Word

- upload a text PDF with a heading and a list;
- press **Convert to Word**;
- expected: a `.docx` ZIP; open `word/document.xml` and confirm the heading and
  list text are present.

### 5.4 PDF to PowerPoint

- upload a 2-page PDF;
- press **Convert to PowerPoint**;
- expected: a `.pptx` with `ppt/slides/slide1.xml`, `slide2.xml` and 2 media
  files. The slide is an image (no editable text run).

### 5.5 PDF to Excel

- upload a PDF with a ruled 3-column table;
- press **Extract tables**;
- expected: preview shows the cells, confidence badge appears, `.xlsx` contains
  one worksheet per table and numeric cells for safe numbers.

### 5.6 HTML to PDF (real render)

- paste `<h1>Staging HTML</h1><p>Hello</p>`;
- press **Render PDF**;
- expected: a `%PDF-` download, 1 A4 page, no “not configured” panel.

Then verify the D1 counter moved:

```bash
npx wrangler d1 execute pdfshush --remote \
  --command "SELECT key, count, expires_at FROM quota_counters WHERE key LIKE 'html-pdf:%' ORDER BY expires_at DESC LIMIT 5"
```

Expected: a `html-pdf:global:<day>` row and an IP-burst row. Check the Worker log:

```bash
npx wrangler tail pdfshush --format pretty
```

Expected: `html-to-pdf rendered { bytes, ms, removed }` with no HTML content.
Force the honest failure state by temporarily using a bad token on staging and
confirming `503 browser_not_configured` (or use a low daily cap on staging).

### 5.7 Batch convert

- choose PDF → Word;
- add 2 good PDFs and 1 corrupt PDF;
- press Convert;
- expected: 2 done rows, 1 failed row with Retry, ZIP contains 2 `.docx` files.

### 5.8 Sign & route (real two-signer flow, staging)

Run against staging:

```bash
E2E_BASE_URL=https://staging.example node tests/e2e/sign-workflow.mjs
```

Expected: 2 links, both signers sign, sender seals, downloaded PDF has 3 pages
(2 source + audit). Then verify storage and state:

```bash
npx wrangler d1 execute pdfshush --remote \
  --command "SELECT id, status, document_hash, sealed_hash FROM sign_documents ORDER BY created_at DESC LIMIT 3"
npx wrangler d1 execute pdfshush --remote \
  --command "SELECT kind, at, ip_hash IS NOT NULL AS has_ip, chain_hash IS NOT NULL AS chained FROM sign_events ORDER BY at DESC LIMIT 10"
npx wrangler r2 object list pdfshush-documents --prefix sign/
```

Expected: status `sealed`, a sealed hash, event rows for `created`, `sent`,
`viewed`, `signed` (twice per signer where applicable), `sealed`; every event
written after `0009` has `chained = 1`; R2 has the original, two signature PNGs
and one sealed file. No document text or token in `wrangler tail`.

On the sender's audit panel, expected copy: **“Audit chain intact (N events)”**.
A legacy document (created before `0009`) says **“No audit chain for this
document”** and still lists its events. A document whose `SIGN_TOKEN_KEY` was
rotated says **“Audit chain broken at event 1”**; confirm that is the key change,
not an edit.

Test void and expiry on staging only:

```bash
# create a second document, then:
npx wrangler d1 execute pdfshush --remote \
  --command "UPDATE sign_documents SET expires_at = 0 WHERE id = '<staging-id>'"
```

Open the signer link: expected `410 link_expired`. Void another document from the
dashboard: expected links stop and `voided` appears in the audit trail.

## 6. Rollback plan

### 6.1 Worker code (safe)

```bash
npx wrangler deployments list
npx wrangler rollback <deployment-id>
```

Expected: the previous Worker version is serving again. The new D1 tables/column
remain; old code ignores them. R2 objects and queue messages remain.

### 6.2 D1 schema (⚠ destructive)

- `0007` is additive. Leaving it is the recommended rollback; old code does not
  read the sign tables.
- Dropping the sign tables is only for a staging teardown or a confirmed
  no-live-documents production incident. It deletes the audit trail and signer
  state. Use the SQL in step 2 and take a fresh export first.
- `0008` adds a nullable column. Leaving it is safe. Rebuilding the table without
  it risks losing signature key pointers; do not do it while documents are live.
- `0009` adds two nullable columns and one index. It is reversible in the safe
  direction: drop `sign_events_chain_link` if the index itself causes trouble,
  and leave `prev_hash` / `chain_hash` in place. Old code ignores all three.
  Dropping the columns needs a table rebuild and destroys the tamper evidence;
  it is a destructive teardown step, not a normal rollback. Root-level schema
  note: `0009` does **not** rewrite existing rows, so pre-`0009` documents keep
  `NULL` chain columns and render as “No audit chain”, not as tampering.

### 6.3 R2 and Queues (⚠ destructive)

- Keep the bucket and queue during a code rollback; they are inert without the
  routes.
- Deleting the R2 bucket destroys every stored document and signature. Do not do
  this as part of a normal rollback.
- Deleting the queue drops pending email jobs. Prefer pausing consumers; the D1
  outbox is the source of truth and the Cron drain can resend later.

### 6.4 Browser Run and email

- Remove `BROWSER_RUN_API_TOKEN` to make HTML→PDF return the honest
  `browser_not_configured` state. This does not affect the local tools.
- Remove `SIGN_FROM_EMAIL` (or the `EMAIL` binding) to stop email sends; the
  sender still gets copyable links.
- Rotating `SIGN_TOKEN_KEY` is not a rollback: it breaks old reminder ciphertext
  and changes the IP pepper. Keep the current key unless there is a confirmed
  compromise; if rotated, document why in the incident record.

## 7. Destructive/irreversible summary

| Step | Destructive? | Why |
| --- | --- | --- |
| `d1 migrations apply --remote` | ⚠ irreversible without manual SQL | No down migrations; `0007` creates tables, `0008` adds a column, `0009` adds chain columns + index |
| `r2 bucket delete` | ⚠ irreversible | Deletes documents, signatures and sealed files |
| `queues delete` | ⚠ irreversible | Drops pending email jobs |
| `wrangler secret put SIGN_TOKEN_KEY` | ⚠ changes live crypto | Old reminder ciphertext undecryptable; IP hashes change; existing audit chains become unverifiable |
| `pnpm deploy` | replaces production | Roll back with `wrangler rollback` |
| Void / retention sweep | ⚠ removes access/files | Void closes links; retention hard-deletes R2 + D1 |
| `d1 export` | safe/read-only | Backup before migrations |
