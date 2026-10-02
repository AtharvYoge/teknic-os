-- Historical documents are evidence. They are not rows in documents, and they do not
-- change customers, products, company profile, tax setup or official numbering.
--
-- A file is identified by its SHA-256. The original path is recorded and never renamed,
-- moved or overwritten by these tables. A later import of the same bytes is a duplicate.
-- A later import of the same path with different bytes keeps the previous evidence row
-- and adds a new one (previous_document_id).
--
-- Search uses historical_search_grams (character trigrams, including Devanagari).
-- There is no FTS table here: SQLite's default tokenizer splits Marathi words apart.

CREATE TABLE historical_import_jobs (
  id            TEXT PRIMARY KEY,
  root_path     TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('RUNNING', 'COMPLETED')),
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  found_count   INTEGER NOT NULL DEFAULT 0 CHECK (found_count >= 0),
  imported_count INTEGER NOT NULL DEFAULT 0 CHECK (imported_count >= 0),
  duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  changed_count INTEGER NOT NULL DEFAULT 0 CHECK (changed_count >= 0),
  failed_count  INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  unreadable_count INTEGER NOT NULL DEFAULT 0 CHECK (unreadable_count >= 0)
) STRICT;

CREATE TABLE historical_import_items (
  id           TEXT PRIMARY KEY,
  job_id       TEXT NOT NULL REFERENCES historical_import_jobs (id),
  source_path  TEXT NOT NULL,
  filename     TEXT NOT NULL,
  outcome      TEXT NOT NULL CHECK (outcome IN ('IMPORTED', 'ALREADY_IMPORTED', 'CHANGED', 'FAILED', 'UNREADABLE')),
  sha256       TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  error_code   TEXT,
  created_at   TEXT NOT NULL
) STRICT;

CREATE INDEX historical_import_items_job ON historical_import_items (job_id);

CREATE TABLE historical_documents (
  id                         TEXT PRIMARY KEY,
  sha256                     TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64),
  filename                   TEXT NOT NULL,
  source_path                TEXT NOT NULL,
  size_bytes                 INTEGER NOT NULL CHECK (size_bytes >= 0),
  modified_at                TEXT NOT NULL,
  imported_at                TEXT NOT NULL,
  media_type                 TEXT NOT NULL,
  classification             TEXT NOT NULL CHECK (classification IN (
                               'QUOTATION', 'PROFORMA_INVOICE', 'TAX_INVOICE', 'PURCHASE_ORDER', 'OTHER', 'UNKNOWN'
                             )),
  classification_confidence  INTEGER NOT NULL CHECK (classification_confidence BETWEEN 0 AND 10000),
  status                     TEXT NOT NULL CHECK (status IN ('IMPORTED', 'REVIEW_REQUIRED', 'VERIFIED', 'REJECTED')),
  document_number            TEXT,
  document_date              TEXT,
  previous_document_id       TEXT REFERENCES historical_documents (id),
  reviewed_at                TEXT
) STRICT;

CREATE INDEX historical_documents_status ON historical_documents (status);
CREATE INDEX historical_documents_classification ON historical_documents (classification);
CREATE INDEX historical_documents_number ON historical_documents (document_number);

-- The file currently found at a path. Older evidence rows stay when the file changes.
CREATE TABLE historical_path_heads (
  source_path  TEXT PRIMARY KEY,
  document_id  TEXT NOT NULL REFERENCES historical_documents (id),
  sha256       TEXT NOT NULL
) STRICT;

CREATE TABLE historical_sightings (
  id           TEXT PRIMARY KEY,
  sha256       TEXT NOT NULL,
  source_path  TEXT NOT NULL,
  filename     TEXT NOT NULL,
  modified_at  TEXT NOT NULL,
  seen_at      TEXT NOT NULL,
  job_id       TEXT NOT NULL REFERENCES historical_import_jobs (id),
  UNIQUE (sha256, source_path)
) STRICT;

CREATE TABLE historical_document_text (
  document_id  TEXT PRIMARY KEY REFERENCES historical_documents (id),
  extractor    TEXT NOT NULL CHECK (extractor IN ('text', 'pdf', 'ocr')),
  char_count   INTEGER NOT NULL CHECK (char_count >= 0)
) STRICT;

-- The text itself is stored for local search only. Copilot tools do not select this column.
-- A separate body table keeps a capped copy. Application code must not write it to logs.
CREATE TABLE historical_document_bodies (
  document_id  TEXT PRIMARY KEY REFERENCES historical_documents (id),
  body         TEXT NOT NULL
) STRICT;

CREATE TABLE historical_document_fields (
  id           TEXT PRIMARY KEY,
  document_id  TEXT NOT NULL REFERENCES historical_documents (id),
  field_key    TEXT NOT NULL CHECK (field_key IN (
                 'document_type', 'document_number', 'document_date', 'customer_name', 'customer_gstin',
                 'customer_address', 'product_name', 'hsn_sac', 'quantity', 'unit', 'unit_price',
                 'discount', 'tax_rate', 'cgst', 'sgst', 'igst', 'taxable_amount', 'grand_total',
                 'advance', 'balance', 'po_number', 'payment_terms'
               )),
  value        TEXT NOT NULL,
  confidence   INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 10000),
  page         INTEGER CHECK (page IS NULL OR page >= 1),
  source_span  TEXT,
  field_status TEXT NOT NULL CHECK (field_status IN ('AUTO', 'NEEDS_REVIEW', 'CONFIRMED', 'CORRECTED')),
  UNIQUE (document_id, field_key)
) STRICT;

CREATE INDEX historical_fields_lookup ON historical_document_fields (field_key, value);

CREATE TABLE historical_document_links (
  id           TEXT PRIMARY KEY,
  document_id  TEXT NOT NULL REFERENCES historical_documents (id),
  entity_type  TEXT NOT NULL CHECK (entity_type IN ('customer', 'product')),
  entity_id    TEXT NOT NULL,
  linked_at    TEXT NOT NULL,
  UNIQUE (document_id, entity_type)
) STRICT;

-- Observed prices from evidence. product_id is set only after an explicit link.
-- Nothing here writes products.current price.
CREATE TABLE historical_price_observations (
  id             TEXT PRIMARY KEY,
  document_id    TEXT NOT NULL REFERENCES historical_documents (id),
  product_label  TEXT NOT NULL,
  product_id     TEXT REFERENCES products (id) ON DELETE SET NULL,
  observed_on    TEXT,
  price_paise    INTEGER NOT NULL CHECK (price_paise >= 0),
  confidence     INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 10000),
  evidence_status TEXT NOT NULL
) STRICT;

CREATE INDEX historical_prices_document ON historical_price_observations (document_id);
CREATE INDEX historical_prices_label ON historical_price_observations (product_label);

CREATE TABLE historical_extraction_runs (
  id           TEXT PRIMARY KEY,
  document_id  TEXT NOT NULL REFERENCES historical_documents (id),
  started_at   TEXT NOT NULL,
  finished_at  TEXT NOT NULL,
  extractor    TEXT NOT NULL,
  ocr_engine   TEXT,
  state        TEXT NOT NULL CHECK (state IN ('OK', 'FAILED')),
  error_code   TEXT
) STRICT;

CREATE TABLE historical_search_grams (
  gram         TEXT NOT NULL,
  document_id  TEXT NOT NULL REFERENCES historical_documents (id),
  PRIMARY KEY (gram, document_id)
) STRICT;
