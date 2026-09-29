-- Machine / product master. These rows are the catalog AS IT IS TODAY.
-- A finalized document will not read them. It will store a ProductSnapshot (schemaVersion 1,
-- built by toProductSnapshot): name, description, HSN/SAC, unit, default GST rate, and the
-- approved price that was current when the document was created.
-- current_price_paise is the authoritative approved price.
-- product_prices is append-only history. The service inserts one history row in the same
-- transaction whenever that approved price changes. History rows are not edited.
-- The price later printed on a document is the snapshot, not this table.
-- No product is seeded. Products are deactivated, not deleted.
-- An alias is unique for one product only. Two products are not merged because a short name matches.
-- HSN/SAC is not unique: more than one product may share a code.
-- GST rates are basis points and must stay in step with GST_RATES_BP in the product module.

CREATE TABLE products (
  id                    TEXT PRIMARY KEY CHECK (length(id) = 26),
  canonical_name        TEXT NOT NULL CHECK (length(trim(canonical_name)) BETWEEN 1 AND 200),
  name_normalized       TEXT NOT NULL CHECK (length(name_normalized) BETWEEN 1 AND 200),
  description           TEXT CHECK (description IS NULL OR length(description) <= 2000),
  technical_notes       TEXT CHECK (technical_notes IS NULL OR length(technical_notes) <= 8000),
  hsn_sac               TEXT CHECK (hsn_sac IS NULL OR (hsn_sac NOT GLOB '*[^0-9]*' AND length(hsn_sac) IN (4, 6, 8))),
  default_gst_rate_bp   INTEGER CHECK (default_gst_rate_bp IS NULL OR default_gst_rate_bp IN (0, 500, 1200, 1800, 2800)),
  unit                  TEXT CHECK (unit IS NULL OR unit IN ('NOS', 'SET', 'UNIT', 'KG', 'MTR', 'SQFT', 'MONTH', 'SERVICE')),
  current_price_paise   INTEGER CHECK (current_price_paise IS NULL OR current_price_paise >= 0),
  is_active             INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE UNIQUE INDEX products_name_normalized ON products (name_normalized);
CREATE INDEX products_hsn ON products (hsn_sac) WHERE hsn_sac IS NOT NULL;

CREATE TABLE product_aliases (
  id                TEXT PRIMARY KEY CHECK (length(id) = 26),
  product_id        TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  alias             TEXT NOT NULL CHECK (length(trim(alias)) BETWEEN 1 AND 200),
  alias_normalized  TEXT NOT NULL CHECK (length(alias_normalized) BETWEEN 1 AND 200),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (product_id, alias_normalized)
) STRICT;

CREATE INDEX product_aliases_normalized ON product_aliases (alias_normalized);

CREATE TABLE product_prices (
  id            TEXT PRIMARY KEY CHECK (length(id) = 26),
  product_id    TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  price_paise   INTEGER NOT NULL CHECK (price_paise >= 0),
  effective_at  TEXT NOT NULL,
  reason        TEXT CHECK (reason IS NULL OR length(reason) <= 200),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX product_prices_product ON product_prices (product_id, effective_at);
