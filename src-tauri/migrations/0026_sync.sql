-- LAN sync between paired TEKNIC OS computers (see docs/sync.md).
--
-- sync_rows is the per-record change log: one row per synced record holding the last change
-- (op 'U' = current state, 'D' = tombstone), when it happened, which device made it and a local,
-- increasing sequence number. Peers ask for "everything after sequence N". The triggers below keep
-- it up to date for every write, from the webview or from Rust, except while the sync engine
-- applies changes received from a peer (a row in sync_apply_guard, visible only inside that
-- transaction). The Document Vault (historical_*), sessions, the AI settings (ai.*) and the
-- sync tables themselves are never synced. users.session_hash never leaves this computer.

CREATE TABLE sync_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO sync_state (key, value) VALUES ('device_id', lower(hex(randomblob(16))));

CREATE TABLE sync_apply_guard (
  id INTEGER PRIMARY KEY CHECK (id = 1)
);

CREATE TABLE sync_rows (
  tbl        TEXT NOT NULL,
  pk         TEXT NOT NULL,
  op         TEXT NOT NULL CHECK (op IN ('U', 'D')),
  changed_at TEXT NOT NULL,
  origin     TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  PRIMARY KEY (tbl, pk)
);

CREATE UNIQUE INDEX sync_rows_seq ON sync_rows (seq);

CREATE TABLE sync_files (
  path       TEXT PRIMARY KEY,
  size       INTEGER NOT NULL,
  mtime_ms   INTEGER NOT NULL,
  hash       TEXT NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  changed_at TEXT NOT NULL,
  origin     TEXT NOT NULL,
  seq        INTEGER NOT NULL
);

CREATE UNIQUE INDEX sync_files_seq ON sync_files (seq);

CREATE TABLE sync_peers (
  device_id       TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  public_key      TEXT NOT NULL,
  address         TEXT,
  paired_at       TEXT NOT NULL,
  pulled_seq      INTEGER NOT NULL DEFAULT 0,
  acked_seq       INTEGER NOT NULL DEFAULT 0,
  pulled_file_seq INTEGER NOT NULL DEFAULT 0,
  last_sync_at    TEXT,
  last_error      TEXT
);

CREATE TABLE sync_conflicts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl           TEXT NOT NULL,
  pk            TEXT NOT NULL,
  kept_row      TEXT NOT NULL,
  kept_origin   TEXT NOT NULL,
  winner_origin TEXT NOT NULL,
  detected_at   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'REVIEW_REQUIRED' CHECK (status IN ('REVIEW_REQUIRED', 'RESOLVED')),
  resolved_at   TEXT
);

CREATE TABLE sync_problems (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  peer_id     TEXT,
  kind        TEXT NOT NULL,
  tbl         TEXT NOT NULL,
  pk          TEXT NOT NULL,
  detail      TEXT NOT NULL,
  change_json TEXT,
  created_at  TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (kind, tbl, pk)
);

