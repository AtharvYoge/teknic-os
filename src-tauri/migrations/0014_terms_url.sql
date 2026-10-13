-- Terms & Conditions QR as a link. Additive: existing rows stay valid unchanged.

-- The company's terms page for each document type. NULL: no link, so a QR-mode document prints
-- the full terms page instead. Only short https links, so the printed QR stays small.
ALTER TABLE company_document_defaults ADD COLUMN terms_url TEXT
  CHECK (terms_url IS NULL OR (substr(terms_url, 1, 8) = 'https://' AND length(terms_url) BETWEEN 9 AND 60));
