-- Revisions (schema 23). A deliberate, user-approved change to one trigger; no table is rebuilt.
--
-- A finalized document may be revised in place: it keeps its row, its number and its date rules.
-- The revision is a new document_versions row (version_no + 1) edited as a draft. Finalizing it seals
-- that version and moves documents.current_version_id to it. The earlier version is never updated or
-- deleted: the document_versions, document_lines and document_advances triggers of schema 5 are
-- untouched, so it stays as hidden history for integrity and the audit log.
--
-- documents_issued_no_update is recreated from schema 16 word for word, with exactly one extra branch:
-- a FINALIZED document (not in Trash) may change current_version_id, and nothing else, to a newer
-- (higher version_no), final version of the same document, and only when the matching
-- 'document.revised' audit row (old and new version id) is already written.
--
-- Also new, and only adding refusals:
--   * a cancelled document gets no new version;
--   * document_gst_filings records that a tax invoice was reported in a GST return. It is append-only,
--     and a filed tax invoice gets no new version (correct it with cancel and reissue instead).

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
    -- Schema 23, revision: a finalized document moves to a newer, final version of itself.
    OLD.status = 'FINALIZED' AND NEW.status = 'FINALIZED'
    AND NEW.document_type = OLD.document_type
    AND NEW.customer_id IS OLD.customer_id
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
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a finalized or cancelled document cannot be changed');
END;


CREATE TABLE document_gst_filings (
  document_id  TEXT PRIMARY KEY REFERENCES documents (id),
  filed_at     TEXT NOT NULL,
  user_id      TEXT
) STRICT;

CREATE TRIGGER document_gst_filings_tax_invoice_only
BEFORE INSERT ON document_gst_filings
WHEN (SELECT document_type FROM documents WHERE id = NEW.document_id) IS NOT 'TAX_INVOICE'
  OR (SELECT status FROM documents WHERE id = NEW.document_id) IS NOT 'FINALIZED'
BEGIN
  SELECT RAISE(ABORT, 'only a finalized tax invoice can be marked as filed');
END;

CREATE TRIGGER document_gst_filings_no_update
BEFORE UPDATE ON document_gst_filings
BEGIN
  SELECT RAISE(ABORT, 'document_gst_filings is append-only');
END;

CREATE TRIGGER document_gst_filings_no_delete
BEFORE DELETE ON document_gst_filings
BEGIN
  SELECT RAISE(ABORT, 'document_gst_filings is append-only');
END;

CREATE TRIGGER document_versions_no_revision_when_closed
BEFORE INSERT ON document_versions
WHEN (SELECT status FROM documents WHERE id = NEW.document_id) = 'CANCELLED'
  OR EXISTS (SELECT 1 FROM document_gst_filings f WHERE f.document_id = NEW.document_id)
BEGIN
  SELECT RAISE(ABORT, 'a cancelled document or a filed tax invoice cannot be revised');
END;
