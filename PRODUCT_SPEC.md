# TEKNIC OS — Product Specification

## 1. What it is

TEKNIC OS is Teknic's local business operating system: the company's **business memory** (customers, machines,
prices, every document ever issued or received) and its **document-generation system** (Quotations, Proforma
Invoices, Tax Invoices), with an AI Copilot that understands English, Marathi and mixed speech.

It runs on an ordinary Windows PC, works offline, and is designed to be maintained for years.

## 2. Users

- **Office staff** (primary): prepare quotations/PIs/invoices, look up past prices, find documents. Not technical.
  Comfortable in Marathi and English, often mixing both.
- **Owner / approver**: approves and finalizes financial documents, checks history, changes approved prices.

V1 has one local user profile; roles exist in the data model so approval rights can be enforced later.

## 3. Core promise

```
OPEN APP → TYPE WHAT YOU WANT → AI UNDERSTANDS → DRAFT APPEARS → USER REVIEWS → GENERATE
```

The AI is optional. Every document can be created and edited manually with the same result.

## 4. Scope — Version 1

| # | Area | Summary |
|---|---|---|
| 1 | Dashboard | New Quotation / New PI / New Invoice, recent documents, pending drafts, recent customers, Copilot and search entry points. No vanity charts. |
| 2 | AI Copilot | Conversation on the left, live document preview on the right. Structured commands only. |
| 3 | Customers | Master with GSTIN, addresses, contacts, aliases. Fuzzy resolution that shows the chosen customer when ambiguous. |
| 4 | Machines / Products | Canonical name, aliases, description, technical description, HSN/SAC, GST rate, unit, **approved price**, price history, active flag. |
| 5 | Quotations | `DRAFT` → `FINALIZED` → `CANCELLED`. Review and Approved are not separate statuses. |
| 6 | Proforma Invoices | Same lifecycle. Advances recorded against the document. Quotation converts into a PI. |
| 7 | Tax Invoices | Same lifecycle. Immutable after finalization. A correction is a new document. A PI converts into a tax invoice. |
| 8 | Document History | Versions and relationships (Quotation → PI → Invoice → Payment). |
| 9 | Document Vault | All generated and imported documents: search, filter, preview, open original, extracted data, related documents. |
| 10 | Search | Exact ("PI-0001"), keyword, structured ("quotations above 10 lakh"), semantic (later in V1). |
| 11 | Company Settings | Company profile, GSTIN/UDYAM, addresses, bank details, terms, numbering rules, tax configuration. |
| 12 | English / Marathi | UI fully localized; document language English / Marathi / bilingual. |
| 13 | Backup | Automatic SQLite + settings + document metadata backups with visible status and configurable retention. |
| 14 | Audit Log | Who did what, when, with old/new values for important changes. |

### Explicitly out of scope for V1
Inventory, purchase management, CRM pipelines, multi-company tenancy, cloud sync, mobile app, advanced reporting,
e-invoicing/IRN integration, accounting ledger export. The architecture must not prevent them.

## 5. Key business rules

1. **Authoritative vs historical.** The approved price in the product master is used for new documents. Prices seen
   in past documents are shown as context ("last quoted to Sample Customer: ₹8,50,000 on PI-0001") and never
   become the approved price without an explicit, audited action.
2. **Deterministic money.** All totals, taxes, round-off, advances, balances and amount-in-words come from the
   calculation engine. The AI never produces a number that is printed on a document.
3. **GST.** Intra-state supply → CGST + SGST; inter-state → IGST, decided from the company's and buyer's state
   (overridable per document, audited). Rates come from the product / configuration, not from the AI.
4. **Numbering.** Configurable prefix, padding and reset rule per document type. Numbers are allocated
   atomically; duplicates are impossible among live documents.
5. **Immutability.** A finalized document cannot be edited or deleted. Cancelling it keeps its number. A correction
   is a new document. An unnumbered draft can be deleted. An issued number changes only through Trash: moving a document to
   Trash gives its number back (it shows XXX), and restoring it needs a number the owner chooses that no other
   document of that type and fiscal year holds (all audited, with a warning that GST invoice numbers should stay
   consecutive). The owner may set the next number in Settings to any value no live document is at or above, even 1.
6. **Import safety.** Imported originals are never deleted, moved, renamed or overwritten. Source path and SHA-256
   hash are always kept. Low-confidence extracted values are flagged and never treated as authoritative.
7. **Confirmation only when it matters.** Confirm: delete, finalize, change approved price, change document number,
   change tax, move/rename originals. Do not confirm ordinary draft edits.
