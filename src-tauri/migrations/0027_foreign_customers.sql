-- Foreign customers and an optional state code (schema 27).
--
-- 1. Address state codes become optional (customer and company addresses). A code that is present
--    must still be two digits. GST place of supply is unchanged: a document whose customer has no
--    state code still cannot be finalized until a place of supply is chosen on the document.
-- 2. A customer address outside India may carry a non-Indian postal code (1-20 characters); an
--    Indian address keeps the six-digit pincode rule.
-- 3. Customers gain an optional foreign tax registration (label + number, e.g. UAE "TRN") and two
--    optional export notes (port/destination, currency). Printed only; never used in tax.
--
-- SQLite cannot relax NOT NULL in place, so both address tables are rebuilt and every row copied
-- unchanged. Rebuilding drops their LAN sync triggers (schema 26); they are recreated word for word.
-- No other table refers to either address table.

CREATE TABLE customer_addresses_v3 (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('BILLING', 'SHIPPING')),
  line1       TEXT CHECK (line1 IS NULL OR length(trim(line1)) BETWEEN 1 AND 200),
  line2       TEXT CHECK (line2 IS NULL OR length(trim(line2)) BETWEEN 1 AND 200),
  line3       TEXT CHECK (line3 IS NULL OR length(trim(line3)) BETWEEN 1 AND 200),
  city        TEXT CHECK (city IS NULL OR length(trim(city)) BETWEEN 1 AND 100),
  state       TEXT NOT NULL CHECK (length(trim(state)) BETWEEN 1 AND 100),
  state_code  TEXT CHECK (state_code IS NULL OR state_code GLOB '[0-9][0-9]'),
  pincode     TEXT CHECK (
    pincode IS NULL
    OR (lower(trim(country)) = 'india' AND pincode GLOB '[1-9][0-9][0-9][0-9][0-9][0-9]')
    OR (lower(trim(country)) <> 'india' AND length(trim(pincode)) BETWEEN 1 AND 20)
  ),
  country     TEXT NOT NULL DEFAULT 'India' CHECK (length(trim(country)) BETWEEN 1 AND 100),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (customer_id, kind)
) STRICT;

INSERT INTO customer_addresses_v3 (
  id, customer_id, kind, line1, line2, line3, city, state, state_code, pincode, country, created_at, updated_at
)
SELECT id, customer_id, kind, line1, line2, line3, city, state, state_code, pincode, country, created_at, updated_at
FROM customer_addresses;

DROP TABLE customer_addresses;

ALTER TABLE customer_addresses_v3 RENAME TO customer_addresses;

CREATE INDEX customer_addresses_customer ON customer_addresses (customer_id);

CREATE TABLE company_addresses_v2 (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  company_id  TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('REGISTERED', 'PLANT')),
  line1       TEXT NOT NULL CHECK (length(trim(line1)) BETWEEN 1 AND 200),
  line2       TEXT CHECK (line2 IS NULL OR length(trim(line2)) BETWEEN 1 AND 200),
  line3       TEXT CHECK (line3 IS NULL OR length(trim(line3)) BETWEEN 1 AND 200),
  city        TEXT NOT NULL CHECK (length(trim(city)) BETWEEN 1 AND 100),
  state       TEXT NOT NULL CHECK (length(trim(state)) BETWEEN 1 AND 100),
  state_code  TEXT CHECK (state_code IS NULL OR state_code GLOB '[0-9][0-9]'),
  pincode     TEXT NOT NULL CHECK (pincode GLOB '[1-9][0-9][0-9][0-9][0-9][0-9]'),
  sort_order  INTEGER NOT NULL CHECK (sort_order >= 0),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (company_id, kind)
) STRICT;

INSERT INTO company_addresses_v2 (
  id, company_id, kind, line1, line2, line3, city, state, state_code, pincode, sort_order, created_at, updated_at
)
SELECT id, company_id, kind, line1, line2, line3, city, state, state_code, pincode, sort_order, created_at, updated_at
FROM company_addresses;

DROP TABLE company_addresses;

ALTER TABLE company_addresses_v2 RENAME TO company_addresses;

CREATE INDEX company_addresses_company ON company_addresses (company_id);

ALTER TABLE customers ADD COLUMN foreign_tax_label TEXT
  CHECK (foreign_tax_label IS NULL OR length(trim(foreign_tax_label)) BETWEEN 1 AND 20);
ALTER TABLE customers ADD COLUMN foreign_tax_number TEXT
  CHECK (foreign_tax_number IS NULL OR length(trim(foreign_tax_number)) BETWEEN 1 AND 30);
ALTER TABLE customers ADD COLUMN export_destination TEXT
  CHECK (export_destination IS NULL OR length(trim(export_destination)) BETWEEN 1 AND 200);
ALTER TABLE customers ADD COLUMN export_currency_note TEXT
  CHECK (export_currency_note IS NULL OR length(trim(export_currency_note)) BETWEEN 1 AND 200);

-- LAN sync triggers, as in schema 26.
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
