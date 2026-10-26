# TEKNIC OS — Database

SQLite, one file: `<data root>/data/teknic.db` (default data root `%ProgramData%\TEKNIC OS`, shared by all Windows
users; see `ARCHITECTURE.md` §7). Accessed by the application only through `SqlDatabase` (`ARCHITECTURE.md` §5).

## 1. Status

| Migration | Contents | Phase |
|---|---|---|
| `0001_app_settings.sql` | `app_settings` | 0 ✅ |
| `0002_company_profile.sql` | current company profile + append-only `audit_logs` | 1 ✅ |
| `0003_customers.sql` | customer master: identity, addresses, contact, aliases | 1 ✅ |
| `0004_products.sql` | product master: identity, aliases, current price, price history | 1 ✅ |
| `0005_documents.sql` | documents, versions, lines, advances, relations, numbering | 1 ✅ |
| `0006_…` to `0009_…` | evidence, field review, users, identity and presentation (§6.6–6.9) | 1+ ✅ |
| `0010_contacts_and_trash.sql` | second company phone, customer and document Trash (§6.10) | 12 ✅ |
| `0011_document_identity.sql` | legal-name toggle and "For" name on companies (§6.11) | 12 ✅ |
| `0012_document_appearance.sql` | logo choice and size, text size, bank-details default and per-draft choice (§6.12) | 12 ✅ |
| `0013_terms_qr.sql` | terms as a QR code: company default, per-draft choice, captured QR content (§6.12a) | 13 ✅ |
| `0014_terms_url.sql` | terms page link per document type for the QR (§6.12a) | 14 ✅ |
| `0015_renumber_on_restore.sql` | one audited, Trash-only exception to the issued-document number lock (§6.12b); superseded by 0016 | 15 ✅ |
| `0016_trash_releases_number.sql` | Trash releases a document's number, restore assigns one; the counter may be lowered below no live number (§6.12c) | 16 ✅ |

Migrations live in `src-tauri/migrations/` and are applied by the Rust host at startup. `schema_migrations` is created
by the runner itself.

## 2. Connection settings

Set by the Rust host (`src-tauri/src/database/connection.rs`) and mirrored by the test driver.

| Pragma / flag | Value | Why |
|---|---|---|
| `journal_mode` | `WAL` | Readers don't block the writer; crash-safe. Requires a local disk. |
| `synchronous` | `FULL` | Durable commits for financial data. |
| `foreign_keys` | `ON` | Referential integrity is enforced, not hoped for. |
| `busy_timeout` | `5000` | Tolerates brief locks (backup running, second Windows user). |
| `SQLITE_DBCONFIG_DEFENSIVE` | on | No `writable_schema`, no shadow-table writes. |
| `trusted_schema` | off | Schema objects cannot call side-effecting functions. |
| DQS (double-quoted strings) | off | `"x"` is always an identifier. |

The webview's connection is additionally restricted to data access: no DDL, no `ATTACH`/`VACUUM [INTO]`, no pragma
writes, no extensions, one statement per call (`ARCHITECTURE.md` §5.4).

## 3. Conventions

- **Table names**: plural `snake_case`. **Columns**: `snake_case`.
- **`STRICT` tables** so column types are enforced — a text value can never land in a `_paise` column.
- **Primary keys**: `id TEXT PRIMARY KEY` holding a **ULID** for business entities. Small configuration tables may
  use natural keys (`app_settings.key`).
- **Timestamps**: `created_at`, `updated_at` as ISO-8601 UTC text (`strftime('%Y-%m-%dT%H:%M:%fZ','now')`).
  Business dates (document date, PO date) are `TEXT` `YYYY-MM-DD` — a date, not a timestamp.
- **Actors**: `created_by`, `updated_by` → `users.id` on business rows (from Phase 1).
- **Money**: `INTEGER` **paise** (`₹8,50,000.00` → `85000000`). Column suffix `_paise`.
- **Quantities**: `INTEGER` **milli-units** (`1 No` → `1000`). Suffix `_milli`.
- **Rates / percentages**: `INTEGER` **basis points** (`18%` → `1800`). Suffix `_bp`.
- **Booleans**: `INTEGER` `0/1` with `CHECK (x IN (0,1))`.
- **Enums**: `TEXT` with `CHECK (x IN (...))`; the TypeScript enum and the CHECK list are kept identical.
- **JSON**: only for genuinely unstructured payloads (settings values, extraction output) and immutable snapshots,
  validated by zod on read and write. Never for data we filter or join on.
