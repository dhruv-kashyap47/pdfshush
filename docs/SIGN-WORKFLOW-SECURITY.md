# Sign & route — security note

This is the security model for `sign-workflow` as shipped on 2026-11-27. It is
deliberately short and matches the code in `apps/edge/src/sign/*` and
`apps/edge/src/routes/sign.ts`.

## What the tool is, and is not

It records a signing action: who signed, when, from what hashed address, and
which document bytes they saw. The sealed PDF carries an audit page and the
sender's dashboard shows the original and sealed SHA-256 hashes.

It is **not** a certificate-authority signature, a qualified electronic
signature, or proof that the person behind an email address is who they claim to
be. There is no identity verification, no certificate, and no timestamp
authority. Whether the result satisfies a particular law is a legal question for
the sender's jurisdiction.

## Tokens

| Token | Entropy | Stored as | Lifetime |
| --- | --- | --- | --- |
| Owner (sender workspace) | 32 random bytes, base64url | SHA-256 in `sign_documents.owner_key` | Until the browser's localStorage is cleared |
| Signer link | 32 random bytes, base64url | SHA-256 in `sign_signers.token_hash`; optionally AES-GCM ciphertext in `token_enc` | 14 days by default (`SIGN_LINK_TTL_DAYS`) |

- The owner token is sent in `x-sign-owner`, never a cookie. There is no ambient
  credential, so a cross-site request cannot act as the owner without the token.
- A signer token appears only in the URL and in that signer's own session. The
  lookup is by hash, so a D1 dump cannot be replayed as live links.
- `SIGN_TOKEN_KEY` (64 hex characters, 32 bytes) encrypts the signer token for
  reminder emails. With no key the workflow still runs; reminders do not contain
  a link, and the sender uses the copyable invite link.
- The same key peppers the stored IP hash (`SHA-256("sign-ip:" + key + ":" + ip
  + ":" + documentId)`). Without it the salt is the document id alone, which is
  still not a plaintext address but is weaker against an offline dictionary.
- Rotating `SIGN_TOKEN_KEY` invalidates stored ciphertext, not the hashed lookup:
  existing links keep working, but future reminders cannot include them, and new
  IP hashes use the new pepper (old audit rows remain readable but not
  comparable).
- The same key is the HMAC key for the audit chain. Rotating it makes existing
  chains unverifiable: the audit page will report a broken chain at the first
  event because it can no longer recompute the hashes. That is a key change, not
  evidence of tampering. Do not rotate while audit rows must stay verifiable;
  if you must, record why in the incident log and keep the old key available for
  offline verification.

Generate the key with:

```bash
openssl rand -hex 32
npx wrangler secret put SIGN_TOKEN_KEY
```

## Link expiry and closing

- Every signer session and document fetch checks `sign_documents.expires_at`
  before doing anything. An expired link returns `410 link_expired` even if the
  hourly Cron has not swept it yet.
- Voiding sets the document to `void`, records a `voided` event, and the signer
  endpoints refuse the link immediately. A sealed document cannot be voided.
- A decline closes the document for the remaining signers. The sender can void
  it or create a new request.
- A link is single-use in effect: once the signer is `signed`, the sign endpoint
  returns `409 not_signable`.
- Signing and voiding are conditional writes in one D1 batch. A sign request that
  read `sent` before a void cannot mark the signer or document signed afterwards;
  the signature is deleted and the request answers `410 link_closed`. Two
  signers signing at once both land, and the second batch promotes the document
  to `signed`.
- A signer's signature is stored under a per-attempt R2 key, and that key is
  written to D1 only by the winning conditional update. A replay cannot overwrite
  an already-accepted signature PNG.

## Browser and third-party surface

- A signer link carries its token in the path. `/sign/*` responses send
  `Referrer-Policy: no-referrer`, and the page is excluded from Google Tag
  Manager, so the token is not sent to the analytics provider as
  `page_location` or in a `Referer`. The service worker also refuses to cache a
  `/sign/*` navigation, so the token does not become a local cache key.
