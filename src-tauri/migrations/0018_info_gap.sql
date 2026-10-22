-- Gap between the logos and the company information block in the document header, in mm.
-- Additive: documents finalized earlier keep their captured header.
ALTER TABLE companies ADD COLUMN info_gap_mm INTEGER NOT NULL DEFAULT 4
  CHECK (info_gap_mm BETWEEN 0 AND 40);
