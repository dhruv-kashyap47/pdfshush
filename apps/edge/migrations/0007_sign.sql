-- Sign workflow (MVP, 2026-11-27).
--
-- One document belongs to one browser (a random owner token whose SHA-256 is
-- stored). Each signer has a separate token, also stored hashed. A signer may
-- only see the fields placed for them.
--
-- Timestamps are epoch milliseconds. `expires_at` kills the links; `retention_until`
-- is when the Cron job deletes the R2 objects and the rows. A stale row is inert
-- even before the sweep because every lookup checks both clocks.

CREATE TABLE sign_documents (
  id              TEXT    PRIMARY KEY,
  owner_key       TEXT    NOT NULL,           -- SHA-256 of the browser owner token
  title           TEXT    NOT NULL,
  file_name       TEXT    NOT NULL,
  page_count      INTEGER NOT NULL,
  original_key    TEXT    NOT NULL,           -- R2 object key
  document_hash   TEXT    NOT NULL,           -- SHA-256 reported by the uploader's browser
  status          TEXT    NOT NULL,           -- draft | sent | signed | sealed | declined | void | expired
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  retention_until INTEGER NOT NULL,
  sealed_key      TEXT,
  sealed_hash     TEXT,
  sealed_at       INTEGER,
  voided_at       INTEGER,
  void_reason     TEXT
);
CREATE INDEX sign_documents_owner ON sign_documents(owner_key, created_at DESC);
CREATE INDEX sign_documents_retention ON sign_documents(retention_until);

CREATE TABLE sign_signers (
  id             TEXT    PRIMARY KEY,
  document_id    TEXT    NOT NULL REFERENCES sign_documents(id) ON DELETE CASCADE,
  name           TEXT    NOT NULL,
  email          TEXT,
  token_hash     TEXT    NOT NULL UNIQUE,
  -- AES-GCM ciphertext for reminders. Empty when SIGN_TOKEN_KEY is absent.
  token_enc      TEXT    NOT NULL DEFAULT '',
  status         TEXT    NOT NULL,            -- pending | signed | declined
  created_at     INTEGER NOT NULL,
  signed_at      INTEGER,
  declined_at    INTEGER,
  decline_reason TEXT
);
CREATE INDEX sign_signers_document ON sign_signers(document_id);

CREATE TABLE sign_fields (
  id          TEXT    PRIMARY KEY,
  document_id TEXT    NOT NULL REFERENCES sign_documents(id) ON DELETE CASCADE,
  signer_id   TEXT    NOT NULL REFERENCES sign_signers(id) ON DELETE CASCADE,
  page_index  INTEGER NOT NULL,
  -- Fractions of the page (0..1), top-left origin. Resolution-independent.
  x           REAL    NOT NULL,
  y           REAL    NOT NULL,
  width       REAL    NOT NULL,
  height      REAL    NOT NULL,
  kind        TEXT    NOT NULL DEFAULT 'signature'
);
CREATE INDEX sign_fields_document ON sign_fields(document_id);

CREATE TABLE sign_events (
  id            TEXT    PRIMARY KEY,
  document_id   TEXT    NOT NULL REFERENCES sign_documents(id) ON DELETE CASCADE,
  signer_id     TEXT,
  kind          TEXT    NOT NULL,             -- created | sent | viewed | signed | declined | voided | sealed | expired
  at            INTEGER NOT NULL,
  ip_hash       TEXT,
  detail        TEXT,
  document_hash TEXT
);
CREATE INDEX sign_events_document ON sign_events(document_id, at);

CREATE TABLE sign_outbox (
  id          TEXT    PRIMARY KEY,
  document_id TEXT    NOT NULL REFERENCES sign_documents(id) ON DELETE CASCADE,
  signer_id   TEXT,
  kind        TEXT    NOT NULL,               -- invite | reminder | void | sealed
  payload     TEXT    NOT NULL,               -- JSON { to, name, link, title, ... }
  created_at  INTEGER NOT NULL,
  sent_at     INTEGER,
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT
);
CREATE INDEX sign_outbox_pending ON sign_outbox(sent_at, created_at);
