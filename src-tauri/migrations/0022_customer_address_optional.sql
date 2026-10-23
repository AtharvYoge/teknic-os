-- Customer address line 1, city and pincode become optional (schema 22).
--
-- A customer may be known only by state and city, or by state alone. The state and its GST state
-- code stay required: they decide the place of supply, and so CGST+SGST versus IGST.
-- A supplied pincode must still be six digits starting 1-9; a supplied line or city must not be blank.
-- SQLite cannot relax NOT NULL in place, so the table is rebuilt and every row copied unchanged.
-- No other table refers to customer_addresses, and finalized documents keep their own snapshots.
CREATE TABLE customer_addresses_v2 (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('BILLING', 'SHIPPING')),
  line1       TEXT CHECK (line1 IS NULL OR length(trim(line1)) BETWEEN 1 AND 200),
  line2       TEXT CHECK (line2 IS NULL OR length(trim(line2)) BETWEEN 1 AND 200),
  line3       TEXT CHECK (line3 IS NULL OR length(trim(line3)) BETWEEN 1 AND 200),
  city        TEXT CHECK (city IS NULL OR length(trim(city)) BETWEEN 1 AND 100),
  state       TEXT NOT NULL CHECK (length(trim(state)) BETWEEN 1 AND 100),
  state_code  TEXT NOT NULL CHECK (state_code GLOB '[0-9][0-9]'),
  pincode     TEXT CHECK (pincode IS NULL OR pincode GLOB '[1-9][0-9][0-9][0-9][0-9][0-9]'),
  country     TEXT NOT NULL DEFAULT 'India' CHECK (length(trim(country)) BETWEEN 1 AND 100),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (customer_id, kind)
) STRICT;

INSERT INTO customer_addresses_v2 (
  id, customer_id, kind, line1, line2, line3, city, state, state_code, pincode, country, created_at, updated_at
)
SELECT id, customer_id, kind, line1, line2, line3, city, state, state_code, pincode, country, created_at, updated_at
FROM customer_addresses;

DROP TABLE customer_addresses;

ALTER TABLE customer_addresses_v2 RENAME TO customer_addresses;

CREATE INDEX customer_addresses_customer ON customer_addresses (customer_id);
