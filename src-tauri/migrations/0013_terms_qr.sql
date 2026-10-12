-- Terms & Conditions as a QR code instead of a printed page. Additive: existing rows stay valid
-- unchanged, and every document finalized before this keeps its full terms page.

-- Company default for new documents. 'PAGE': terms on their own page (the behaviour before this
-- column). 'QR': a QR code holding the document's own terms, bottom right of the last page.
ALTER TABLE companies ADD COLUMN terms_presentation TEXT NOT NULL DEFAULT 'PAGE'
  CHECK (terms_presentation IN ('PAGE', 'QR'));

-- A draft's own choice. NULL: the company setting at finalization. Finalization copies the
-- resolved choice into issuer_snapshot.
ALTER TABLE document_versions ADD COLUMN terms_presentation TEXT
  CHECK (terms_presentation IS NULL OR terms_presentation IN ('PAGE', 'QR'));

-- The sealed QR text ("TEKNIC OS T&C v1", number, SHA-256 of the terms, the terms), written in the
-- same statement that finalizes the version and protected by the existing triggers from then on.
-- Only a finalized version carries one, and never more than a printed QR can hold.
ALTER TABLE document_versions ADD COLUMN terms_qr TEXT
  CHECK (terms_qr IS NULL OR (is_final = 1 AND length(CAST(terms_qr AS BLOB)) <= 1272));
