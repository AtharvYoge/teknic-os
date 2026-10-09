-- Document identity settings. Additive: existing rows stay valid unchanged.

-- Whether client documents print the legal name as a smaller line under a different display name.
-- 1 for existing companies: tax invoices keep the legal name they printed before, and quotations and
-- proforma invoices now show it too. Finalized documents keep the rule captured in their snapshot.
ALTER TABLE companies ADD COLUMN show_legal_name INTEGER NOT NULL DEFAULT 1
  CHECK (show_legal_name IN (0, 1));

-- Name printed after "For" above the signature. NULL: the legal name when it is shown, else the
-- display name (the behaviour before this column existed).
ALTER TABLE companies ADD COLUMN signature_name TEXT
  CHECK (signature_name IS NULL OR length(trim(signature_name)) BETWEEN 1 AND 200);
