-- Document Designer storage (see docs/document-designer.md).
--
-- A design is versioned JSON (schema v1) validated by the Rust host before it is stored or
-- rendered; an invalid design is never printed (the Classic design is used instead). Rich text is
-- structured JSON (paragraphs -> runs), never HTML.

-- The working design for one document type and layout. No row: the Classic layout (today's PDF).
CREATE TABLE document_designs (
  document_type  TEXT NOT NULL CHECK (document_type IN ('QUOTATION', 'PROFORMA_INVOICE', 'TAX_INVOICE')),
  layout         TEXT NOT NULL CHECK (layout IN ('STANDARD', 'SPIRAL')),
  design_json    TEXT NOT NULL CHECK (json_valid(design_json) AND length(design_json) <= 1048576),
  updated_at     TEXT NOT NULL,
  updated_by     TEXT,
  PRIMARY KEY (document_type, layout)
) STRICT;

-- Templates saved by the owner (built-in templates ship in the binary, not here).
CREATE TABLE design_templates (
  id           TEXT PRIMARY KEY CHECK (length(id) > 0),
  name         TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  design_json  TEXT NOT NULL CHECK (json_valid(design_json) AND length(design_json) <= 1048576),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
) STRICT;

-- Images used by designs, stored once by the SHA-256 of their bytes. A processed image (for
-- example a background-removed cutout) names the original it was made from; both are kept.
CREATE TABLE design_assets (
  sha256       TEXT PRIMARY KEY CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  media_type   TEXT NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/svg+xml')),
  bytes        BLOB NOT NULL CHECK (length(bytes) BETWEEN 1 AND 524288),
  kind         TEXT NOT NULL CHECK (kind IN ('original', 'processed')),
  source_sha256 TEXT REFERENCES design_assets (sha256),
  name         TEXT,
  created_at   TEXT NOT NULL,
  CHECK ((kind = 'original') = (source_sha256 IS NULL))
) STRICT;

-- Assets never change: a new image is a new hash.
CREATE TRIGGER design_assets_no_update
BEFORE UPDATE OF sha256, media_type, bytes, kind, source_sha256 ON design_assets
BEGIN
  SELECT RAISE(ABORT, 'design assets are immutable');
END;

-- The company's brand kit: one row. Colours are #RRGGBB; fonts are bundled family names.
CREATE TABLE brand_kit (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  kit_json    TEXT NOT NULL CHECK (json_valid(kit_json) AND length(kit_json) <= 65536),
  updated_at  TEXT NOT NULL
) STRICT;

-- The design a version was finalized with, brand tokens and images resolved, captured by the
-- finalize UPDATE (same transaction). NULL: the version prints with the Classic template. The
-- existing final-version triggers make it immutable once the version is final.
ALTER TABLE document_versions ADD COLUMN design_snapshot TEXT
  CHECK (design_snapshot IS NULL OR json_valid(design_snapshot));
