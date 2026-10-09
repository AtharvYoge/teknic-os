-- Two company phone numbers, and a Trash for customers and issued documents.
-- Existing rows are copied unchanged. No business row is updated or deleted here.

-- company_contacts allowed one row per kind. A second phone needs one row per (kind, position).
-- SQLite cannot alter a UNIQUE constraint, so the table is rebuilt and every row copied.
CREATE TABLE company_contacts_v2 (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  company_id  TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('PHONE', 'EMAIL')),
  value       TEXT NOT NULL CHECK (length(trim(value)) BETWEEN 1 AND 200),
  label       TEXT CHECK (label IS NULL OR length(label) BETWEEN 1 AND 100),
  sort_order  INTEGER NOT NULL CHECK (sort_order >= 0),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (company_id, kind, sort_order)
) STRICT;

INSERT INTO company_contacts_v2 (id, company_id, kind, value, label, sort_order, created_at, updated_at)
SELECT id, company_id, kind, value, label, sort_order, created_at, updated_at FROM company_contacts;

DROP TABLE company_contacts;

ALTER TABLE company_contacts_v2 RENAME TO company_contacts;

CREATE INDEX company_contacts_company ON company_contacts (company_id);

-- Trash hides a record from ordinary lists without changing or deleting it.
-- A customer in Trash can be restored, or deleted for good when nothing refers to it.
CREATE TABLE customer_trash (
  customer_id  TEXT PRIMARY KEY REFERENCES customers (id) ON DELETE CASCADE,
  trashed_at   TEXT NOT NULL,
  user_id      TEXT
) STRICT;

-- An issued (finalized or cancelled) document in Trash keeps its number, versions, lines,
-- conversions and audit history. It is only left out of ordinary lists. Drafts are deleted
-- instead, so they never enter Trash.
CREATE TABLE document_trash (
  document_id  TEXT PRIMARY KEY REFERENCES documents (id) ON DELETE CASCADE,
  trashed_at   TEXT NOT NULL,
  user_id      TEXT
) STRICT;

CREATE TRIGGER document_trash_issued_only
BEFORE INSERT ON document_trash
WHEN (SELECT status FROM documents WHERE id = NEW.document_id) IS NOT 'FINALIZED'
  AND (SELECT status FROM documents WHERE id = NEW.document_id) IS NOT 'CANCELLED'
BEGIN
  SELECT RAISE(ABORT, 'only an issued document can be moved to Trash');
END;
