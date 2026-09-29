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
| `0005_…` onward | users, documents … (design below) | 1+ |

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
| `customer_addresses` | `customer_id`, `kind` (`BILLING`/`SHIPPING`), `line1..3`, `city`, `state`, `state_code`, `pincode`, `country` | One of each kind. |
| `customer_contacts` | `customer_id`, `contact_name`, `phone`, `email` | At most one row. Absent when all three are blank. |
| `customer_aliases` | `customer_id`, `alias`, `alias_normalized` | `UNIQUE (customer_id, alias_normalized)`. |

### 6.4 Products — implemented (`0004_products.sql`)

The live catalog. A finalized document will store a `ProductSnapshot` (schemaVersion 1, `toProductSnapshot`) and will not read these tables. That snapshot holds the name, HSN/SAC, unit, default GST rate and the approved price used for that document. Later changes to the live price do not change it. Products are deactivated, not deleted. An alias is unique per product, not globally. HSN/SAC is not unique. `current_price_paise` is the authoritative approved price. `product_prices` is append-only history written in the same transaction as a price change. There is no `approved_by` until users exist. GST rates are basis points: 0, 500, 1200, 1800, 2800.

| Table | Key columns | Notes |
|---|---|---|
| `products` | `id`, `canonical_name`, `name_normalized`, `description`, `technical_notes`, `hsn_sac`, `default_gst_rate_bp`, `unit`, `current_price_paise`, `is_active` | Unique `name_normalized`. Price and GST rate are optional. |
| `product_aliases` | `product_id`, `alias`, `alias_normalized` | `UNIQUE (product_id, alias_normalized)`. |
| `product_prices` | `product_id`, `price_paise`, `effective_at`, `reason` | History only. Not edited from the screen. |

### 6.5 Documents (Phases 4–7)

One model for every document type (decision 8). No per-type item tables.

| Table | Key columns | Notes |
|---|---|---|
| `document_types` | `code` (`QUOTATION`/`PROFORMA_INVOICE`/`TAX_INVOICE`), `label_key`, `workflow`, `template_id`, flags (e.g. `allows_advances`) | Configuration as data. |
| `number_series` | `document_type`, `fiscal_year`, `prefix`, `format`, `next_sequence` | One row per type per fiscal year. `next_sequence` can start at any value to continue existing manual numbering (decision 10). |
| `documents` | `id`, `document_type`, `status`, `fiscal_year`, `sequence_number`, `display_number` (all nullable until allocated), `document_date`, `customer_id`, `company_id`, `current_version_id`, `language` | `UNIQUE(document_type, fiscal_year, sequence_number)`, `UNIQUE(document_type, display_number)`. |
| `document_versions` | `id`, `document_id`, `version_no`, header fields (PO no/date, dispatch, e-way bill, place of supply, payment terms, validity), totals (`*_paise`), `issuer_snapshot` (JSON of the company details printed), `buyer_snapshot`, `created_by`, `reason` | Immutable once finalized: what was printed. |
| `document_version_lines` | `version_id`, `line_no`, `product_id` (nullable), `description`, `technical_description`, `hsn_sac`, `quantity_milli`, `unit`, `rate_paise`, `discount_bp`/`discount_paise`, `gst_rate_bp`, `taxable_paise`, `tax_paise` | Descriptions are **copied** from the master. |
| `document_version_charges` | `version_id`, `kind` (`PACKING_FORWARDING`, `INSTALLATION`, `FREIGHT`, …), `amount_paise` (nullable), `text` ("In your scope"), `taxable` | |
| `document_relationships` | `from_document_id`, `to_document_id`, `kind` (`CONVERTED_TO`, `REFERENCES`) | Quotation → PI → Invoice. Conversion creates a new document + version. |
| `payments` / `payment_allocations` | amounts in paise, `received_on`, `mode`, `reference`; allocation to documents | Advances on a PI carry over to the invoice. |

Finalized-version protection: triggers raise on `UPDATE`/`DELETE` of lines/charges/versions of a finalized version,
in addition to service-layer checks.

### 6.6 Vault, evidence, search (Phases 8–9)

Imported historical documents are **evidence**, never rows in `documents` (decision 9).

| Table | Key columns | Notes |
|---|---|---|
| `vault_files` | `id`, `sha256` (unique), `size_bytes`, `mime`, `stored_path`, `origin` (`GENERATED`/`IMPORTED`) | One row per unique file content. |
| `vault_file_sources` | `vault_file_id`, `source_path`, `discovered_at` | Every place the same file was seen. Originals untouched. |
| `import_jobs` / `import_items` | per-file stage (`DISCOVERED`→`HASHED`→`EXTRACTED`→`CLASSIFIED`→`IN_REVIEW`→`APPROVED`/`REJECTED`), error | Resumable, incremental, outside transactions except for state updates. |
| `evidence_documents` | `id`, `vault_file_id`, `detected_type`, `detected_number`, `detected_date`, `review_status` (`UNVERIFIED`/`APPROVED`/`REJECTED`), `approved_by`, `approved_at` | Unverified until explicitly approved. |
| `evidence_fields` | `evidence_document_id`, `field`, `value`, `confidence` (0–1000), `status` (`AUTO`/`NEEDS_REVIEW`/`CONFIRMED`/`CORRECTED`) | |
| `evidence_prices` | `evidence_document_id`, `product_id`, `customer_id`, `price_paise`, `observed_on`, `confidence` | Price history shown as context; never an approved price. |
| `search_index` | FTS5 virtual table (tokenizer to be chosen: trigram prototype, decision 13) | Marathi search tests decide the tokenizer. |

### 6.7 Settings

`app_settings` (per installation: UI language, backup retention) vs typed company tables (per company). Both
validated in code.
