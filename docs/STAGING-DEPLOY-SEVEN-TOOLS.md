# Staging deploy checklist — seven tools

**Purpose:** exercise the seven-tool branch against real Cloudflare bindings
without touching production. This is a checklist for a human operator. Nothing
in this document is run by the branch's tests, and none of these commands should
be pointed at the production Worker or database.

The staging shape is `wrangler.staging.jsonc.example`. It is deliberately a
separate file, not an `env.staging` block in `wrangler.jsonc`, so a staging
command cannot inherit the `pdfshush.com` custom domain. Copy it, fill the
placeholders, and pass it with `--config` on every staging command.

> ⚠ Deleting the staging Worker, D1 database, R2 bucket or queue is
> destructive. `wrangler d1 migrations apply` has no down migration. See the
> rollback section before you delete anything.

## 1. Resources and credentials only you can create

The commands in step 2 create the resources. The values in this table are
account-level or secret, so they must come from you.

| Item | What to create | Where it goes | Required? |
| --- | --- | --- | --- |
| Cloudflare login | `npx wrangler login` on an account with Workers, D1, R2 and Queues | local Wrangler state | yes |
| workers.dev subdomain | Enable the account subdomain in the dashboard | `WEB_ORIGIN` and `GOOGLE_REDIRECT_URI` in `wrangler.staging.jsonc` | yes |
| D1 database | `npx wrangler d1 create pdfshush-staging` | paste the returned id into `database_id` | yes |
| R2 bucket | `npx wrangler r2 bucket create pdfshush-documents-staging` | already named in the config | yes |
| Queue | `npx wrangler queues create pdfshush-sign-email-staging` | already named in the config | yes |
| `SIGN_TOKEN_KEY` | `openssl rand -hex 32` | `npx wrangler secret put SIGN_TOKEN_KEY --config wrangler.staging.jsonc` | yes |
| Browser Run token | Create a Cloudflare API token with **Browser Rendering – Edit** (Browser Run) | `npx wrangler secret put BROWSER_RUN_API_TOKEN --config wrangler.staging.jsonc` | only for HTML→PDF |
| Account id | Cloudflare dashboard → account id | `npx wrangler secret put CLOUDFLARE_ACCOUNT_ID --config wrangler.staging.jsonc` (a secret is fine) | only for HTML→PDF |
| Google OAuth client | A **separate** staging client; redirect URI = `https://<staging-origin>/api/auth/callback` | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` secrets | only for sign-in |
| Dodo test key | Dodo dashboard in **test mode** | `DODO_API_KEY`, `DODO_WEBHOOK_SECRET` secrets; test product ids in vars | only for billing |
| Sender email domain | Onboard a domain in Cloudflare Email Service; wait for active | `SIGN_FROM_EMAIL` (var or secret) | only for real email |
| Staging custom domain | Optional DNS record; otherwise use workers.dev | `routes` in the staging config | optional |

Do not reuse the production `SIGN_TOKEN_KEY`. A staging key keeps staging audit
chains separate, and it means a staging mistake cannot verify production rows.

## 2. Create and configure staging

Run from the repository root. These commands are safe if the resource already
exists; confirm the name instead of recreating it.

```bash
# 1. A separate staging config. Never edit wrangler.jsonc for this.
cp wrangler.staging.jsonc.example wrangler.staging.jsonc

# 2. Create the three stateful resources.
npx wrangler d1 create pdfshush-staging
npx wrangler r2 bucket create pdfshush-documents-staging
npx wrangler queues create pdfshush-sign-email-staging

# 3. Paste the printed D1 id into wrangler.staging.jsonc:
#      "database_id": "<the id d1 create printed>"
#    Replace YOUR-SUBDOMAIN in WEB_ORIGIN and GOOGLE_REDIRECT_URI with the
#    account's workers.dev subdomain (or the staging custom domain).

# 4. The chain key. Generate once and keep it with the staging secrets.
openssl rand -hex 32
npx wrangler secret put SIGN_TOKEN_KEY --config wrangler.staging.jsonc

# 5. Optional bindings.
npx wrangler secret put BROWSER_RUN_API_TOKEN --config wrangler.staging.jsonc
npx wrangler secret put CLOUDFLARE_ACCOUNT_ID --config wrangler.staging.jsonc
npx wrangler secret put GOOGLE_CLIENT_ID --config wrangler.staging.jsonc
npx wrangler secret put GOOGLE_CLIENT_SECRET --config wrangler.staging.jsonc
npx wrangler secret put DODO_API_KEY --config wrangler.staging.jsonc
npx wrangler secret put DODO_WEBHOOK_SECRET --config wrangler.staging.jsonc
```

Expected: `wrangler secret list --config wrangler.staging.jsonc` shows the names
you set (values are hidden). If a staging resource already existed and you chose
not to recreate it, confirm it is the staging one, not production.

PowerShell equivalents for the two file/secret steps:

```powershell
Copy-Item wrangler.staging.jsonc.example wrangler.staging.jsonc
npx wrangler secret put SIGN_TOKEN_KEY --config wrangler.staging.jsonc
```

## 3. Apply migrations including `0009`

```bash
npx wrangler d1 migrations apply pdfshush-staging --remote \
  --config wrangler.staging.jsonc
