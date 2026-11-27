-- Store the exact R2 key of a signer's committed signature.
--
-- Before this column, the key was derived from the signer id, so a replayed or
-- racing sign request could overwrite an already-accepted signature before the
-- conditional status update rejected it. The key is per attempt and only
-- written to D1 by the winning transaction.

ALTER TABLE sign_signers ADD COLUMN signature_key TEXT;
