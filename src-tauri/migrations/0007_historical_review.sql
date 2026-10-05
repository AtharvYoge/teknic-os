-- Field review needs two things the existing check cannot store.
--
-- historical_document_fields.field_status had no rejected state, and a correction
-- overwrote the printed value. SQLite cannot alter a CHECK, so this rebuilds that
-- one table, copies every existing row, and adds a nullable original_value.
-- NULL means the current value is still the extracted text.
-- The first correction copies that text into original_value and then updates value.
-- Page, source span, the file hash and the body are not part of this change.
-- Nothing here writes customers, products or official documents.

CREATE TABLE historical_document_fields_v2 (
  id             TEXT PRIMARY KEY,
  document_id    TEXT NOT NULL REFERENCES historical_documents (id),
  field_key      TEXT NOT NULL CHECK (field_key IN (
                   'document_type', 'document_number', 'document_date', 'customer_name', 'customer_gstin',
                   'customer_address', 'product_name', 'hsn_sac', 'quantity', 'unit', 'unit_price',
                   'discount', 'tax_rate', 'cgst', 'sgst', 'igst', 'taxable_amount', 'grand_total',
                   'advance', 'balance', 'po_number', 'payment_terms'
                 )),
  value          TEXT NOT NULL,
  confidence     INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 10000),
  page           INTEGER CHECK (page IS NULL OR page >= 1),
  source_span    TEXT,
  field_status   TEXT NOT NULL CHECK (field_status IN ('AUTO', 'NEEDS_REVIEW', 'CONFIRMED', 'CORRECTED', 'REJECTED')),
  original_value TEXT,
  UNIQUE (document_id, field_key)
) STRICT;

INSERT INTO historical_document_fields_v2 (
  id, document_id, field_key, value, confidence, page, source_span, field_status, original_value
)
SELECT id, document_id, field_key, value, confidence, page, source_span, field_status, NULL
FROM historical_document_fields;

DROP TABLE historical_document_fields;

ALTER TABLE historical_document_fields_v2 RENAME TO historical_document_fields;

CREATE INDEX historical_fields_lookup ON historical_document_fields (field_key, value);
