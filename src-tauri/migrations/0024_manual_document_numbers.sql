-- Manual document numbers (schema 24). A deliberate, user-approved change.
--
-- The owner may type the number part of a document (QTN/2026-27/<part>): 1 to 8 letters or digits,
-- stored upper case. Digits only are padded as before (7 -> 007); a part with letters (012A) is kept
-- as typed and is a new, independent document, never a revision of 012. A blank part takes the next
-- free number: one more than the highest digits-only number this type holds in the fiscal year,
-- gaps ignored, placeholders of documents in Trash (900000000 and up) ignored.
--
-- Duplicate numbers are ALLOWED, with a warning in the app naming the other document (a stronger one
-- for tax invoices, because GST does not allow duplicate invoice numbers). So the two unique indexes
-- of schema 5 become plain indexes. Files stay apart: a later document whose number another document
-- already has gets its PDFs named with a suffix from its id (see DATABASE.md 6.12e).
--
-- The document_sequences counter is no longer the source of the next number; it is only raised, so
-- the schema 16 rule that it cannot move below a number in use never blocks a manual number.

DROP INDEX documents_number;
DROP INDEX documents_display_number;
CREATE INDEX documents_number ON documents (document_type, fiscal_year, sequence_number)
  WHERE sequence_number IS NOT NULL;
CREATE INDEX documents_display_number ON documents (document_type, upper(display_number))
  WHERE display_number IS NOT NULL;

-- The number part typed on a draft; NULL means "next free". Fixed once the document is issued.
ALTER TABLE documents ADD COLUMN requested_number TEXT CHECK (
  requested_number IS NULL
  OR (length(requested_number) BETWEEN 1 AND 8 AND requested_number NOT GLOB '*[^0-9A-Z]*')
);

CREATE TRIGGER documents_requested_number_draft_only
BEFORE UPDATE OF requested_number ON documents
WHEN OLD.status <> 'DRAFT' AND NEW.requested_number IS NOT OLD.requested_number
BEGIN
  SELECT RAISE(ABORT, 'the number of an issued document cannot be changed');
END;