- **Soft delete**: master data uses `is_active`; documents are never hard-deleted once numbered (`CANCELLED` status).
- **Indexes**: every foreign key and every column used for lookup/sort in lists.

JavaScript numbers are exact up to 2⁵³ ≈ 9×10¹⁵, i.e. ₹90 lakh crore in paise. The calculation engine uses `bigint`
for intermediate products and asserts results are safe integers before storing.

### Row mapping

Every query result is parsed by a zod **row schema** describing the selected columns in stored form
(`src/core/database/rows.ts`): `selectRows(db, schema, sql, params)` / `selectOptional(…)`. Use the `column.*`
helpers (`paise`, `milli`, `basisPoints`, `boolean`, `timestamp`, `date`, `json(schema)`) so storage conventions are
checked on every read. SELECT the columns you map (no `SELECT *`). A mismatch is `DB_ROW_INVALID`, logged with the
query. Type assertions on rows are not allowed; `select` has no type parameter.

## 4. Migration rules

1. Every schema change is a new file `src-tauri/migrations/NNNN_name.sql` (plain SQL), registered in
   `MIGRATIONS` in `src-tauri/src/database/migrations.rs`. A test fails if a file is not registered or the list is
   out of order.
2. Versions are contiguous integers starting at 1; `NNNN` and `name` must match the registration.
3. **Applied migrations are immutable.** The runner stores a checksum (64-bit FNV-1a of the SQL, normalized for line
   endings and trailing whitespace) and refuses to start if an applied migration was edited. Fix mistakes with a new
   migration. (`.gitattributes` keeps LF everywhere.)
4. Migrations run in Rust, in `setup`, **before the window is created**, on a maintenance connection.
5. **Before migrating an existing database** the runner runs `PRAGMA integrity_check`, then copies the database with
   SQLite's online backup API to `backups/pre-migration/teknic-v{from}-to-v{to}-{UTC}.db`, verifies the copy's
   integrity, and only then migrates. If the check or the backup fails, nothing is changed.
