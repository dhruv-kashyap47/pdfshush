# Security policy

## Reporting a vulnerability

Please use the repository's **Security → Report a vulnerability** flow to open
a private advisory. Do not open a public issue and do not include a live
credential, document, or personal data in a report.

Include, when you can:

- the route or tool, and the deployment shape (hosted `pdfshush.com` or a
  self-hosted copy);
- the smallest request or file that reproduces the issue;
- the impact you believe it has (data disclosure, account takeover, resource
  exhaustion, etc.).

We will acknowledge the report, agree a disclosure window, and credit the
reporter unless asked not to.

## Supported surface

The supported deployment is the single Cloudflare Worker in `wrangler.jsonc`
plus the static SPA in `apps/web/dist`. The Express/BullMQ/Redis/Mongo tier in
`archive/` is not deployed and is out of scope unless a self-hoster has revived
it. There is no server-side PDF processing: every tool except HTML to PDF and
Sign & route runs in the visitor's browser.

## Secrets

- Worker secrets are set with `wrangler secret put` and never read from
  `wrangler.jsonc`: `GOOGLE_CLIENT_SECRET`, `DODO_API_KEY`,
  `DODO_WEBHOOK_SECRET`, `AI_MANAGED_API_KEY`, `BROWSER_RUN_API_TOKEN`,
  `SIGN_TOKEN_KEY`.
- Local secrets live in a gitignored `.env` or `apps/edge/.dev.vars`. The
  committed `.example` files document names only.
- `pnpm test:secrets` scans tracked files for credential-shaped strings and
  refuses to print the value it found. `pnpm hooks:install` enables the same
  check, plus the privacy guardrails, as a pre-commit hook.
- A finding is an incident: remove the value from the tree, move it to the
  secret store, and **rotate it**. Deleting the commit is not enough because
  the value may already be in a clone, a CI log, or a fork.

## Application security model

- **Browser tools.** Files are read into the tab and processed in Web Workers;
  no tool endpoint receives a document. The CSP's `connect-src` is the egress
  allowlist, and the service worker refuses to intercept `/api/*`.
- **Accounts.** Google OIDC Authorization Code + PKCE, a random session token
  stored only as a SHA-256 hash, `HttpOnly`/`Secure`/`SameSite=Lax` cookies, and
  a double-submit CSRF header on every cookie-authenticated write.
- **Sign & route.** The sender owns a random workspace token in `localStorage`;
  signer tokens are single-use, expiring URLs stored as hashes. See
  [`docs/SIGN-WORKFLOW-SECURITY.md`](./docs/SIGN-WORKFLOW-SECURITY.md).
- **Payments.** Dodo is the merchant of record. Entitlements are written only
  by a Standard Webhooks-verified, replay-claimed event; a refund or dispute
  revokes access through the payment ledger.
- **Abuse limits.** D1-backed counters cover auth start, AI messages, sign
  creation/signing, HTML renders, checkout and portal creation. Volumetric DDoS
  protection is a Cloudflare edge concern, not an application one.

## Out of scope

- Reports that require a compromised browser extension or a rooted device.
- The security of a third-party AI provider the user configures in BYOK mode.
- Denial of service that is only a volumetric network flood; send those to the
  hosting provider.
- Legal questions about whether a signed PDF satisfies a particular
  jurisdiction's signature law.
