-- Renumber on restore (schema 15). Changes no row.
--
-- An owner may give a document in Trash a different number inside its own document type and fiscal
-- year, in the same transaction that restores it. The number lives only on the documents row
-- (sequence_number, display_number); the immutable version, its lines and its snapshots hold none,
-- so they stay exactly as they were finalized.
--
-- The only change to the immutability rules is one extra branch in documents_issued_no_update.
-- A finalized or cancelled document row may change sequence_number and display_number, and nothing
-- else, when ALL of these hold:
--   * the document is in document_trash (a restore is the only caller);
--   * the status, type, customer, fiscal year, version and dates are unchanged;
--   * an audit row 'document.renumbered' already exists for this document with exactly this old and
--     new display number (the service writes the audit row first, so no renumber is unaudited).
-- The unique indexes documents_number and documents_display_number still apply, and
-- document_sequences_no_decrease is untouched: the counter can only rise.

DROP TRIGGER documents_issued_no_update;

CREATE TRIGGER documents_issued_no_update
BEFORE UPDATE ON documents
WHEN OLD.status <> 'DRAFT' AND NOT (
  (
    OLD.status = 'FINALIZED' AND NEW.status = 'CANCELLED'
    AND NEW.document_type = OLD.document_type
    AND NEW.customer_id IS OLD.customer_id
    AND NEW.fiscal_year IS OLD.fiscal_year
    AND NEW.sequence_number IS OLD.sequence_number
    AND NEW.display_number IS OLD.display_number
    AND NEW.current_version_id IS OLD.current_version_id
    AND NEW.created_at = OLD.created_at
  )
  OR (
    NEW.status = OLD.status
    AND NEW.document_type = OLD.document_type
    AND NEW.customer_id IS OLD.customer_id
    AND NEW.fiscal_year IS OLD.fiscal_year
    AND NEW.current_version_id IS OLD.current_version_id
    AND NEW.cancelled_at IS OLD.cancelled_at
    AND NEW.cancellation_reason IS OLD.cancellation_reason
    AND NEW.created_at = OLD.created_at
    AND NEW.sequence_number IS NOT OLD.sequence_number
    AND EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = OLD.id)
    AND EXISTS (
      SELECT 1 FROM audit_logs a
      WHERE a.action = 'document.renumbered'
        AND a.entity_type = 'document'
        AND a.entity_id = OLD.id
        AND json_extract(a.old_value, '$.displayNumber') IS OLD.display_number
        AND json_extract(a.new_value, '$.displayNumber') IS NEW.display_number
        AND json_extract(a.new_value, '$.sequence') IS NEW.sequence_number
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a finalized or cancelled document cannot be changed');
END;