6. Each migration runs in its own `BEGIN IMMEDIATE` transaction together with its `schema_migrations` row. Foreign
   keys are switched off for the duration (SQLite's procedure for table rebuilds) and `PRAGMA foreign_key_check`
   must be clean before commit.
7. The runner refuses: a database from a newer build, gaps in applied versions, and a non-empty database without a
   migration history (not a TEKNIC OS database).
8. No manual schema edits on a production database. Ever.
9. Rust tests apply every migration to an empty database with the **bundled** SQLite; Vitest builds its test schema
   from the same files. Data-transforming migrations get a dedicated test.

## 5. Current schema

```sql
CREATE TABLE schema_migrations (          -- managed by the runner
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  checksum   TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE app_settings (               -- 0001
  key        TEXT PRIMARY KEY CHECK (length(key) > 0),
  value      TEXT NOT NULL CHECK (json_valid(value)),  -- JSON, validated by the settings registry (zod)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
```

## 6. Planned schema (design for Phases 1–9)

Columns listed are the important ones; every business table also has `created_at`, `updated_at`, and where relevant
`created_by`/`updated_by`. Each phase refines this and replaces it with the real SQL.

### 6.1 Company and audit — implemented (`0002_company_profile.sql`)

Typed tables, not key/value (decision 11). These rows are the profile **as it is today**. A finalized document
does not read them: it stores an `IssuerSnapshot` (schemaVersion 1, defined in the company module) — the names,
GSTIN, addresses, bank, terms, signatory and logo that were printed. The logo is `logo_media_type` + `logo_data`
(base64), not a file path, so a later file overwrite cannot change history.

| Table | Key columns | Notes |
|---|---|---|
| `companies` | `id`, `legal_name`, `trade_name`, `gstin`, `pan`, `udyam_number`, `state_code`, `tagline`, signatory, `logo_media_type`, `logo_data`, `is_current` | At most one `is_current = 1`. |
| `company_addresses` | `company_id`, `kind` (`REGISTERED`/`PLANT`), `line1..3`, `city`, `state`, `state_code`, `pincode` | One of each kind. |
| `company_contacts` | `company_id`, `kind` (`PHONE`/`EMAIL`), `value` | One of each kind for now. |
| `company_bank_accounts` | `bank_name`, `branch`, `account_name`, `account_number`, `ifsc`, `is_default` | At most one default per company. |
| `company_document_defaults` | `document_type` (`QUOTATION`/`PROFORMA_INVOICE`/`TAX_INVOICE`), `terms`, `declaration`, `notes`, `jurisdiction` | The setup screen writes the same text to all three. |
| `audit_logs` | `occurred_at`, `user_id`, `action`, `entity_type`, `entity_id`, `old_value`, `new_value`, `summary` | Same transaction as the change. Triggers reject `UPDATE`/`DELETE`. `user_id` has no foreign key until `users` exists. Logo bytes are not copied into the JSON. |

### 6.2 Users (still planned)

| Table | Key columns | Notes |
|---|---|---|
| `users` | `id`, `display_name`, `role` (`OWNER`/`STAFF`), `is_active` | Permissions are a map in code (decision 15), not tables. |

### 6.3 Customers — implemented (`0003_customers.sql`)

The live customer. A finalized document will store a `CustomerSnapshot` (schemaVersion 1, `toCustomerSnapshot`) and will not read these tables. Customers are deactivated, not deleted. Phone and email are not unique. An alias is unique per customer, not globally, so two customers are never merged because a short name matches. There is no district column. Country defaults to India. When shipping matches billing, only the billing row is stored (`shipping_same_as_billing = 1`).

| Table | Key columns | Notes |
|---|---|---|
| `customers` | `id`, `name`, `name_normalized`, `gstin`, `pan`, `udyam_number`, `state_code`, `notes`, `shipping_same_as_billing`, `is_active` | Partial unique indexes on `gstin` and `pan` where not null. |
| `customer_addresses` | `customer_id`, `kind` (`BILLING`/`SHIPPING`), `line1..3`, `city`, `state`, `state_code`, `pincode`, `country` | One of each kind. `line1`, `city` and `pincode` are optional (schema 22); `state` and `state_code` stay required for place of supply. |
| `customer_contacts` | `customer_id`, `contact_name`, `phone`, `email` | At most one row. Absent when all three are blank. |
| `customer_aliases` | `customer_id`, `alias`, `alias_normalized` | `UNIQUE (customer_id, alias_normalized)`. |

### 6.4 Products — implemented (`0004_products.sql`)

The live catalog. A finalized document will store a `ProductSnapshot` (schemaVersion 1, `toProductSnapshot`) and will not read these tables. That snapshot holds the name, HSN/SAC, unit, default GST rate and the approved price used for that document. Later changes to the live price do not change it. Products are deactivated, not deleted. An alias is unique per product, not globally. HSN/SAC is not unique. `current_price_paise` is the authoritative approved price. `product_prices` is append-only history written in the same transaction as a price change. There is no `approved_by` until users exist. GST rates are basis points: 0, 500, 1200, 1800, 2800.

| Table | Key columns | Notes |
|---|---|---|
| `products` | `id`, `canonical_name`, `name_normalized`, `description`, `technical_notes`, `hsn_sac`, `default_gst_rate_bp`, `unit`, `current_price_paise`, `is_active` | Unique `name_normalized`. Price and GST rate are optional. |
| `product_aliases` | `product_id`, `alias`, `alias_normalized` | `UNIQUE (product_id, alias_normalized)`. |
| `product_prices` | `product_id`, `price_paise`, `effective_at`, `reason` | History only. Not edited from the screen. |

### 6.5 Documents — implemented (`0005_documents.sql`)

One model for Quotation, Proforma Invoice and Tax Invoice (decision 8). No per-type tables. The type is a column;
another type later is a new value, not a new model. Lifecycle: `DRAFT` → `FINALIZED` → `CANCELLED`.

A draft is one working version edited in place (saved explicitly, not per keystroke). It has no number.
Finalizing, in one `BEGIN IMMEDIATE` transaction: validate, capture the issuer and customer snapshots again, run the
calculation engine, allocate the number, write the engine's line and document amounts, set `is_final`, audit.
A finalized version never reads `companies`, `customers` or `products`; `customer_id`/`product_id` stay only as
references. Product details and the price used are copied onto each line when it is added (the price is not
refreshed at finalization). A correction is a new document: finalized documents are not edited, and not deleted.
An unnumbered draft may be deleted (audited).

| Table | Key columns | Notes |
|---|---|---|
| `document_number_series` | `document_type`, `prefix`, `sequence_digits` | Typed format per type: `PREFIX/2026-27/001`. Seeded `QTN`, `PI`, `INV` (configuration, editable in Settings). |
| `document_sequences` | `document_type`, `fiscal_year`, `next_sequence` | Incremented only inside the finalize transaction. Can be set higher to continue a manual series (decision 10); a trigger forbids moving it below any real number a document of that type and fiscal year holds (§6.12c); documents in Trash hold none. |
| `documents` | `id`, `document_type`, `status`, `customer_id`, `fiscal_year`, `sequence_number`, `display_number`, `current_version_id`, `cancelled_at`, `cancellation_reason` | Number columns empty exactly while `DRAFT`. `UNIQUE(document_type, fiscal_year, sequence_number)` and `UNIQUE(document_type, display_number)` until schema 24, which makes them plain indexes (see §6.12e). |
| `document_versions` | dates (`document_date`, `valid_until`, `due_date`), `payment_terms`, `customer_reference` (+ date), `internal_reference`, `place_of_supply_state_code`, `company_state_code`, `tax_type`, `customer_name`/`customer_gstin` (search copies), `issuer_snapshot`, `customer_snapshot` (JSON), `terms`, `declaration`, `notes`, `jurisdiction`, totals `*_paise`, `rounding_adjustment_paise`, `is_final`, `finalized_at` | CHECKs keep the totals consistent (taxable = subtotal − discount, tax = CGST + SGST + IGST, grand = taxable + tax + round-off, balance = grand − advances). A final version must have its snapshots and totals. |
| `document_lines` | `line_no`, `product_id`, `source_line_id`, `product_name`, `description`, `hsn_sac`, `unit`, `gst_rate_bp`, `approved_price_paise`, `unit_price_paise`, `quantity_milli`, discount (`NONE`/`PERCENT` bp/`FIXED` paise), engine amounts | `unit_price_paise` may differ from `approved_price_paise` (document override, audited); the product master is not changed. |
| `document_advances` | `sort_order`, `received_on`, `amount_paise`, `reference` | Several per document. Commercial tracking only, not a ledger. The engine rejects advances above the grand total. |
| `document_relations` | `source_document_id`, `target_document_id`, `kind` (`CONVERTED_TO`) | Quotation → PI → Invoice. The types are read from `documents`. |

Conversion creates a new draft document of the next type and never changes the source. Each copied line keeps
`source_line_id`; finalized, non-cancelled documents may not take more than a source line's quantity in total
(checked when converting and again when finalizing). Cancelling a converted document releases its quantity.

Protection: triggers reject `UPDATE`/`DELETE` of a finalized version and any insert, update or delete of its lines
and advances; a finalized document can only become `CANCELLED`, and neither a finalized nor a cancelled document
can be deleted. These are in addition to the service checks.

Not built yet (not required by anything established in the repository): extra charges (packing, freight),
dispatch and e-way bill fields, reverse charge, e-invoicing/IRN, payments ledger.

### 6.6 Historical evidence (migration 6)

Imported historical documents are **evidence**, never rows in `documents` (decision 9). Confidence is basis points
(0–10000), the same scale as tax rates, so 9800 is 98%. There is no FTS table: Marathi search uses character
trigrams in an ordinary table (decision 13).

| Table | Key columns | Notes |
|---|---|---|
| `historical_import_jobs` / `historical_import_items` | job counts, per-file outcome (`IMPORTED`/`ALREADY_IMPORTED`/`CHANGED`/`FAILED`/`UNREADABLE`), error code | One file failure does not fail the job. Hashing and OCR happen outside the transaction. |
| `historical_documents` | `sha256` unique, original path, filename, size, modified time, classification, confidence, status (`IMPORTED`/`REVIEW_REQUIRED`/`VERIFIED`/`REJECTED`), `previous_document_id` | One evidence row per content. A changed file adds a row and keeps the old one. |
| `historical_path_heads` / `historical_sightings` | path → current document; every path a hash was seen at | Originals are not moved. |
| `historical_document_text` / `historical_document_bodies` | extractor (`text`/`pdf`/`ocr`), capped body | The body is for local search. Copilot tools do not select it. `ocr` means the text came from the local engine after native extraction found nothing useful. |
| `historical_document_fields` | field key, value, confidence, page, source span, status (`AUTO`/`NEEDS_REVIEW`/`CONFIRMED`/`CORRECTED`/`REJECTED`), `original_value` | One row per field. A conflicting second candidate stays in `source_span` and lowers confidence; it does not add a row. Missing fields are absent. Page numbers come from the extractor, including OCR pages. `original_value` is null until a person corrects the field; the first print is then kept and `value` becomes the correction. |
| `historical_document_links` | customer or product id | Written only when the user links. No automatic merge. |
| `historical_price_observations` | product label, optional product id, observed date, `price_paise`, confidence, evidence status | Never writes `products`. |
| `historical_extraction_runs` | extractor, OCR engine id, state (`OK`/`FAILED`), `error_code` | A failed OCR keeps the evidence row and records `ocr_failed` or `unreadable`. A later success adds an `OK` run on the same document. |
| `historical_search_grams` | gram, document id | Character trigrams over Unicode code points, including Devanagari. |

### 6.7 Historical field review (migration 7)

Migration 6's field-status check had no rejected state, and a correction replaced `value`, so the printed text was only in the audit log if it had been written there. SQLite cannot change a `CHECK`. Migration 7 rebuilds `historical_document_fields`, copies every existing row, and adds nullable `original_value`.

A document status of `VERIFIED` does not change field status. Accept sets that field to `CONFIRMED`. Correct sets `CORRECTED`, copies the previous `value` into `original_value` when that column is still null, and leaves `page` and `source_span` as they were. Reject sets `REJECTED` and leaves the printed value in place. The file, its SHA-256 and the stored body are not updated.

Audit rows for these actions store the field name and the old and new field value (or the old and new status). They do not store the document body. `user_id` and `actor_name` are the signed-in person when there is one. Rows from before sign-in keep both null. `historical_document_links` is still the only link table: unlink deletes that row and, for a machine, clears `historical_price_observations.product_id`. It does not change `price_paise` or `product_prices`.

The Copilot reads these same tables through the historical service. It does not select `historical_document_bodies.body`. It does not add a table. A read does not write `product_prices`, customers, or products.

Backup and restore do not add a table. They copy the existing database with SQLite's online backup API and copy `generated/`, `originals/` and `documents/`. The audit actions are `backup.created`, `backup.restore_started`, `backup.restore_completed` and `backup.restore_failed`. `new_value` holds a schema version, a file count and a byte count, or a short failure reason. It does not hold document text, the database, or a password. `entity_type` is `backup`. When an owner is signed in, `user_id` and `actor_name` name that owner. Older backup rows keep a null actor.

### 6.8 Users (migration 8)

Migration 8 adds `users` and `audit_logs.actor_name`. It does not change company, customer, product, document, or evidence tables. Existing audit rows stay, with a null actor.

| Column | Notes |
|---|---|
| `id` | 26 characters. No foreign key from `audit_logs.user_id`, so history survives a deactivated account. |
| `display_name`, `username` | Username is the sign-in id: lower-case letters, digits, `.`, `_`, `-`. Unique. |
| `role` | `OWNER` or `STAFF`. |
| `password_hash` | Argon2id PHC string. Never plaintext. Not selected by the page or written to the backup manifest. |
| `is_active` | `0` or `1`. An inactive account cannot sign in, and a session that becomes inactive is dropped. |
| `created_at`, `updated_at` | UTC text. |

`actor_name` is nullable display text copied onto the audit row at write time, so a later rename does not rewrite history. The session is not stored in SQLite. A restored database does not sign anyone in by itself.

### 6.9 Identity and presentation (migration 9)

Migration 9 is additive. Existing rows keep their values; new columns are nullable.

| Column | Notes |
|---|---|
| `users.recovery_hash` | Argon2id hash of the owner recovery key. Never plaintext; unreadable from the page. |
| `users.session_hash` | SHA-256 hex of the keep-signed-in token (the token is in the OS credential store). Cleared on sign-out, password change and deactivation. |
| `companies.default_address_kind` | `REGISTERED`, `PLANT` or null (null means registered, or the only address). |
| `companies.logo_mr_media_type`, `logo_mr_data` | Optional Marathi logo, same rules as the main logo. Both or neither. |
| `document_versions.issuer_address_kind` | The address chosen on a draft (null means the company default). The finalized snapshot records the resolved choice. |

Finalized versions are not touched. `ai.*` rows in `app_settings` can be written only by the owner.

### 6.10 Contacts and Trash (migration 10)

Migration 10 keeps every existing row.

| Change | Notes |
|---|---|
| `company_contacts` rebuilt | Same columns and rows. The unique key becomes `(company_id, kind, sort_order)`, so a company can hold two phones: Phone 1 at sort 0 and Phone 2 at sort 2 (the e-mail stays at sort 1). A single-phone company loads with Phone 2 empty. Issuer snapshots gain an optional `phone2`; older snapshots without it still parse. |
| `customer_trash (customer_id, trashed_at, user_id)` | A row hides the customer from lists, search and pickers. Documents and evidence are untouched. Deleting the customer removes the row (cascade). |
| `document_trash (document_id, trashed_at, user_id)` | A row hides an issued document from ordinary lists. The `documents` row is not updated, so the immutability triggers still hold. Trigger `document_trash_issued_only` accepts only FINALIZED or CANCELLED documents; drafts are deleted instead. |

Both trash tables are owner-only on the database connection (`auth/policy.rs`), like the service permissions.
A customer can be deleted for good only while no document refers to it (the `documents.customer_id` foreign key
also refuses) and no evidence link names it. Its addresses, contact and aliases cascade; audit rows stay. Issued
documents are never deleted. A number changes only when its document is moved to Trash (the number is released) and when it is restored (the owner assigns one), both audited (§6.12c).

Removing a trashed record's PDFs from the PC needs no migration (schema stays 12). The host checks the
`document_trash` / `customer_trash` row before it removes anything, and the outcome is an audit row:
`document.files_removed`, `document.files_remove_failed`, `customer.files_removed` and
`customer.files_remove_failed`. `new_value` holds the document number and the relative file names, or the
failure reason. The record, its versions and earlier audit rows are unchanged.

### 6.11 Document identity (migration 11)

Migration 11 adds two columns to `companies`; nothing else changes.

| Column | Notes |
|---|---|
| `show_legal_name` | `INTEGER NOT NULL DEFAULT 1`, 0 or 1. Whether documents print the legal name as a smaller line under a different display name. Existing companies get 1: tax invoices keep the legal name they printed before, and quotations and proforma invoices now show it too. |
| `signature_name` | Name printed after "For" above the signature. NULL means the legal name when it is shown, otherwise the display name (the earlier behaviour). |

`signatory_name` (migration 2) remains the person printed under the signature, set separately.

Per-type terms need no migration: `company_document_defaults` already has one row per document type. The
company screen now edits each type's `terms` separately; declaration, notes and jurisdiction are still shared and
written to all three rows. Installations upgraded from schema 10 start with the same terms on every type, as before.

Issuer snapshots gain optional `showLegalName` and `signatureName`. Snapshots without them render as they were
issued (legal-name line on tax invoices only; "For" from the legal or display name).

### 6.12 Document appearance (migration 12)

Migration 12 adds four columns to `companies` and one to `document_versions`. Existing rows get defaults that
print exactly as before.

| Column | Notes |
|---|---|
| `companies.logo_display` | `'AUTO'` (default: the Marathi logo on Marathi documents when there is one, else the main logo — the earlier behaviour), `'EN'`, `'MR'` or `'BOTH'` (side by side, English first). A chosen logo that was never uploaded is left out. |
| `companies.logo_height_mm` | Printed logo height, 10–30 mm, default 18 (the earlier height). The stored image is never changed; a wide logo is narrowed to fit the 70 mm logo area and keeps its aspect ratio. |
| `companies.font_scale_percent` | Scale for all document text, 85–125 %, default 100. Headings keep their relative sizes; the watermark does not scale. Amounts are unaffected. |
| `companies.show_bank_details` | Company default for printing bank details, 0 or 1, default 1. |
| `document_versions.show_bank_details` | Per-draft choice: NULL follows the company default, 0 hides, 1 shows. A conversion starts at NULL. Finalized versions keep the value they had; the finalize trigger is unchanged. |

Each value is checked by a `CHECK` constraint as well as in code. At finalization the issuer snapshot captures
optional `logoDisplay`, `logoHeightMm`, `fontScalePercent` and `showBankDetails` (the draft's choice, else the company
default), so later settings changes never alter an issued document. Snapshots without these fields render with the
defaults above; bank details then print when an account was captured, as before. Bank details never print without
an account.

Customer folders (`ARCHITECTURE.md` §9.7) need no table: the folder name is derived from the customer ID, and the
database remains the record of every document.

### 6.12a Terms as a QR code (migration 13)

| Column | Notes |
|---|---|
| `companies.terms_presentation` | `'PAGE'` (default: terms on their own page, as before) or `'QR'`. |
| `document_versions.terms_presentation` | Per-draft choice: NULL follows the company default. A conversion starts at NULL. |
| `document_versions.terms_qr` | The captured terms link the QR encodes (migration 14 onwards; the first release stored a `TEKNIC OS T&C v1` text, now printed as the full page; `ARCHITECTURE.md` §9.7). Written by the finalize `UPDATE` itself; NULL in page mode, without terms, and on every older version. A `CHECK` allows it only when `is_final = 1` and at most 1,272 bytes; the finalized-version trigger refuses any later change. |

| `company_document_defaults.terms_url` | Migration 14. https link to the type's terms page, 9–60 characters (`CHECK`); NULL = no link, so QR mode prints the full page. |

The issuer snapshot gains optional `termsPresentation` (resolved; *Full page* when QR mode has no link), `termsUrl`
and `termsSha256` (SHA-256 of the version's exact terms). Snapshots without them print the terms page. No existing row changes; backups and restores carry the columns like any other.

### 6.12b Renumber on restore (migration 15, superseded by §6.12c)

Migration 15 changes no row and no table. It replaces the trigger `documents_issued_no_update` (§ 6.5) with one that keeps
every earlier rule and adds a single exception.

| Rule | Notes |
|---|---|
| Unchanged | An issued document may only go FINALIZED → CANCELLED. Versions, lines and advances of a finalized version cannot change. An issued document cannot be deleted. `document_sequences_no_decrease` still stops the counter from moving backwards. `UNIQUE(document_type, fiscal_year, sequence_number)` and `UNIQUE(document_type, display_number)` still apply. |
| The exception | `sequence_number` and `display_number` of a FINALIZED or CANCELLED `documents` row may change, and nothing else on the row, when (1) the document has a `document_trash` row and (2) `audit_logs` already holds a `document.renumbered` row for that document whose `old_value.displayNumber` is the current number, and whose `new_value.displayNumber` and `new_value.sequence` are the new ones. |

The number lives only on the `documents` row. The immutable version, its lines and its issuer and customer snapshots
contain no document number, so a renumber changes none of them. Relations (`document_relations`) point to documents by id,
so conversions need no change. The service writes the audit row first, then updates the number, then raises
`document_sequences.next_sequence` to one past the new number when the new number is at or above it, then removes the
`document_trash` row, all in one transaction. The webview connection may change these two columns only as owner
(`auth/policy.rs`, `DOCUMENT_OWNER_COLUMNS`). Audit: `document.renumbered` (`old_value` = old number and sequence;
`new_value` = new number, sequence, fiscal year, type and the counter value it was raised to; `user_id` and `actor_name`
= the owner; `occurred_at` = the time) followed by `document.restored`.

### 6.12c Trash releases the number (migration 16)

Migration 16 replaces two triggers and converts existing Trash rows; no table is rebuilt and no column changes.
A document in Trash holds a placeholder: `display_number = 'XXX~' || id` and `sequence_number = 900000000 + k` (k unique
per type and fiscal year). Real numbers are below 900 000 000 and cannot contain "~", so a placeholder never collides
with a real number and the unique indexes still bind every live document.

| Trigger | Rule |
|---|---|
| `documents_issued_no_update` | Keeps FINALIZED → CANCELLED only, and every earlier lock. Two exceptions, each only for a document with a `document_trash` row and its audit row already written: **release** (real number → placeholder; needs `audit_logs` action `document.number_released` whose `old_value` has the current displayNumber and sequence) and **assign** (placeholder → real number below 900 000 000; needs `document.number_assigned` whose `new_value` has the new displayNumber and sequence). |
| `document_sequences_no_decrease` | `next_sequence` may go down only when no document of that type and fiscal year has a real number (`sequence_number < 900000000`) at or above the new value. Placeholders are ignored, so documents in Trash do not block. A trashed document that still holds its number (file removal pending) does. |

Existing data: every document already in Trash that holds a number gets one `document.number_released` audit row
(`old_value` = number and sequence, `user_id` empty, summary "Released the number of a document already in Trash
(migration 16)") and then the placeholder. The original number is only in that audit row. Audit actions added:
`document.number_released`, `document.number_assigned` (replaces `document.renumbered`, which stays in old logs).
`document.trashed` now records the number in `old_value`. Backups carry placeholders, counters and triggers like any other data.

Trash clean-up (no migration; `ARCHITECTURE.md` §9.4a) adds the audit actions `trash.customer_purged`,
`trash.files_purged` and `trash.files_purge_failed`.

### 6.12d Revisions in place (migration 23)

User-approved, deliberate change to one trigger. A finalized document can be **revised**: it keeps its row, its number and its fiscal year, and no number is consumed. "Revise" adds a new unsealed `document_versions` row (`version_no` + 1, dated today) that is edited like a draft (Staff may edit it; only the Owner finalizes). Finalizing seals that version, writes a `document.revised` audit row (`old_value.versionId`, `new_value.versionId`) and then moves `documents.current_version_id` to it. The PDF is regenerated and replaces the old file at the same path in `generated/` and in the customer folder (no second copy). Earlier versions are never updated or deleted (the schema 5 triggers are unchanged); they are kept only for integrity and the audit log and are not shown anywhere. A pending revision can be discarded (only the unsealed version is deleted).

- `documents_issued_no_update` is recreated from schema 16 word for word plus exactly one branch: FINALIZED → FINALIZED, not in Trash, every other column unchanged, the new `current_version_id` is a final version of the same document with a higher `version_no`, and the matching `document.revised` audit row exists. Every other protection is identical.
- `document_versions_no_revision_when_closed`: no new version for a cancelled document or a filed tax invoice.
- `document_gst_filings (document_id, filed_at, user_id)`: append-only, finalized tax invoices only, Owner-only. "Mark as filed in GSTR-1" ends in-place revision; after that a tax invoice is corrected by cancel and reissue. Linking a reissue as "superseded by" is not built.
- A revision must stay in the document's fiscal year. Since schema 25 it may change the customer (§6.12e). Revising a document that has converted documents shows a warning; the converted documents are not changed.

### 6.12e Manual document numbers and revision customer (migrations 24 and 25)

User-approved, deliberate changes. The number format is unchanged (`PREFIX/FY/NNN`); only its last part can be chosen.

- **Manual number (schema 24).** A draft may carry `requested_number`: 1–8 characters, upper-case letters or digits (a CHECK; the trigger `documents_requested_number_draft_only` lets it change only while `DRAFT`). Digits only are padded to the series width (`12` → `012`); a part with letters is kept as typed (`012A`). `012A` is a new, independent document, not a version of `012`. Its `sequence_number` is its leading digits (at least 1).
- **Blank number.** Finalize takes the next free number: the highest digits-only number of that type and fiscal year + 1. Gaps are not filled and Trash placeholders are ignored, so the number of a document moved to Trash is used again. The Settings "next number" control is removed; `document_sequences` is only raised, never lowered.
- **Repeated numbers are allowed.** `UNIQUE(document_type, fiscal_year, sequence_number)` and `UNIQUE(document_type, display_number)` become plain indexes. The editor and the Trash restore field warn live (case-insensitive, all types, including Trash, Spiral and Slicer) and name each other document with its type, number, customer, date, status, folder and an Open link. A tax invoice shows a stronger GST warning. Every lookup that assumed one document per number now goes by document id.
- **Files are never overwritten.** A document whose number another document of the same type also uses gets `_<last 6 characters of its id>` on its PDF file names (`document_file_base` in Rust, `fileSuffix` in TypeScript). Known limitation: when a repeat appears later, the earlier document's existing file without the suffix stays where it is (it is never deleted by mistake); new files use the suffix.
- **Revision may change the customer (schema 25).** `document_versions.revision_customer_id` holds the customer chosen for a pending revision. `documents_issued_no_update` is recreated from schema 23 word for word except the revision branch: `customer_id` may change to an existing customer, and the `document.revised` audit row must name it (`new_value.customerId`). On finalize the new customer snapshot is taken, the PDF is regenerated, and the copy in the old customer's folder (or the old standard/Spiral/Slicer folder, from `old_value.customerId` / `old_value.layout`, or `old_value.spiral` in rows written before Slicer) is removed before the new one is written (`remove_moved_copies`). Only TEKNIC OS PDFs of that number with that document's file names are removed. The converted-documents and tax-invoice warnings stay.

### 6.12f Slicer layout (no migration)

A Slicer version stores the Spiral JSON in `document_versions.spiral` with `"machine":"SLICER"`. An absent `machine` means Spiral, so existing rows are unchanged. The layout is read as `CASE WHEN v.spiral IS NULL THEN 'STANDARD' WHEN json_extract(v.spiral, '$.machine') = 'SLICER' THEN 'SLICER' ELSE 'SPIRAL' END`, both in TypeScript and in Rust (`LAYOUT_SQL`). Slicer PDFs go to `Slicer Machinery/` in the customer folder. Designs are shared with the `SPIRAL` layout (see docs/document-designer.md).

### 6.13 Settings

`app_settings` (per installation: UI language, backup retention) vs typed company tables (per company). Both
validated in code.
