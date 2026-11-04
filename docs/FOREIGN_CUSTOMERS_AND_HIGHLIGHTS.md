# Foreign (UAE) customers, optional state code, Machine box and highlights (schema 27)

## Foreign customers
- Customers -> New/Edit customer: optional "Foreign tax ID name (e.g. TRN)", "Foreign tax ID number",
  "Port / destination (export)" and "Currency note (export)". Set the billing address country (e.g. `UAE`).
- When the billing country is the UAE (or the label is TRN) a tax number must be 15 digits.
  A blank label with a UAE number is stored as "TRN". Other countries: free text up to 30 characters.
- A non-Indian address may carry a postal code of 1-20 characters; Indian addresses keep the 6-digit pincode rule.
- GSTIN stays optional. The buyer block of every PDF prints `TRN: …`, `Port / destination: …` and
  `Currency: …` when present. Stored on `customers` (`foreign_tax_label`, `foreign_tax_number`,
  `export_destination`, `export_currency_note`) and frozen in the document's customer snapshot (`foreign`).
- No tax calculation changed.

## State code optional
- Customer and company address state codes are optional (UI, TS validation and the DB CHECKs, migration 0027).
  A supplied code must still be a valid two-digit GST code. The state name is still required.
- GST behaviour when no state code is known: unchanged. Finalizing a document whose customer has no state
  code (no GSTIN, no address code) is refused with "customer state" until a **Place of supply** is chosen on
  the document. The tax type (CGST+SGST vs IGST) is always derived from a real code; nothing is guessed.
- The company itself still needs its own state code (Company profile) to finalize, as before.

## Spiral / Slicer: Machine box and highlights
- Document editor -> Document layout (Spiral or Slicer): "Machine name" prints in a boxed "Machine:" line above the table.
- "Highlight in the PDF": add words/numbers; each occurrence (case-insensitive) in the machine name, Kind Attn.,
  rows and note prints with a #ffd702 yellow highlight or bold.
- Stored in `document_versions.spiral` JSON as `machineName` and `highlights: [{text, style: HIGHLIGHT|BOLD}]`
  (absent when unused, so older documents keep their exact JSON). The PDF payload carries structured runs
  `[{text, mark: "highlight"|"bold"|null}]`; `src-tauri/src/pdf/marks.rs` validates them (known marks only, no
  unknown keys, bounded size) before Typst renders. No HTML anywhere.

## Open questions for Atharv
1. Export tax treatment: exports to the UAE are normally zero-rated (IGST under LUT/bond, or IGST paid and
   refunded). The app still calculates GST from the place of supply as before. Do you export under LUT (no IGST,
   with an "LUT ARN" line and "Supply meant for export under LUT without payment of IGST" declaration), or with IGST?
   Should place of supply "96 - Other Countries" be offered? Not changed until you decide.
2. Invoice currency: amounts are still INR only; the currency note is printed text. Do you need AED amounts?
