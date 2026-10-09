-- Document appearance and bank details. Additive: existing rows stay valid unchanged, and the
-- defaults reproduce the layout documents had before these columns existed.

-- Which logo client documents print. 'AUTO': the Marathi logo on Marathi documents when there is
-- one, else the main logo (the behaviour before this column). 'EN', 'MR', 'BOTH': that choice.
ALTER TABLE companies ADD COLUMN logo_display TEXT NOT NULL DEFAULT 'AUTO'
  CHECK (logo_display IN ('AUTO', 'EN', 'MR', 'BOTH'));

-- Printed logo height in millimetres. 18 is the height every document used before. The stored
-- image is never resized; this is only the size it is drawn at.
ALTER TABLE companies ADD COLUMN logo_height_mm INTEGER NOT NULL DEFAULT 18
  CHECK (logo_height_mm BETWEEN 10 AND 30);

-- Overall text size of client documents, as a percentage of the original 8.5 pt body text.
ALTER TABLE companies ADD COLUMN font_scale_percent INTEGER NOT NULL DEFAULT 100
  CHECK (font_scale_percent BETWEEN 85 AND 125);

-- Whether client documents print the company bank account. 1: as before.
ALTER TABLE companies ADD COLUMN show_bank_details INTEGER NOT NULL DEFAULT 1
  CHECK (show_bank_details IN (0, 1));

-- A draft's own choice. NULL: the company setting at finalization. Finalization copies the
-- resolved choice into issuer_snapshot; finalized rows stay protected by the existing triggers.
ALTER TABLE document_versions ADD COLUMN show_bank_details INTEGER
  CHECK (show_bank_details IS NULL OR show_bank_details IN (0, 1));
