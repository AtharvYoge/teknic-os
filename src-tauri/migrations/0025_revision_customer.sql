-- Revisions may change the customer (schema 25). A deliberate, user-approved change to one trigger.
--
-- The same client sometimes asks for a different name on a document. documents_issued_no_update is
-- recreated from schema 23 word for word, except in the revision branch: customer_id may now change
-- to an existing customer, and the 'document.revised' audit row must also name the new customer
-- ($.customerId). Every other branch and protection is identical. A revision may also switch between
-- the standard and spiral layout; the app moves the customer-folder copy of the PDF accordingly.

-- The customer a pending revision will carry, chosen while it is edited. Only unsealed versions are
-- ever written (document_versions_final_no_update), so a sealed version keeps whatever it had.
ALTER TABLE document_versions ADD COLUMN revision_customer_id TEXT REFERENCES customers (id);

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
    AND EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = OLD.id)
    AND (
      (
        substr(OLD.display_number, 1, 4) <> 'XXX~'
        AND OLD.sequence_number < 900000000
        AND NEW.display_number = 'XXX~' || OLD.id
        AND NEW.sequence_number >= 900000000
        AND EXISTS (
          SELECT 1 FROM audit_logs a
          WHERE a.action = 'document.number_released'
            AND a.entity_type = 'document'
            AND a.entity_id = OLD.id
            AND json_extract(a.old_value, '$.displayNumber') IS OLD.display_number
            AND json_extract(a.old_value, '$.sequence') IS OLD.sequence_number
        )
      )
      OR (
        substr(OLD.display_number, 1, 4) = 'XXX~'
        AND substr(NEW.display_number, 1, 4) <> 'XXX~'
        AND NEW.sequence_number >= 1
        AND NEW.sequence_number < 900000000
        AND EXISTS (
          SELECT 1 FROM audit_logs a
          WHERE a.action = 'document.number_assigned'
            AND a.entity_type = 'document'
            AND a.entity_id = OLD.id
            AND json_extract(a.new_value, '$.displayNumber') IS NEW.display_number
            AND json_extract(a.new_value, '$.sequence') IS NEW.sequence_number
        )
      )
    )
  )
  OR (
    -- Schema 23, revision (schema 25: the customer may change): a finalized document moves to a newer, final version of itself.
    OLD.status = 'FINALIZED' AND NEW.status = 'FINALIZED'
    AND NEW.document_type = OLD.document_type
    AND NEW.customer_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM customers c WHERE c.id = NEW.customer_id)
    AND NEW.fiscal_year IS OLD.fiscal_year
    AND NEW.sequence_number IS OLD.sequence_number
    AND NEW.display_number IS OLD.display_number
    AND NEW.cancelled_at IS OLD.cancelled_at
    AND NEW.cancellation_reason IS OLD.cancellation_reason
    AND NEW.created_at = OLD.created_at
    AND NEW.current_version_id IS NOT OLD.current_version_id
    AND NOT EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = OLD.id)
    AND EXISTS (
      SELECT 1 FROM document_versions n JOIN document_versions o ON o.id = OLD.current_version_id
      WHERE n.id = NEW.current_version_id
        AND n.document_id = OLD.id
        AND o.document_id = OLD.id
        AND n.is_final = 1
        AND n.version_no > o.version_no
    )
    AND EXISTS (
      SELECT 1 FROM audit_logs a
      WHERE a.action = 'document.revised'
        AND a.entity_type = 'document'
        AND a.entity_id = OLD.id
        AND json_extract(a.old_value, '$.versionId') IS OLD.current_version_id
        AND json_extract(a.new_value, '$.versionId') IS NEW.current_version_id
        AND json_extract(a.new_value, '$.customerId') IS NEW.customer_id
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a finalized or cancelled document cannot be changed');
END;
