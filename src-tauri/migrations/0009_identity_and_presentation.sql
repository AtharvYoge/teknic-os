-- Additive only. Every new column is nullable, so existing rows stay valid unchanged.

-- Local account recovery and "keep me signed in". Both hold hashes, never the secret itself.
-- recovery_hash: Argon2id of a recovery key shown once to the owner.
-- session_hash: SHA-256 of a random token kept in this PC's credential store.
ALTER TABLE users ADD COLUMN recovery_hash TEXT
  CHECK (recovery_hash IS NULL OR length(recovery_hash) BETWEEN 1 AND 500);
ALTER TABLE users ADD COLUMN session_hash TEXT
  CHECK (session_hash IS NULL OR length(session_hash) = 64);

-- Which company address client documents print by default. NULL: registered office if present.
ALTER TABLE companies ADD COLUMN default_address_kind TEXT
  CHECK (default_address_kind IS NULL OR default_address_kind IN ('REGISTERED', 'PLANT'));

-- Optional Marathi logo. The existing logo stays the English (and fallback) logo.
ALTER TABLE companies ADD COLUMN logo_mr_media_type TEXT
  CHECK (logo_mr_media_type IS NULL OR logo_mr_media_type IN ('image/png', 'image/jpeg', 'image/webp'));
ALTER TABLE companies ADD COLUMN logo_mr_data TEXT
  CHECK (
    (logo_mr_data IS NULL OR length(logo_mr_data) BETWEEN 1 AND 700000)
    AND ((logo_mr_data IS NULL) = (logo_mr_media_type IS NULL))
  );

-- The address chosen on a draft. Finalization copies the address itself into issuer_snapshot,
-- so this column is only the draft's choice; finalized rows stay protected by the existing triggers.
ALTER TABLE document_versions ADD COLUMN issuer_address_kind TEXT
  CHECK (issuer_address_kind IS NULL OR issuer_address_kind IN ('REGISTERED', 'PLANT'));