```

Expected: `0001` through `0009` are listed. `0009_sign_event_chain.sql` adds
`prev_hash`, `chain_hash` and the unique `sign_events_chain_link` index. It does
not rewrite existing rows.

Check the schema directly:

```bash
npx wrangler d1 execute pdfshush-staging --remote \
  --config wrangler.staging.jsonc \
  --command "PRAGMA table_info(sign_events)"
npx wrangler d1 execute pdfshush-staging --remote \
  --config wrangler.staging.jsonc \
  --command "PRAGMA index_list(sign_events)"
```

Expected: `prev_hash` and `chain_hash` columns, and an index named
`sign_events_chain_link`.

## 4. Build against the staging origin

The committed `apps/web/.env.production` points canonical URLs, Open Graph and
the sitemap at `https://pdfshush.com`. A shell variable wins over that file, so
build staging with its own origin:

```bash
VITE_SITE_ORIGIN="https://pdfshush-staging.YOUR-SUBDOMAIN.workers.dev" pnpm build
```

PowerShell:

```powershell
$env:VITE_SITE_ORIGIN = 'https://pdfshush-staging.YOUR-SUBDOMAIN.workers.dev'
pnpm build
```

Do **not** run `pnpm deploy`: it reads `wrangler.jsonc` and targets production.
Use the explicit config below.

## 5. Deploy staging

```bash
npx wrangler deploy --config wrangler.staging.jsonc
```

Expected: a `pdfshush-staging` Worker version and a `workers.dev` URL. There is
no `pdfshush.com` route in this config, so the deploy cannot take production
traffic. Record the version id for rollback.

## 6. Post-deploy checks

```bash
BASE="https://pdfshush-staging.YOUR-SUBDOMAIN.workers.dev"

curl -fsS "$BASE/api/health"
curl -fsS "$BASE/api/tools"

# Sign workflow: two signers, real D1 + R2 + queue.
E2E_BASE_URL="$BASE" pnpm test:e2e:sign-workflow
```

Expected: health is ok; the catalog names the staging shape; the E2E creates two
links, both signers sign, the sender seals, and the sealed PDF has the source
pages plus the audit page.

Check the chain and storage:

```bash
npx wrangler d1 execute pdfshush-staging --remote \
  --config wrangler.staging.jsonc \
  --command "SELECT kind, at, ip_hash IS NOT NULL AS has_ip, chain_hash IS NOT NULL AS chained FROM sign_events ORDER BY at DESC LIMIT 20"

npx wrangler d1 execute pdfshush-staging --remote \
  --config wrangler.staging.jsonc \
  --command "SELECT id, status, document_hash, sealed_hash FROM sign_documents ORDER BY created_at DESC LIMIT 3"

npx wrangler r2 object list pdfshush-documents-staging --prefix sign/
```

Expected: every event row has `chained = 1`; the sealed document has both
hashes; R2 holds the original, signature PNGs and the sealed file. No token or
document text appears in `wrangler tail pdfshush-staging --config wrangler.staging.jsonc`.

Open the sender dashboard's audit panel. Expected: **“Audit chain intact
(N events)”**. Then test the failure states on a **disposable** document only:

```bash
# Pick a staging-only document id, then edit one event.
npx wrangler d1 execute pdfshush-staging --remote \
  --config wrangler.staging.jsonc \
  --command "UPDATE sign_events SET kind = 'tampered' WHERE document_id = '<staging-id>' AND kind = 'sent'"
```

Reload the sender dashboard. Expected: **“Audit chain broken at event N”**,
where N is the edited row's position in the list. Do not reuse that document for
any other check; the chain cannot be repaired.

Legacy degrade check (no code change): create a document, then set both chain
columns to `NULL` for that document only. Expected: **“No audit chain for this
document”**, events still visible, no error.

## 7. What staging cannot prove

- Browser Run rendering with a real Chromium; the token is optional.
- Real email delivery; it needs an onboarded sender domain.
- Queue retry/backoff timing; only a real queue shows that.
- D1 `batch` conflict order across isolates; the local race test is a proxy.
- Sealed-content verification: the Worker still only checks the PDF magic, the
  size and the client-supplied hash. This is an accepted risk, not something
  staging can fix. See `docs/SIGN-WORKFLOW-SECURITY.md`.

## 8. Rollback and teardown

Worker code only:

```bash
npx wrangler deployments list --config wrangler.staging.jsonc
npx wrangler rollback <deployment-id> --config wrangler.staging.jsonc
```

The `0009` columns and index stay; old staging code ignores them. To reverse the
index without rebuilding the table:

```bash
npx wrangler d1 execute pdfshush-staging --remote \
  --config wrangler.staging.jsonc \
  --command "DROP INDEX IF EXISTS sign_events_chain_link"
```

Full teardown (⚠ destructive; staging only, after exporting anything you need):

```bash
npx wrangler d1 export pdfshush-staging --remote --config wrangler.staging.jsonc \
  --output=pdfshush-staging-backup.sql
npx wrangler delete --config wrangler.staging.jsonc
npx wrangler d1 delete pdfshush-staging
npx wrangler r2 bucket delete pdfshush-documents-staging
npx wrangler queues delete pdfshush-sign-email-staging
```

Deleting the R2 bucket destroys every staging document and signature. Deleting
D1 destroys the audit trail. Neither is part of a normal rollback.

## 9. Stop line

After step 6, stop. Do not run `pnpm deploy`, do not apply migrations to the
production `pdfshush` database, and do not attach `pdfshush.com` to the staging
Worker. Production promotion is a separate, reviewed step.