- Sign and billing JSON responses are `private, no-store`; a shared cache cannot
  replay one signer's session answer to another visitor.
- The signer page is `noindex`; a leaked URL should not become a search result.
- The link still appears in the recipient's browser history, and in the
  recipient's email. Treat the email and the device as part of the trust
  boundary; forwarding either forwards the capability.

## Rate limits and abuse

Stored in the existing D1 `quota_counters` table, one row per window, atomic
upsert:

| Limit | Default |
| --- | --- |
| New documents per IP per UTC day | 10 (`SIGN_DAILY_DOCS_PER_IP`) |
| Signing attempts per link per day | 20 |
| Signer session reads per link per minute | 120 |
| Upload size | 20 MB (`SIGN_MAX_DOC_BYTES`) |
| Pages | 80 |
| Signers / fields | 10 / 40 |

The create route also checks the request `Origin`; the sign route does too. The
`cf-connecting-ip` header is hashed with the document id (`SHA-256("sign-ip:" +
ip + ":" + documentId)`) before it is stored, so the audit trail does not hold a
plaintext address and cannot be trivially rainbow-tabled across documents.

## Storage and retention

- R2 keys are unguessable and private:
  `sign/<documentId>/original.pdf`,
  `sign/<documentId>/signature-<signerId>-<attempt>.png` (key stored in
  `sign_signers.signature_key`; pre-0008 rows use the old stable name),
  `sign/<documentId>/sealed-<sealedHash>.pdf`.
- Sealing is one-way: a sealed document cannot be replaced with different bytes.
  The dashboard fetches the original, checks its SHA-256 against the hash recorded
  at upload, seals in the PDF worker, hashes the result and uploads that hash. A
  changed original stops the client before it seals. The edge Worker verifies the
  PDF magic and stores the sealed hash; an identical retry is idempotent, a
  different hash on a sealed document is `409 sealed_mismatch`.
- Do not enable public access, a custom domain or a public bucket URL for the
  documents bucket. The only read path is a Worker route that checks a token.
- `SIGN_RETENTION_DAYS` (30 by default) sets `retention_until`. The Cron sweep
  deletes the original, every signature and the sealed file, then the D1 row.
  Deleting the row cascades to signers, fields, events and the outbox.
- Voiding does not delete immediately; it closes the links and the retention
  sweep still removes the bytes at the original date. A sender who needs the
  bytes gone sooner should delete the R2 objects out of band.
- The audit page is part of the sealed PDF. It includes the original hash, the
  signer timestamps, short hashed IPs and the event trail. The sealed hash is
  stored in D1 and shown in the dashboard; it is not embedded in the PDF because
  hashing the final bytes is necessarily the last step.

## Audit-log tamper resistance

D1 rows are mutable by anyone with database access, so the audit trail is not
infallible evidence. It is, however, chained: every `sign_events` row stores
`prev_hash` and `chain_hash`, where

```
chain_hash = HMAC-SHA256(SIGN_TOKEN_KEY, prev_hash || canonical event fields)
```

and `canonical event fields` are the event id, document id, signer id, kind,
timestamp, IP hash, stored detail text and document hash, in a fixed order. The
first row of a document uses an empty `prev_hash`. A unique index on
`(document_id, prev_hash)` stops two concurrent writers from forking the chain;
the losing write retries against the winner.

When the owner opens the audit page, the Worker recomputes the chain in the
same order the UI shows (`at`, then insertion order) and returns one of:

- **intact** — every chained row matches; the page says how many events were
  checked, and how many older events predate the chain;
- **broken at event N** — a row was edited, deleted or reordered without the
  key, or the key changed;
- **unchained** — the document predates migration `0009`, or no key was
  configured when the events were written. Nothing is claimed; the events are
  still shown;
