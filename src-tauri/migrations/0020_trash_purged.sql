-- Records removed for good from Trash by the owner ("Delete permanently" / "Empty trash").
--
-- An issued document is never deleted: its number, versions, lines and audit history stay, so the
-- numbering and the immutability triggers are untouched. A purged document keeps its
-- document_trash row and gains a row here (a tombstone): it is hidden from Trash and cannot be
-- restored, and its PDFs are removed. A purged customer is deleted (only when nothing refers to
-- it); its row here remains so that files that could not be removed are retried.
-- files_pending = 1: some files were locked or could not be removed; the next purge retries them.
CREATE TABLE trash_purged (
  entity_type    TEXT NOT NULL CHECK (entity_type IN ('document', 'customer')),
  entity_id      TEXT NOT NULL CHECK (length(entity_id) > 0),
  purged_at      TEXT NOT NULL,
  user_id        TEXT,
  files_pending  INTEGER NOT NULL DEFAULT 0 CHECK (files_pending IN (0, 1)),
  PRIMARY KEY (entity_type, entity_id)
) STRICT;

-- A purged document stays out of Trash for good: restoring it is refused.
CREATE TRIGGER trash_purged_document_no_restore
BEFORE DELETE ON document_trash
WHEN EXISTS (SELECT 1 FROM trash_purged p WHERE p.entity_type = 'document' AND p.entity_id = OLD.document_id)
BEGIN
  SELECT RAISE(ABORT, 'a document deleted permanently cannot be restored');
END;

-- Only a document in Trash can be purged.
CREATE TRIGGER trash_purged_document_in_trash
BEFORE INSERT ON trash_purged
WHEN NEW.entity_type = 'document'
  AND NOT EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = NEW.entity_id)
BEGIN
  SELECT RAISE(ABORT, 'only a document in Trash can be deleted permanently');
END;
