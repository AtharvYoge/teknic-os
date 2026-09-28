-- Current company profile (decision 11) and the append-only audit log (decision 12).
--
-- These tables are the profile AS IT IS TODAY. A finalized document does not read them.
-- When a document version is finalized, the company service's issuer snapshot (a JSON copy of the
-- details that were printed: names, GSTIN, addresses, bank, terms, signatory, logo) is stored on
-- that version. Later edits here never change a finalized document.
--
-- The logo is the image itself (media type + base64), not a file path. A path could be overwritten,
-- which would change history, and the webview has no file-write command (file writes are also
-- forbidden inside a transaction). The snapshot copies these bytes.
--
-- One current company today (`is_current = 1` is unique). The table can hold more later.
-- `audit_logs.user_id` has no foreign key until the users table exists. No company data is seeded.

CREATE TABLE companies (
  id                     TEXT PRIMARY KEY CHECK (length(id) = 26),
  legal_name             TEXT NOT NULL CHECK (length(trim(legal_name)) BETWEEN 1 AND 200),
  trade_name             TEXT CHECK (trade_name IS NULL OR length(trim(trade_name)) BETWEEN 1 AND 200),
  gstin                  TEXT CHECK (gstin IS NULL OR (length(gstin) = 15 AND substr(gstin, 14, 1) = 'Z' AND gstin NOT GLOB '*[^A-Z0-9]*')),
  pan                    TEXT CHECK (pan IS NULL OR (length(pan) = 10 AND pan NOT GLOB '*[^A-Z0-9]*')),
  udyam_number           TEXT CHECK (udyam_number IS NULL OR length(udyam_number) = 19),
  state_code             TEXT CHECK (state_code IS NULL OR state_code GLOB '[0-9][0-9]'),
  tagline                TEXT CHECK (tagline IS NULL OR length(tagline) BETWEEN 1 AND 200),
  signatory_name         TEXT CHECK (signatory_name IS NULL OR length(trim(signatory_name)) BETWEEN 1 AND 200),
  signatory_designation  TEXT CHECK (signatory_designation IS NULL OR length(trim(signatory_designation)) BETWEEN 1 AND 200),
  logo_media_type        TEXT CHECK (logo_media_type IS NULL OR logo_media_type IN ('image/png', 'image/jpeg', 'image/webp')),
  logo_data              TEXT CHECK (logo_data IS NULL OR length(logo_data) BETWEEN 1 AND 700000),
  is_current             INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0, 1)),
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((logo_media_type IS NULL) = (logo_data IS NULL))
) STRICT;

CREATE UNIQUE INDEX companies_one_current ON companies (is_current) WHERE is_current = 1;

CREATE TABLE company_addresses (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  company_id  TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('REGISTERED', 'PLANT')),
  line1       TEXT NOT NULL CHECK (length(trim(line1)) BETWEEN 1 AND 200),
  line2       TEXT CHECK (line2 IS NULL OR length(trim(line2)) BETWEEN 1 AND 200),
  line3       TEXT CHECK (line3 IS NULL OR length(trim(line3)) BETWEEN 1 AND 200),
  city        TEXT NOT NULL CHECK (length(trim(city)) BETWEEN 1 AND 100),
  state       TEXT NOT NULL CHECK (length(trim(state)) BETWEEN 1 AND 100),
  state_code  TEXT NOT NULL CHECK (state_code GLOB '[0-9][0-9]'),
  pincode     TEXT NOT NULL CHECK (pincode GLOB '[1-9][0-9][0-9][0-9][0-9][0-9]'),
  sort_order  INTEGER NOT NULL CHECK (sort_order >= 0),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (company_id, kind)
) STRICT;

CREATE INDEX company_addresses_company ON company_addresses (company_id);

CREATE TABLE company_contacts (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  company_id  TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('PHONE', 'EMAIL')),
  value       TEXT NOT NULL CHECK (length(trim(value)) BETWEEN 1 AND 200),
  label       TEXT CHECK (label IS NULL OR length(label) BETWEEN 1 AND 100),
  sort_order  INTEGER NOT NULL CHECK (sort_order >= 0),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (company_id, kind)
) STRICT;

CREATE INDEX company_contacts_company ON company_contacts (company_id);

CREATE TABLE company_bank_accounts (
  id              TEXT PRIMARY KEY CHECK (length(id) = 26),
  company_id      TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  bank_name       TEXT NOT NULL CHECK (length(trim(bank_name)) BETWEEN 1 AND 200),
  branch          TEXT CHECK (branch IS NULL OR length(trim(branch)) BETWEEN 1 AND 200),
  account_name    TEXT NOT NULL CHECK (length(trim(account_name)) BETWEEN 1 AND 200),
  account_number  TEXT NOT NULL CHECK (length(account_number) BETWEEN 9 AND 18 AND account_number NOT GLOB '*[^0-9]*'),
  ifsc            TEXT NOT NULL CHECK (length(ifsc) = 11 AND substr(ifsc, 5, 1) = '0' AND ifsc NOT GLOB '*[^A-Z0-9]*'),
  is_default      INTEGER NOT NULL CHECK (is_default IN (0, 1)),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX company_bank_accounts_company ON company_bank_accounts (company_id);
CREATE UNIQUE INDEX company_bank_one_default ON company_bank_accounts (company_id) WHERE is_default = 1;

-- Per document type, so a quotation and a tax invoice can diverge later.
-- This step's screen writes the same text to every type.
CREATE TABLE company_document_defaults (
  id              TEXT PRIMARY KEY CHECK (length(id) = 26),
  company_id      TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  document_type   TEXT NOT NULL CHECK (document_type IN ('QUOTATION', 'PROFORMA_INVOICE', 'TAX_INVOICE')),
  terms           TEXT CHECK (terms IS NULL OR length(terms) <= 8000),
  declaration     TEXT CHECK (declaration IS NULL OR length(declaration) <= 8000),
  notes           TEXT CHECK (notes IS NULL OR length(notes) <= 8000),
  jurisdiction    TEXT CHECK (jurisdiction IS NULL OR length(jurisdiction) <= 200),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (company_id, document_type)
) STRICT;

CREATE INDEX company_document_defaults_company ON company_document_defaults (company_id);

CREATE TABLE audit_logs (
  id           TEXT PRIMARY KEY CHECK (length(id) = 26),
  occurred_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id      TEXT,
  action       TEXT NOT NULL CHECK (length(action) > 0),
  entity_type  TEXT NOT NULL CHECK (length(entity_type) > 0),
  entity_id    TEXT NOT NULL CHECK (length(entity_id) > 0),
  old_value    TEXT CHECK (old_value IS NULL OR json_valid(old_value)),
  new_value    TEXT CHECK (new_value IS NULL OR json_valid(new_value)),
  summary      TEXT NOT NULL CHECK (length(summary) > 0)
) STRICT;

CREATE INDEX audit_logs_entity ON audit_logs (entity_type, entity_id);
CREATE INDEX audit_logs_occurred_at ON audit_logs (occurred_at);

CREATE TRIGGER audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;

CREATE TRIGGER audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;