-- app_settings
CREATE TRIGGER sync_app_settings_insert AFTER INSERT ON app_settings
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard) AND NEW.key NOT LIKE 'ai.%'
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('app_settings', json_array(NEW.key), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_app_settings_update AFTER UPDATE ON app_settings
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard) AND NEW.key NOT LIKE 'ai.%'
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('app_settings', json_array(NEW.key), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_app_settings_delete AFTER DELETE ON app_settings
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard) AND OLD.key NOT LIKE 'ai.%'
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('app_settings', json_array(OLD.key), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- audit_logs
CREATE TRIGGER sync_audit_logs_insert AFTER INSERT ON audit_logs
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('audit_logs', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_audit_logs_update AFTER UPDATE ON audit_logs
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('audit_logs', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_audit_logs_delete AFTER DELETE ON audit_logs
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('audit_logs', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- brand_kit
CREATE TRIGGER sync_brand_kit_insert AFTER INSERT ON brand_kit
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('brand_kit', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_brand_kit_update AFTER UPDATE ON brand_kit
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('brand_kit', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_brand_kit_delete AFTER DELETE ON brand_kit
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('brand_kit', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- companies
CREATE TRIGGER sync_companies_insert AFTER INSERT ON companies
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('companies', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_companies_update AFTER UPDATE ON companies
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('companies', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_companies_delete AFTER DELETE ON companies
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('companies', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- company_addresses
CREATE TRIGGER sync_company_addresses_insert AFTER INSERT ON company_addresses
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_addresses', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_company_addresses_update AFTER UPDATE ON company_addresses
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_addresses', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_company_addresses_delete AFTER DELETE ON company_addresses
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_addresses', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- company_bank_accounts
CREATE TRIGGER sync_company_bank_accounts_insert AFTER INSERT ON company_bank_accounts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_bank_accounts', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_company_bank_accounts_update AFTER UPDATE ON company_bank_accounts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_bank_accounts', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_company_bank_accounts_delete AFTER DELETE ON company_bank_accounts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_bank_accounts', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- company_contacts
CREATE TRIGGER sync_company_contacts_insert AFTER INSERT ON company_contacts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_contacts', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_company_contacts_update AFTER UPDATE ON company_contacts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_contacts', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_company_contacts_delete AFTER DELETE ON company_contacts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_contacts', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- company_document_defaults
CREATE TRIGGER sync_company_document_defaults_insert AFTER INSERT ON company_document_defaults
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_document_defaults', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_company_document_defaults_update AFTER UPDATE ON company_document_defaults
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_document_defaults', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_company_document_defaults_delete AFTER DELETE ON company_document_defaults
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('company_document_defaults', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- customers
CREATE TRIGGER sync_customers_insert AFTER INSERT ON customers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customers', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customers_update AFTER UPDATE ON customers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customers', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customers_delete AFTER DELETE ON customers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customers', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- customer_addresses
CREATE TRIGGER sync_customer_addresses_insert AFTER INSERT ON customer_addresses
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_addresses', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customer_addresses_update AFTER UPDATE ON customer_addresses
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_addresses', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customer_addresses_delete AFTER DELETE ON customer_addresses
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_addresses', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- customer_aliases
CREATE TRIGGER sync_customer_aliases_insert AFTER INSERT ON customer_aliases
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_aliases', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customer_aliases_update AFTER UPDATE ON customer_aliases
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_aliases', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customer_aliases_delete AFTER DELETE ON customer_aliases
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_aliases', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- customer_contacts
CREATE TRIGGER sync_customer_contacts_insert AFTER INSERT ON customer_contacts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_contacts', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customer_contacts_update AFTER UPDATE ON customer_contacts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_contacts', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customer_contacts_delete AFTER DELETE ON customer_contacts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_contacts', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- customer_trash
CREATE TRIGGER sync_customer_trash_insert AFTER INSERT ON customer_trash
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_trash', json_array(NEW.customer_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customer_trash_update AFTER UPDATE ON customer_trash
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_trash', json_array(NEW.customer_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_customer_trash_delete AFTER DELETE ON customer_trash
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('customer_trash', json_array(OLD.customer_id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- design_assets
CREATE TRIGGER sync_design_assets_insert AFTER INSERT ON design_assets
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('design_assets', json_array(NEW.sha256), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_design_assets_update AFTER UPDATE ON design_assets
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('design_assets', json_array(NEW.sha256), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_design_assets_delete AFTER DELETE ON design_assets
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('design_assets', json_array(OLD.sha256), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- design_templates
CREATE TRIGGER sync_design_templates_insert AFTER INSERT ON design_templates
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('design_templates', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_design_templates_update AFTER UPDATE ON design_templates
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('design_templates', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_design_templates_delete AFTER DELETE ON design_templates
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('design_templates', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_designs
CREATE TRIGGER sync_document_designs_insert AFTER INSERT ON document_designs
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_designs', json_array(NEW.document_type, NEW.layout), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_designs_update AFTER UPDATE ON document_designs
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_designs', json_array(NEW.document_type, NEW.layout), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_designs_delete AFTER DELETE ON document_designs
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_designs', json_array(OLD.document_type, OLD.layout), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_number_series
CREATE TRIGGER sync_document_number_series_insert AFTER INSERT ON document_number_series
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_number_series', json_array(NEW.document_type), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_number_series_update AFTER UPDATE ON document_number_series
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_number_series', json_array(NEW.document_type), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_number_series_delete AFTER DELETE ON document_number_series
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_number_series', json_array(OLD.document_type), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_sequences
CREATE TRIGGER sync_document_sequences_insert AFTER INSERT ON document_sequences
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_sequences', json_array(NEW.document_type, NEW.fiscal_year), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_sequences_update AFTER UPDATE ON document_sequences
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_sequences', json_array(NEW.document_type, NEW.fiscal_year), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_sequences_delete AFTER DELETE ON document_sequences
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_sequences', json_array(OLD.document_type, OLD.fiscal_year), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- documents
CREATE TRIGGER sync_documents_insert AFTER INSERT ON documents
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('documents', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_documents_update AFTER UPDATE ON documents
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('documents', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_documents_delete AFTER DELETE ON documents
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('documents', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_versions
CREATE TRIGGER sync_document_versions_insert AFTER INSERT ON document_versions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_versions', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_versions_update AFTER UPDATE ON document_versions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_versions', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_versions_delete AFTER DELETE ON document_versions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_versions', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_lines
CREATE TRIGGER sync_document_lines_insert AFTER INSERT ON document_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_lines_update AFTER UPDATE ON document_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_lines_delete AFTER DELETE ON document_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_lines', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_advances
CREATE TRIGGER sync_document_advances_insert AFTER INSERT ON document_advances
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_advances', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_advances_update AFTER UPDATE ON document_advances
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_advances', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_advances_delete AFTER DELETE ON document_advances
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_advances', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_relations
CREATE TRIGGER sync_document_relations_insert AFTER INSERT ON document_relations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_relations', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_relations_update AFTER UPDATE ON document_relations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_relations', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_relations_delete AFTER DELETE ON document_relations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_relations', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_trash
CREATE TRIGGER sync_document_trash_insert AFTER INSERT ON document_trash
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_trash', json_array(NEW.document_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_trash_update AFTER UPDATE ON document_trash
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_trash', json_array(NEW.document_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_trash_delete AFTER DELETE ON document_trash
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_trash', json_array(OLD.document_id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- document_gst_filings
CREATE TRIGGER sync_document_gst_filings_insert AFTER INSERT ON document_gst_filings
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_gst_filings', json_array(NEW.document_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_gst_filings_update AFTER UPDATE ON document_gst_filings
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_gst_filings', json_array(NEW.document_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_document_gst_filings_delete AFTER DELETE ON document_gst_filings
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('document_gst_filings', json_array(OLD.document_id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- trash_purged
CREATE TRIGGER sync_trash_purged_insert AFTER INSERT ON trash_purged
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('trash_purged', json_array(NEW.entity_type, NEW.entity_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_trash_purged_update AFTER UPDATE ON trash_purged
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('trash_purged', json_array(NEW.entity_type, NEW.entity_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_trash_purged_delete AFTER DELETE ON trash_purged
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('trash_purged', json_array(OLD.entity_type, OLD.entity_id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- products
CREATE TRIGGER sync_products_insert AFTER INSERT ON products
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('products', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_products_update AFTER UPDATE ON products
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('products', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_products_delete AFTER DELETE ON products
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('products', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- product_aliases
CREATE TRIGGER sync_product_aliases_insert AFTER INSERT ON product_aliases
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('product_aliases', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_product_aliases_update AFTER UPDATE ON product_aliases
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('product_aliases', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_product_aliases_delete AFTER DELETE ON product_aliases
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('product_aliases', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- product_prices
CREATE TRIGGER sync_product_prices_insert AFTER INSERT ON product_prices
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('product_prices', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_product_prices_update AFTER UPDATE ON product_prices
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('product_prices', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_product_prices_delete AFTER DELETE ON product_prices
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('product_prices', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- users
CREATE TRIGGER sync_users_insert AFTER INSERT ON users
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('users', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_users_update AFTER UPDATE OF display_name, username, role, password_hash, is_active, created_at, updated_at, recovery_hash ON users
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('users', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_users_delete AFTER DELETE ON users
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('users', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

-- Every record that already exists is part of the first exchange. The epoch timestamp means
-- any later real edit, on either computer, wins over the seeded state.
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'app_settings', json_array(key), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM app_settings WHERE key NOT LIKE 'ai.%';
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'audit_logs', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM audit_logs;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'brand_kit', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM brand_kit;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'companies', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM companies;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'company_addresses', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM company_addresses;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'company_bank_accounts', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM company_bank_accounts;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'company_contacts', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM company_contacts;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'company_document_defaults', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM company_document_defaults;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'customers', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM customers;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'customer_addresses', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM customer_addresses;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'customer_aliases', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM customer_aliases;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'customer_contacts', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM customer_contacts;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'customer_trash', json_array(customer_id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM customer_trash;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'design_assets', json_array(sha256), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM design_assets;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'design_templates', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM design_templates;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_designs', json_array(document_type, layout), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_designs;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_number_series', json_array(document_type), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_number_series;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_sequences', json_array(document_type, fiscal_year), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_sequences;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'documents', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM documents;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_versions', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_versions;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_lines', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_lines;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_advances', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_advances;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_relations', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_relations;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_trash', json_array(document_id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_trash;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'document_gst_filings', json_array(document_id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM document_gst_filings;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'trash_purged', json_array(entity_type, entity_id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM trash_purged;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'products', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM products;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'product_aliases', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM product_aliases;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'product_prices', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM product_prices;
INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
SELECT 'users', json_array(id), 'U', '1970-01-01T00:00:00.000Z',
  (SELECT value FROM sync_state WHERE key = 'device_id'),
  (SELECT coalesce(max(seq), 0) FROM sync_rows) + row_number() OVER (ORDER BY rowid)
FROM users;
