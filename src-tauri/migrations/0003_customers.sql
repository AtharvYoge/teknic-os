-- Customer master. These rows are the customer AS IT IS TODAY.
-- A finalized document will not read them. It will store a CustomerSnapshot (schemaVersion 1,
-- built by toCustomerSnapshot): name, GSTIN, PAN, billing and shipping addresses, and contact.
-- No customer is seeded. Customers are deactivated, not deleted, because a document may refer to one.
-- Phone and email are not unique: more than one customer may share them.
-- An alias is unique for one customer only. Two customers are not merged because a short name matches.

CREATE TABLE customers (
  id                        TEXT PRIMARY KEY CHECK (length(id) = 26),
  name                      TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  name_normalized           TEXT NOT NULL CHECK (length(name_normalized) BETWEEN 1 AND 200),
  gstin                     TEXT CHECK (gstin IS NULL OR (length(gstin) = 15 AND substr(gstin, 14, 1) = 'Z' AND gstin NOT GLOB '*[^A-Z0-9]*')),
  pan                       TEXT CHECK (pan IS NULL OR (length(pan) = 10 AND pan NOT GLOB '*[^A-Z0-9]*')),
  udyam_number              TEXT CHECK (udyam_number IS NULL OR length(udyam_number) = 19),
  state_code                TEXT CHECK (state_code IS NULL OR state_code GLOB '[0-9][0-9]'),
  notes                     TEXT CHECK (notes IS NULL OR length(notes) <= 8000),
  shipping_same_as_billing  INTEGER NOT NULL DEFAULT 1 CHECK (shipping_same_as_billing IN (0, 1)),
  is_active                 INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

-- NULL stays allowed, so an optional GSTIN or PAN is not forced. A present value is unique.
CREATE UNIQUE INDEX customers_gstin ON customers (gstin) WHERE gstin IS NOT NULL;
CREATE UNIQUE INDEX customers_pan ON customers (pan) WHERE pan IS NOT NULL;
CREATE INDEX customers_name_normalized ON customers (name_normalized);

CREATE TABLE customer_addresses (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('BILLING', 'SHIPPING')),
  line1       TEXT NOT NULL CHECK (length(trim(line1)) BETWEEN 1 AND 200),
  line2       TEXT CHECK (line2 IS NULL OR length(trim(line2)) BETWEEN 1 AND 200),
  line3       TEXT CHECK (line3 IS NULL OR length(trim(line3)) BETWEEN 1 AND 200),
  city        TEXT NOT NULL CHECK (length(trim(city)) BETWEEN 1 AND 100),
  state       TEXT NOT NULL CHECK (length(trim(state)) BETWEEN 1 AND 100),
  state_code  TEXT NOT NULL CHECK (state_code GLOB '[0-9][0-9]'),
  pincode     TEXT NOT NULL CHECK (pincode GLOB '[1-9][0-9][0-9][0-9][0-9][0-9]'),
  country     TEXT NOT NULL DEFAULT 'India' CHECK (length(trim(country)) BETWEEN 1 AND 100),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (customer_id, kind)
) STRICT;

CREATE INDEX customer_addresses_customer ON customer_addresses (customer_id);

-- One contact row. Empty contact information is the absence of a row, not blank columns.
CREATE TABLE customer_contacts (
  id            TEXT PRIMARY KEY CHECK (length(id) = 26),
  customer_id   TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  contact_name  TEXT CHECK (contact_name IS NULL OR length(trim(contact_name)) BETWEEN 1 AND 200),
  phone         TEXT CHECK (phone IS NULL OR length(trim(phone)) BETWEEN 1 AND 40),
  email         TEXT CHECK (email IS NULL OR length(trim(email)) BETWEEN 1 AND 200),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (customer_id),
  CHECK (contact_name IS NOT NULL OR phone IS NOT NULL OR email IS NOT NULL)
) STRICT;

CREATE INDEX customer_contacts_customer ON customer_contacts (customer_id);

CREATE TABLE customer_aliases (
  id                TEXT PRIMARY KEY CHECK (length(id) = 26),
  customer_id       TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  alias             TEXT NOT NULL CHECK (length(trim(alias)) BETWEEN 1 AND 200),
  alias_normalized  TEXT NOT NULL CHECK (length(alias_normalized) BETWEEN 1 AND 200),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (customer_id, alias_normalized)
) STRICT;

CREATE INDEX customer_aliases_normalized ON customer_aliases (alias_normalized);
