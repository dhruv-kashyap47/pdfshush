# Staging parity — what tests only mock

The branch is green locally. This page lists every behaviour that is covered by
a stub/mock rather than the real Cloudflare service, what can differ in
production, and the cheapest staging check. It also records the local
`wrangler dev` checks that were actually run.

## Stubbed or mocked behaviours

| Behaviour | How the branch covers it | What can differ in production | Cheapest staging verification |
| --- | --- | --- | --- |
| Browser Run `/browser-run/pdf` | Edge unit test stubs `fetch`; E2E asserts the honest `503 browser_not_configured` state and the 512 KB guard | Real Chromium layout, CSS/font rendering, `rejectResourceTypes` enforcement, provider 429/timeout shapes, 60 s behaviour, quota consumption in browser-minutes | Set a staging Browser Run token + account id. Paste HTML containing `<img src="https://canary...">`, an `@import`, and an entity-encoded meta refresh. Confirm the canary receives **no** request, the PDF is 1 A4 page, `wrangler tail` shows `html-to-pdf rendered` with counts, and the D1 `html-pdf:global` row increments. Then set `HTML_TO_PDF_DAILY_CAP=1` on staging and confirm the second IP gets the quota page. |
| Browser Run error mapping | Tests stub 500/429/non-PDF/timeout | The provider may return a different status or an empty body; the Worker's generic error must stay | Staging: use a deliberately bad token, then a malformed HTML that hangs, and confirm `502 browser_failed` / `504 browser_timeout` with no provider body in the response. |
| Queues producer/consumer | Unit tests mock `queue.send`; `handleSignQueue` is called directly | Retry/backoff, batch size, ack semantics, dead-letter, queue availability on the plan, delivery latency | Local miniflare already ran the consumer (see below). Staging: create one document with a verified sender; verify `sign_outbox.attempts = 1`, `sent_at` is set, and the email arrives. Point one signer at a failing address and confirm retries/last_error. |
| Cron (`scheduled`) | Unit tests call `cronSign`; local `wrangler dev` scheduled endpoint was invoked | The real cron fires at `17 * * * *`; the local endpoint does not auto-fire. CPU limits, D1/R2 eventual consistency and the 20-row sweep limit can differ | Local results below. Staging: create a doc, set `retention_until` past via a staging-only D1 update, invoke/await the cron, list R2 objects, confirm the row and blobs are gone. |
| Email Service (`EMAIL.send`) | Mock `SendEmail` only; local binding cannot deliver without an onboarded domain | Sender-domain status, SPF/DKIM, recipient allowlists, daily/rate limits, bounce/suppression, message size | Staging: onboard a sender domain, set `SIGN_FROM_EMAIL`, send one invite to a controlled inbox. Check `sent_at`, headers, link, and that a reply/bounce is handled. |
| R2 retention deletion | Unit `TestR2`; local miniflare R2 deletion was run | Delete permissions, eventual consistency, object count/versioning, lifecycle rules, bucket lock | Local result below. Staging: seal a doc, set `retention_until` past, run the sweep, `wrangler r2 object list pdfshush-documents --prefix sign/` shows no keys for that id, D1 row gone. |
| D1 `batch` atomicity for sign/void | Unit `TestD1` executes statements sequentially; the race test uses a slow request body | Production D1 `batch` is a transaction; the exact conflict order and `changes` metadata can differ | Staging: two browsers sign simultaneously while a third voids; repeat 10×. Expect exactly one winner per document and no `signed` row on a `void` document. |
| D1 rate counters | Unit tests use real SQLite; concurrent test fires 6 requests at one isolate | D1 is single-primary but requests can land on different isolates; the atomic upsert is the contract | Staging: fire 10 simultaneous creates from 10 IPs with `SIGN_DAILY_DOCS_PER_IP=10`; expect one `global` row and per-IP rows, never more than the cap. |
| `SIGN_TOKEN_KEY` AES-GCM + IP pepper | Unit test checks ciphertext/hash difference; no real key in local `.dev.vars` | Missing/rotated key, key length, reminder decrypt failure, old audit rows using the old pepper | Staging: set the secret, create a doc, verify `token_enc` is non-empty and `ip_hash` differs from a doc created without the pepper. Rotate once and confirm old links still work but reminders fail closed. |
| Audit hash chain (`0009`) | Real D1 schema, HMAC with a fixture key; tamper/delete/reorder/legacy tests | D1 rowid ordering, concurrent appends across isolates, a missing or rotated key | Staging: create a doc, confirm every `chain_hash` is non-null and the dashboard says “Audit chain intact”; edit one row on a **disposable** doc and confirm “broken at event N”; set both columns `NULL` on another doc and confirm it degrades to “No audit chain”. See `docs/STAGING-DEPLOY-SEVEN-TOOLS.md`. |
| R2 bucket privacy | Local check only | A bucket policy, custom domain or public URL would expose documents | Staging: `curl` a guessed public bucket URL; expect 403/404. Confirm no `r2.dev` public access and no custom domain on the bucket. |
| HTML sanitizer in a real parser | Unit tests cover meta/href/srcset/CSS/foreignObject | Browser entity decoding, SVG edge cases, CSP enforcement | Staging: canary test above, plus paste an SVG with `foreignObject` and an external `xlink:href`; the canary must stay silent. |
| Signer seal job | Full local Playwright E2E (real pdf-lib worker) | Same engine in production; only the Worker/R2 boundaries differ | Staging E2E below; verify the sealed PDF page count and audit page. |
| Queue-only email fallback (`drainOutbox`) | Not exercised with a real sender; `drainOutbox` unit path only | Cron drain cadence, duplicate sends if queue and cron race | Staging: disable the queue consumer, create a doc, run cron twice; expect one send, `attempts` bounded, `sent_at` set once. |

## Local `wrangler dev` checks actually run

These exercised the real local D1/R2/queue bindings (miniflare), not the unit
mocks:

1. **Full two-signer E2E** (`node tests/e2e/sign-workflow.mjs`) against
   `http://localhost:5173` + the local Worker: upload, two links, two signatures,
   sender-side sealing, 3-page sealed PDF.
2. **Retention sweep**: selected the sealed document, ran
   `UPDATE sign_documents SET retention_until = 0`, invoked
   `GET http://127.0.0.1:8787/cdn-cgi/local/scheduled`. Local R2 blob count went
   **17 → 13** (original + 2 signatures + sealed), and the D1 row was gone.
3. **Expiry sweep**: selected a `sent` document, set `expires_at = 0`, invoked
   the scheduled endpoint; the D1 status became `expired`.
4. **Queue consumer**: after document creation the local queue consumer ran;
   `sign_outbox` rows showed `attempts = 1`,
   `last_error = "email_not_configured"`, `sent_at = null` (expected without
   `SIGN_FROM_EMAIL`).
5. **No email delivery**: not possible locally without an onboarded sender
   domain; this is the main staging-only check.

## Staging smoke order (shortest path)

1. Worker shell: `/api/health`, `/api/tools`.
2. Real HTML→PDF with a canary URL and a 1-page PDF.
3. Real sign flow with two signers; inspect D1 `sign_documents`,
   `sign_events`, `sign_outbox` and R2 `sign/` keys.
4. Retention + expiry via a staging-only D1 update and the next cron.
5. Email invite to a controlled inbox; check `sent_at` and delivery.
6. Queue retry: one bad recipient, observe `attempts`/`last_error`.
7. Bucket privacy: public URL check.
