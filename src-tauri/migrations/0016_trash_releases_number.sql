-- A document in Trash holds no number (schema 16).
--
-- Moving an issued document to Trash releases its number, so the number can be issued again, and
-- restoring it gives it a number chosen by the owner. While in Trash the document shows "XXX".
--
-- Representation. The documents table keeps its CHECKs (a non-draft row always has a fiscal year, a
-- sequence number and a display number) and its foreign keys, so no table is rebuilt. A released
-- document carries a placeholder that can never equal a real number:
--   display_number  = 'XXX~' || id     ('~' cannot occur in a real number: prefixes are A-Z, 0-9, '-')
--   sequence_number = 900000000 + k    (reserved range; real numbers stay below it; k is unique per type and year)
-- Both unique indexes therefore keep holding, and nothing is weakened for live documents. The fiscal
-- year stays, so a restore knows which series the document belongs to. The original number is kept in
-- the audit log (document.number_released, old_value) and nowhere else is it lost.
--
-- Triggers. documents_issued_no_update keeps every earlier rule (FINALIZED -> CANCELLED only) and its
-- migration-15 exception is replaced by exactly two, each allowed only for a document in Trash and only
-- when its audit row is already written:
--   release: a real number becomes the placeholder; needs 'document.number_released' with the old number;
--   assign:  the placeholder becomes a real number; needs 'document.number_assigned' with the new number.
-- Nothing else about the row may change in either case.
--
-- Counter. document_sequences_no_decrease now allows a decrease only when no document of that type and
-- fiscal year holds a real number (below 900000000) at or above the new value. Placeholders are ignored,
-- so documents in Trash never block. The check is in SQL, so no code path can bypass it.

DROP TRIGGER documents_issued_no_update;
DROP TRIGGER document_sequences_no_decrease;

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
)
BEGIN
  SELECT RAISE(ABORT, 'a finalized or cancelled document cannot be changed');
END;

CREATE TRIGGER document_sequences_no_decrease
BEFORE UPDATE ON document_sequences
WHEN NEW.next_sequence < OLD.next_sequence AND EXISTS (
  SELECT 1 FROM documents d
  WHERE d.document_type = NEW.document_type
    AND d.fiscal_year = NEW.fiscal_year
    AND d.sequence_number >= NEW.next_sequence
    AND d.sequence_number < 900000000
)
BEGIN
  SELECT RAISE(ABORT, 'a document sequence cannot move below a number that is in use');
END;

-- Documents already in Trash lose their number now, each with an audit row that keeps the old one.
INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, old_value, new_value, summary)
SELECT substr(hex(randomblob(16)), 1, 26), NULL, 'document.number_released', 'document', d.id,
       json_object('displayNumber', d.display_number, 'sequence', d.sequence_number),
       json_object('displayNumber', NULL, 'migration', 16),
       'Released the number of a document already in Trash (migration 16)'
FROM documents d
JOIN document_trash t ON t.document_id = d.id
WHERE d.sequence_number < 900000000 AND substr(d.display_number, 1, 4) <> 'XXX~';

UPDATE documents
SET sequence_number = 900000000 + (
      SELECT count(*) FROM documents d2
      WHERE d2.id <= documents.id
        AND d2.document_type = documents.document_type
        AND d2.fiscal_year = documents.fiscal_year
        AND d2.id IN (SELECT document_id FROM document_trash)
    ),
    display_number = 'XXX~' || id
WHERE id IN (SELECT document_id FROM document_trash)
  AND sequence_number < 900000000 AND substr(display_number, 1, 4) <> 'XXX~';
