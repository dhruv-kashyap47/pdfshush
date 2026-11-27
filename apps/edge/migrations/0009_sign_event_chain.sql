-- HMAC hash chain over the sign audit trail (2026-11-28).
--
-- Every event commits to the previous event's HMAC:
--
--   chain_hash = HMAC-SHA256(SIGN_TOKEN_KEY, prev_hash || canonical event fields)
--
-- so editing, deleting or reordering a row breaks verification unless the
-- editor also holds the server key. Rows written before this migration keep
-- NULL in both columns and are reported as "unchained", never as tampering.
--
-- The unique link index makes a concurrent append fail instead of silently
-- forking the chain: two writers that read the same previous hash cannot both
-- commit. The app retries once the winner is visible. NULLs are distinct in
-- SQLite, so legacy rows do not collide.

ALTER TABLE sign_events ADD COLUMN prev_hash TEXT;
ALTER TABLE sign_events ADD COLUMN chain_hash TEXT;

CREATE UNIQUE INDEX sign_events_chain_link ON sign_events(document_id, prev_hash);