8. **Ask, don't guess, on money.** If a financial value is ambiguous (two approved prices, unclear advance), the
   Copilot asks. If it is unambiguous from master data, it proceeds. A historical observation and the current
   approved price are different facts. When a question does not say which one it wants, the Copilot presents both
   or asks.

## 6. Copilot command set

`CREATE_DOCUMENT`, `CHANGE_DOCUMENT_TYPE`, `ADD_ITEM`, `REMOVE_ITEM`, `CHANGE_ITEM_QUANTITY`, `CHANGE_ITEM_PRICE`,
`ADD_DISCOUNT`, `ADD_PAYMENT`, `ADD_ADVANCE`, `CHANGE_CUSTOMER`, `SEARCH_CUSTOMER`, `SEARCH_PRODUCT`,
`SEARCH_DOCUMENTS`, `SEARCH_PRICE_HISTORY`, `OPEN_DOCUMENT`, `DUPLICATE_DOCUMENT`, `GENERATE_PDF`,
`CONVERT_QUOTATION_TO_PI`, `CONVERT_PI_TO_INVOICE`.

Example — "Sample Customer साठी NC Cutter चा PI बनव आणि 5 लाख advance add कर." →

```json
[
  { "action": "CREATE_DOCUMENT", "document_type": "PROFORMA_INVOICE",
    "customer_query": "Sample Customer", "items": [{ "product_query": "NC Cutter", "quantity": 1 }] },
  { "action": "ADD_ADVANCE", "amount": { "value": 5, "unit": "LAKH" } }
]
```

Amounts from language are captured as `{value, unit}` and converted to paise by application code, not by the model.

`SEARCH_PRICE_HISTORY` and the customer and product history tools are read-only evidence. Each result carries
`authoritative: false`, the evidence status, and a source (filename and page). Verified evidence is preferred.
Rejected evidence is omitted unless the user asks to inspect it. A historical price, GSTIN, tax rate, or
description never replaces the current master.

## 7. Reference document — Teknic Proforma Invoice layout

The first template reproduces the *structure* of a real Teknic Proforma Invoice supplied by the business. The real
document is kept outside the repository; only its layout is described here and all values below are synthetic.

- Header: "Original", document title, Teknic branding and tagline, GSTIN/UIN, UDYAM, registered office, plant,
  phones, emails.
- Buyer block (name, address, phone, email) and meta block (No., Date, Dispatched by, Time, consignment/E-way bill
  number, payment terms, buyer GSTIN, P.O. number and date).
- Items table: Sr No, Description of goods (multi-line technical description), HSN, Tax %, Qty, Rate, Unit, Amount.
- Totals: Total, Packing & Forwarding/Insurance (may be text such as "In your scope"), Output IGST @18%, Round off,
  Grand total, multiple dated advance payments, Total advance, Balance payment.
- Amount chargeable in words; E.&O.E.
- Tax summary by HSN (taxable value, CGST/SGST or IGST rate and amount, tax amount in words).
- Payment terms / interest clause, jurisdiction, bank details, declaration, numbered notes, receiver's
  "Checked & OK" box, "For TEKNIC — Authorised Signatory".

Synthetic test fixture with the same arithmetic shape (see `DEVELOPMENT_PLAN.md`): taxable 8,50,000.00 ·
IGST 18% 1,53,000.00 · round-off 0.00 · total 10,03,000.00 · advances 1,50,000.00 + 2,50,000.00 = 4,00,000.00 ·
balance 6,03,000.00 · words "Ten Lakh Three Thousand Only".

## 8. Non-functional requirements

- **Offline:** everything except AI works without internet; the app says clearly when AI is unavailable.
- **Performance:** instant navigation; paginated lists; indexed queries; debounced search; imports in background.
- **Reliability:** WAL SQLite, transactions for multi-row writes, automatic backups, pre-migration backups.
- **Errors:** human-readable, localized; technical details only in logs.
- **Visual design:** clean, dense, industrial B2B. Neutral palette, one accent colour, tabular figures, no
  gradients/neon/gimmicks, restrained motion.
- **Maintainability:** strict TypeScript, small modules, migrations, tests on everything financial.

## 9. Definition of success

A non-technical employee can: open the app; find a customer and a machine; say or type the document they need; let
the AI prepare the draft; review and correct it naturally; generate a professional PDF; find it later; search
historical documents; ask about previous transactions with cited sources — in English or Marathi, on a normal
Windows PC.