- **unverifiable** — rows carry hashes but this deployment has no usable
  `SIGN_TOKEN_KEY`.

What this proves: an edit to the stored event rows by anyone who does not hold
`SIGN_TOKEN_KEY` is detectable. What it does not prove: who signed, that the
signer controlled the mailbox, or that the sender did not fabricate the whole
chain with the key. Deleting the **last** row, or deleting every row, is not
detectable by a chain alone; the audit page can only speak about the rows that
are still present. A database administrator and the key holder are outside this
threat model.

This is still **not a qualified electronic signature and not a certificate**.
There is no identity verification, no certificate and no timestamp authority.
Do not present the result as a qualified signature or as tamper-proof evidence.

## Sealing boundary

`pdf-lib` is never run in the edge Worker. The sender's browser fetches the
original and the signature PNGs, runs the `seal-signatures` worker job, computes
the sealed SHA-256 with WebCrypto, and uploads the result. This keeps the Worker
inside the Free plan's CPU budget. The trade is explicit: if the sender closes
the tab before sealing, the document stays `signed` and can be sealed later from
the same dashboard.

### Sealed-content verification is accepted risk

The edge Worker does **not** verify what the sealed PDF contains. It checks the
`%PDF-` magic, the 30 MB ceiling and the client-supplied SHA-256, then stores the
bytes and the hash. It cannot prove that the sealed file embeds the recorded
original, the signature PNGs or the audit page: doing that would need a PDF
engine in the Worker and a trusted renderer for the audit page.

The sender's browser does check the stored original against the hash recorded at
upload before it starts sealing, and it computes the sealed hash from the actual
bytes. That protects against a changed original in R2; it does not protect
against a sender who controls the workspace key and uploads a different PDF as
the sealed copy. The hash chain protects the database event rows, not the PDF
bytes.

This is accepted for the MVP. A relying party should hash the sealed file it
received and compare that hash with the sender's dashboard (and with D1 if they
have access). Treat the sealed PDF as the sender's record, not as a certified
copy or a qualified signature. Verifying the sealed artifact server-side is
future work, not a shipped claim.

## Email

- Email is optional. Without `EMAIL` and `SIGN_FROM_EMAIL`, the sender gets
  copyable links and the dashboard says email is not configured.
- The queue carries only an `outboxId`. Invite/reminder payloads (including the
  link when one is available) live in `sign_outbox`; a successful send marks
  `sent_at`, a failure records `last_error`. Pending invite links are visible to
  the owner in the dashboard so a failed email does not strand the request.
- Onboard the sender domain with Cloudflare Email Service before setting
  `SIGN_FROM_EMAIL`. Until then, sends are skipped deliberately rather than
  silently failing.

## Free-tier risks

- **R2** has a free storage/operation allowance. The retention sweep is the
  control that keeps a viral document from accumulating forever.
- **Queues** has a free daily operation allowance. The fallback is the Cron
  outbox drain, so the tool still works if the queue is removed or throttled.
- **Email Service** has daily and rate limits. A failed send is recorded and can
  be retried by the Cron drain; the link remains available to the sender.
- **D1** stores only metadata and audit events; the bytes live in R2.
- A sealed PDF is capped at 30 MB server-side. A very large original can fail to
  seal; the dashboard reports the error rather than storing a partial file.

## Setup checklist

```bash
npx wrangler d1 migrations apply pdfshush --remote
npx wrangler r2 bucket create pdfshush-documents
npx wrangler queues create pdfshush-sign-email
npx wrangler secret put SIGN_TOKEN_KEY        # openssl rand -hex 32
# Optional, after onboarding a sender domain:
npx wrangler secret put SIGN_FROM_EMAIL       # or set it as a var
```

The bucket must stay private. The queue, email binding and R2 binding are
declared in `wrangler.jsonc`; the Cron trigger already exists and now also runs
`cronSign`.
