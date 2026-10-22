-- Spiral Machinery document layout. NULL: the standard layout (every existing document).
-- JSON {"rows":[{"description":text,"type":text}],"note":text|null,"kindAttn":text|null,
--       "discussionDate":"YYYY-MM-DD"|null,"basicOnly":bool}.
-- The machine itself is an ordinary priced line, so totals and tax use the existing engine.
-- Finalized versions stay immutable through the existing document_versions triggers.
ALTER TABLE document_versions ADD COLUMN spiral TEXT CHECK (spiral IS NULL OR json_valid(spiral));

