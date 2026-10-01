-- Commercial documents: one model for Quotation, Proforma Invoice and Tax Invoice.
--
-- documents          stable identity, type, lifecycle, number (allocated only when finalized)
-- document_versions  what the document says: dates, references, tax context, terms, snapshots, totals
-- document_lines     ordered lines with the product details copied from a product snapshot
-- document_advances  advances recorded on the document (no payment ledger)
-- document_relations source → target when a document is converted
--
-- A finalized version is what was printed. It stores its own issuer and customer snapshots (JSON,
-- immutable copies) and every total from the calculation engine. Rendering a finalized document
-- never reads companies, customers or products. customer_id and product_id stay only as references.
-- Triggers below reject any change to a finalized version, its lines and its advances, and any
-- delete of a finalized or cancelled document. A draft is edited in place and has no number.
--
-- Numbering: document_number_series holds the typed format per type (prefix and digits).
-- document_sequences holds the next number per type and Indian fiscal year. It is incremented
-- only inside the finalize transaction (BEGIN IMMEDIATE), so two finalizations cannot share a
-- number; the unique indexes on documents are the last line of defence.
-- Display number = prefix/fiscal year/zero-padded sequence, e.g. QTN/2026-27/001.

CREATE TABLE document_number_series (
  document_type    TEXT PRIMARY KEY CHECK (document_type IN ('QUOTATION', 'PROFORMA_INVOICE', 'TAX_INVOICE')),
  prefix           TEXT NOT NULL CHECK (length(prefix) BETWEEN 1 AND 16 AND prefix NOT GLOB '*[^A-Z0-9-]*'),
  sequence_digits  INTEGER NOT NULL CHECK (sequence_digits BETWEEN 1 AND 6),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

-- Numbering configuration, not business data. Editable from Settings.
INSERT INTO document_number_series (document_type, prefix, sequence_digits) VALUES
  ('QUOTATION', 'QTN', 3),
  ('PROFORMA_INVOICE', 'PI', 3),
  ('TAX_INVOICE', 'INV', 3);

CREATE TABLE document_sequences (
  document_type  TEXT NOT NULL REFERENCES document_number_series (document_type),
  fiscal_year    TEXT NOT NULL CHECK (fiscal_year GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  next_sequence  INTEGER NOT NULL CHECK (next_sequence >= 1),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (document_type, fiscal_year)
) STRICT;

CREATE TABLE documents (
  id                   TEXT PRIMARY KEY CHECK (length(id) = 26),
  document_type        TEXT NOT NULL CHECK (document_type IN ('QUOTATION', 'PROFORMA_INVOICE', 'TAX_INVOICE')),
  status               TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'FINALIZED', 'CANCELLED')),
  customer_id          TEXT REFERENCES customers (id),
  fiscal_year          TEXT CHECK (fiscal_year IS NULL OR fiscal_year GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  sequence_number      INTEGER CHECK (sequence_number IS NULL OR sequence_number >= 1),
  display_number       TEXT CHECK (display_number IS NULL OR length(display_number) BETWEEN 1 AND 60),
  current_version_id   TEXT REFERENCES document_versions (id),
  cancelled_at         TEXT,
  cancellation_reason  TEXT CHECK (cancellation_reason IS NULL OR length(trim(cancellation_reason)) BETWEEN 1 AND 500),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((fiscal_year IS NULL) = (sequence_number IS NULL)),
  CHECK ((sequence_number IS NULL) = (display_number IS NULL)),
  CHECK ((status = 'DRAFT') = (display_number IS NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancellation_reason IS NOT NULL)),
  CHECK (status = 'DRAFT' OR customer_id IS NOT NULL)
) STRICT;

CREATE UNIQUE INDEX documents_number ON documents (document_type, fiscal_year, sequence_number)
  WHERE sequence_number IS NOT NULL;
CREATE UNIQUE INDEX documents_display_number ON documents (document_type, display_number)
  WHERE display_number IS NOT NULL;
CREATE INDEX documents_type_status ON documents (document_type, status);
CREATE INDEX documents_customer ON documents (customer_id);

CREATE TABLE document_versions (
  id                          TEXT PRIMARY KEY CHECK (length(id) = 26),
  document_id                 TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  version_no                  INTEGER NOT NULL CHECK (version_no >= 1),
  is_final                    INTEGER NOT NULL DEFAULT 0 CHECK (is_final IN (0, 1)),
  document_date               TEXT NOT NULL CHECK (document_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  valid_until                 TEXT CHECK (valid_until IS NULL OR valid_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  due_date                    TEXT CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  payment_terms               TEXT CHECK (payment_terms IS NULL OR length(payment_terms) <= 500),
  customer_reference          TEXT CHECK (customer_reference IS NULL OR length(customer_reference) <= 100),
  customer_reference_date     TEXT CHECK (customer_reference_date IS NULL OR customer_reference_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  internal_reference          TEXT CHECK (internal_reference IS NULL OR length(internal_reference) <= 100),
  place_of_supply_state_code  TEXT CHECK (place_of_supply_state_code IS NULL OR place_of_supply_state_code GLOB '[0-9][0-9]'),
  company_state_code          TEXT CHECK (company_state_code IS NULL OR company_state_code GLOB '[0-9][0-9]'),
  tax_type                    TEXT CHECK (tax_type IS NULL OR tax_type IN ('INTRA', 'INTER')),
  customer_name               TEXT CHECK (customer_name IS NULL OR length(customer_name) BETWEEN 1 AND 200),
  customer_gstin              TEXT CHECK (customer_gstin IS NULL OR length(customer_gstin) = 15),
  issuer_snapshot             TEXT CHECK (issuer_snapshot IS NULL OR json_valid(issuer_snapshot)),
  customer_snapshot           TEXT CHECK (customer_snapshot IS NULL OR json_valid(customer_snapshot)),
  terms                       TEXT CHECK (terms IS NULL OR length(terms) <= 8000),
  declaration                 TEXT CHECK (declaration IS NULL OR length(declaration) <= 8000),
  notes                       TEXT CHECK (notes IS NULL OR length(notes) <= 8000),
  jurisdiction                TEXT CHECK (jurisdiction IS NULL OR length(jurisdiction) <= 200),
  rounding_adjustment_paise   INTEGER NOT NULL DEFAULT 0,
  subtotal_paise              INTEGER CHECK (subtotal_paise IS NULL OR subtotal_paise >= 0),
  discount_paise              INTEGER CHECK (discount_paise IS NULL OR discount_paise >= 0),
  taxable_paise               INTEGER CHECK (taxable_paise IS NULL OR taxable_paise >= 0),
  cgst_paise                  INTEGER CHECK (cgst_paise IS NULL OR cgst_paise >= 0),
  sgst_paise                  INTEGER CHECK (sgst_paise IS NULL OR sgst_paise >= 0),
  igst_paise                  INTEGER CHECK (igst_paise IS NULL OR igst_paise >= 0),
  total_tax_paise             INTEGER CHECK (total_tax_paise IS NULL OR total_tax_paise >= 0),
  grand_total_paise           INTEGER CHECK (grand_total_paise IS NULL OR grand_total_paise >= 0),
  total_advance_paise         INTEGER CHECK (total_advance_paise IS NULL OR total_advance_paise >= 0),
  balance_due_paise           INTEGER CHECK (balance_due_paise IS NULL OR balance_due_paise >= 0),
  finalized_at                TEXT,
  created_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (document_id, version_no),
  -- Totals are stored together or not at all, and always agree with each other.
  CHECK (
    (grand_total_paise IS NULL) = (subtotal_paise IS NULL)
    AND (grand_total_paise IS NULL) = (discount_paise IS NULL)
    AND (grand_total_paise IS NULL) = (taxable_paise IS NULL)
    AND (grand_total_paise IS NULL) = (cgst_paise IS NULL)
    AND (grand_total_paise IS NULL) = (sgst_paise IS NULL)
    AND (grand_total_paise IS NULL) = (igst_paise IS NULL)
    AND (grand_total_paise IS NULL) = (total_tax_paise IS NULL)
    AND (grand_total_paise IS NULL) = (total_advance_paise IS NULL)
    AND (grand_total_paise IS NULL) = (balance_due_paise IS NULL)
  ),
  CHECK (grand_total_paise IS NULL OR taxable_paise = subtotal_paise - discount_paise),
  CHECK (grand_total_paise IS NULL OR total_tax_paise = cgst_paise + sgst_paise + igst_paise),
  CHECK (grand_total_paise IS NULL OR grand_total_paise = taxable_paise + total_tax_paise + rounding_adjustment_paise),
  CHECK (grand_total_paise IS NULL OR balance_due_paise = grand_total_paise - total_advance_paise),
  CHECK (
    is_final = 0 OR (
      grand_total_paise IS NOT NULL AND issuer_snapshot IS NOT NULL AND customer_snapshot IS NOT NULL
      AND tax_type IS NOT NULL AND company_state_code IS NOT NULL AND place_of_supply_state_code IS NOT NULL
      AND customer_name IS NOT NULL AND finalized_at IS NOT NULL
    )
  )
) STRICT;

CREATE INDEX document_versions_document ON document_versions (document_id);
CREATE INDEX document_versions_date ON document_versions (document_date);

CREATE TABLE document_lines (
  id                    TEXT PRIMARY KEY CHECK (length(id) = 26),
  version_id            TEXT NOT NULL REFERENCES document_versions (id) ON DELETE CASCADE,
  line_no               INTEGER NOT NULL CHECK (line_no >= 1),
  product_id            TEXT REFERENCES products (id),
  source_line_id        TEXT REFERENCES document_lines (id),
  product_name          TEXT NOT NULL CHECK (length(trim(product_name)) BETWEEN 1 AND 200),
  description           TEXT CHECK (description IS NULL OR length(description) <= 2000),
  hsn_sac               TEXT CHECK (hsn_sac IS NULL OR (hsn_sac NOT GLOB '*[^0-9]*' AND length(hsn_sac) IN (4, 6, 8))),
  unit                  TEXT CHECK (unit IS NULL OR unit IN ('NOS', 'SET', 'UNIT', 'KG', 'MTR', 'SQFT', 'MONTH', 'SERVICE')),
  approved_price_paise  INTEGER CHECK (approved_price_paise IS NULL OR approved_price_paise >= 0),
  unit_price_paise      INTEGER NOT NULL CHECK (unit_price_paise >= 0),
  quantity_milli        INTEGER NOT NULL CHECK (quantity_milli > 0),
  discount_kind         TEXT NOT NULL CHECK (discount_kind IN ('NONE', 'PERCENT', 'FIXED')),
  discount_bp           INTEGER CHECK (discount_bp IS NULL OR discount_bp BETWEEN 0 AND 10000),
  discount_fixed_paise  INTEGER CHECK (discount_fixed_paise IS NULL OR discount_fixed_paise >= 0),
  gst_rate_bp           INTEGER NOT NULL CHECK (gst_rate_bp IN (0, 500, 1200, 1800, 2800)),
  gross_paise           INTEGER CHECK (gross_paise IS NULL OR gross_paise >= 0),
  line_discount_paise   INTEGER CHECK (line_discount_paise IS NULL OR line_discount_paise >= 0),
  taxable_paise         INTEGER CHECK (taxable_paise IS NULL OR taxable_paise >= 0),
  cgst_paise            INTEGER CHECK (cgst_paise IS NULL OR cgst_paise >= 0),
  sgst_paise            INTEGER CHECK (sgst_paise IS NULL OR sgst_paise >= 0),
  igst_paise            INTEGER CHECK (igst_paise IS NULL OR igst_paise >= 0),
  tax_paise             INTEGER CHECK (tax_paise IS NULL OR tax_paise >= 0),
  line_total_paise      INTEGER CHECK (line_total_paise IS NULL OR line_total_paise >= 0),
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (version_id, line_no),
  CHECK ((discount_kind = 'PERCENT') = (discount_bp IS NOT NULL)),
  CHECK ((discount_kind = 'FIXED') = (discount_fixed_paise IS NOT NULL)),
  CHECK (
    (line_total_paise IS NULL) = (gross_paise IS NULL)
    AND (line_total_paise IS NULL) = (line_discount_paise IS NULL)
    AND (line_total_paise IS NULL) = (taxable_paise IS NULL)
    AND (line_total_paise IS NULL) = (cgst_paise IS NULL)
    AND (line_total_paise IS NULL) = (sgst_paise IS NULL)
    AND (line_total_paise IS NULL) = (igst_paise IS NULL)
    AND (line_total_paise IS NULL) = (tax_paise IS NULL)
  ),
  CHECK (line_total_paise IS NULL OR taxable_paise = gross_paise - line_discount_paise),
  CHECK (line_total_paise IS NULL OR tax_paise = cgst_paise + sgst_paise + igst_paise),
  CHECK (line_total_paise IS NULL OR line_total_paise = taxable_paise + tax_paise)
) STRICT;

CREATE INDEX document_lines_version ON document_lines (version_id);
CREATE INDEX document_lines_source ON document_lines (source_line_id) WHERE source_line_id IS NOT NULL;
CREATE INDEX document_lines_product ON document_lines (product_id) WHERE product_id IS NOT NULL;

CREATE TABLE document_advances (
  id            TEXT PRIMARY KEY CHECK (length(id) = 26),
  version_id    TEXT NOT NULL REFERENCES document_versions (id) ON DELETE CASCADE,
  sort_order    INTEGER NOT NULL CHECK (sort_order >= 1),
  received_on   TEXT NOT NULL CHECK (received_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  reference     TEXT CHECK (reference IS NULL OR length(reference) <= 200),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (version_id, sort_order)
) STRICT;

CREATE INDEX document_advances_version ON document_advances (version_id);

CREATE TABLE document_relations (
  id                  TEXT PRIMARY KEY CHECK (length(id) = 26),
  source_document_id  TEXT NOT NULL REFERENCES documents (id),
  target_document_id  TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('CONVERTED_TO')),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (source_document_id, target_document_id),
  CHECK (source_document_id <> target_document_id)
) STRICT;

CREATE INDEX document_relations_target ON document_relations (target_document_id);

-- A finalized version is what was printed. It is never updated or deleted.
CREATE TRIGGER document_versions_final_no_update
BEFORE UPDATE ON document_versions
WHEN OLD.is_final = 1
BEGIN
  SELECT RAISE(ABORT, 'a finalized document version cannot be changed');
END;

CREATE TRIGGER document_versions_final_no_delete
BEFORE DELETE ON document_versions
WHEN OLD.is_final = 1
BEGIN
  SELECT RAISE(ABORT, 'a finalized document version cannot be deleted');
END;

CREATE TRIGGER document_lines_final_no_insert
BEFORE INSERT ON document_lines
WHEN (SELECT is_final FROM document_versions WHERE id = NEW.version_id) = 1
BEGIN
  SELECT RAISE(ABORT, 'a finalized document version cannot be changed');
END;

CREATE TRIGGER document_lines_final_no_update
BEFORE UPDATE ON document_lines
WHEN (SELECT is_final FROM document_versions WHERE id = OLD.version_id) = 1
  OR (SELECT is_final FROM document_versions WHERE id = NEW.version_id) = 1
BEGIN
  SELECT RAISE(ABORT, 'a finalized document version cannot be changed');
END;

CREATE TRIGGER document_lines_final_no_delete
BEFORE DELETE ON document_lines
WHEN (SELECT is_final FROM document_versions WHERE id = OLD.version_id) = 1
BEGIN
  SELECT RAISE(ABORT, 'a finalized document version cannot be changed');
END;

CREATE TRIGGER document_advances_final_no_insert
BEFORE INSERT ON document_advances
WHEN (SELECT is_final FROM document_versions WHERE id = NEW.version_id) = 1
BEGIN
  SELECT RAISE(ABORT, 'a finalized document version cannot be changed');
END;

CREATE TRIGGER document_advances_final_no_update
BEFORE UPDATE ON document_advances
WHEN (SELECT is_final FROM document_versions WHERE id = OLD.version_id) = 1
  OR (SELECT is_final FROM document_versions WHERE id = NEW.version_id) = 1
BEGIN
  SELECT RAISE(ABORT, 'a finalized document version cannot be changed');
END;

CREATE TRIGGER document_advances_final_no_delete
BEFORE DELETE ON document_advances
WHEN (SELECT is_final FROM document_versions WHERE id = OLD.version_id) = 1
BEGIN
  SELECT RAISE(ABORT, 'a finalized document version cannot be changed');
END;

-- A finalized document may only become cancelled; nothing else about it changes. Cancelled is final.
CREATE TRIGGER documents_issued_no_update
BEFORE UPDATE ON documents
WHEN OLD.status <> 'DRAFT' AND NOT (
  OLD.status = 'FINALIZED' AND NEW.status = 'CANCELLED'
  AND NEW.document_type = OLD.document_type
  AND NEW.customer_id IS OLD.customer_id
  AND NEW.fiscal_year IS OLD.fiscal_year
  AND NEW.sequence_number IS OLD.sequence_number
  AND NEW.display_number IS OLD.display_number
  AND NEW.current_version_id IS OLD.current_version_id
  AND NEW.created_at = OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'a finalized or cancelled document cannot be changed');
END;

CREATE TRIGGER documents_issued_no_delete
BEFORE DELETE ON documents
WHEN OLD.status <> 'DRAFT'
BEGIN
  SELECT RAISE(ABORT, 'a finalized or cancelled document cannot be deleted');
END;

-- A number, once allocated, is never handed out again, even for a cancelled document.
CREATE TRIGGER document_sequences_no_decrease
BEFORE UPDATE ON document_sequences
WHEN NEW.next_sequence < OLD.next_sequence
BEGIN
  SELECT RAISE(ABORT, 'a document sequence cannot move backwards');
END;
