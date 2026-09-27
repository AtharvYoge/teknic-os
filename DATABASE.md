# TEKNIC OS — Database

SQLite, one file: `<data root>/data/teknic.db`. Accessed only through `SqlDatabase` (see `ARCHITECTURE.md` §5).

## 1. Status

| Migration | Contents | Phase |
|---|---|---|
| `0001_app_settings` | `app_settings` | 0 ✅ |
| `0002_…` onward | company, users/roles, audit, masters, documents … (design below) | 1+ |

`schema_migrations` is created by the migration runner itself.

## 2. Connection settings (set by the Rust host and the test driver)

| Pragma | Value | Why |
|---|---|---|
| `journal_mode` | `WAL` | Readers don't block the writer; crash-safe. |
| `synchronous` | `FULL` | Durable commits for financial data (cost is negligible on a desktop). |
| `foreign_keys` | `ON` | Referential integrity is enforced, not hoped for. |
| `busy_timeout` | `5000` | Tolerates brief locks (e.g. backup running). |

## 3. Conventions

- **Table names**: plural `snake_case`. **Columns**: `snake_case`.
- **`STRICT` tables** (SQLite ≥ 3.37) so column types are enforced — a text value can never land in a `_paise` column.
- **Primary keys**: `id TEXT PRIMARY KEY` holding a **ULID** for business entities (sortable, globally unique, safe
  for future multi-PC merge). Small configuration tables may use natural keys (`app_settings.key`).
- **Timestamps**: `created_at`, `updated_at` as ISO-8601 UTC text (`strftime('%Y-%m-%dT%H:%M:%fZ','now')`).
  Business dates (document date, PO date) are `TEXT` `YYYY-MM-DD` — a date, not a timestamp.
- **Actors**: `created_by`, `updated_by` → `users.id` on business rows (from Phase 1).
- **Money**: `INTEGER` **paise** (`₹8,50,000.00` → `85000000`). Column suffix `_paise`.
- **Quantities**: `INTEGER` **milli-units** (`1 No` → `1000`). Suffix `_milli`.
- **Rates / percentages**: `INTEGER` **basis points** (`18%` → `1800`). Suffix `_bp`.
- **Booleans**: `INTEGER` `0/1` with `CHECK (x IN (0,1))`.
- **Enums**: `TEXT` with `CHECK (x IN (...))`; the TypeScript enum and the CHECK list are kept identical.
- **JSON**: allowed only for genuinely unstructured payloads (settings values, extraction output), validated by zod
  on read and write. Never for data we filter or join on.
- **Soft delete**: master data uses `is_active`; documents are never hard-deleted once numbered (`CANCELLED` status).
- **Indexes**: every foreign key and every column used for lookup/sort in lists.

JavaScript numbers are exact up to 2⁵³ ≈ 9×10¹⁵, i.e. ₹90 lakh crore in paise — far above any Teknic amount.
The calculation engine still uses `bigint` for intermediate products (rate × quantity × tax) and asserts results are
safe integers before storing.

## 4. Migration rules

1. Every schema change is a new file `src/core/database/migrations/NNNN_description.ts`, registered in `index.ts`.
2. Versions are contiguous integers starting at 1. The runner rejects gaps and duplicates.
3. **Applied migrations are immutable.** The runner stores a checksum (64-bit FNV-1a of the SQL, normalized for
   line endings and trailing whitespace) of each migration and refuses to start if an applied migration was edited.
   Fix mistakes with a new migration. The checksum guards against accidents, not attackers.
4. Each migration runs in its own `BEGIN IMMEDIATE` transaction together with its `schema_migrations` row — it either
   fully applies or not at all.
5. If the database contains a version this build doesn't know (older app opened a newer DB), the app refuses to
   start instead of corrupting data.
6. A pre-migration backup is taken before applying pending migrations to an existing database (Phase 1).
7. No manual schema edits on a production database. Ever.
8. Every migration is covered by the "migrate from empty" test; data-transforming migrations get a dedicated test.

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
`created_by`/`updated_by`. This design will be refined in each phase and this section updated with the real SQL.

### 6.1 Company, users, audit (Phase 1)

| Table | Key columns | Notes |
|---|---|---|
| `companies` | `id`, `legal_name`, `display_name`, `gstin`, `udyam_number`, `state_code`, `pan` | One row today; the table allows more. |
| `company_addresses` | `company_id`, `kind` (`REGISTERED`/`PLANT`/…), lines, `city`, `state`, `state_code`, `pincode` | Reference PI has registered office + plant. |
| `company_settings` | `company_id`, `key`, `value` (JSON) | Phones, emails, bank details, default terms, declaration, notes, jurisdiction, logo path. |
| `users` | `id`, `display_name`, `role_id`, `is_active` | V1: one local user. |
| `roles` / `role_permissions` | `role_id`, `permission` | e.g. `document.finalize`, `product.price.approve`. |
| `audit_logs` | `id`, `occurred_at`, `user_id`, `action`, `entity_type`, `entity_id`, `old_value` (JSON), `new_value` (JSON), `summary` | Append-only: triggers reject `UPDATE`/`DELETE`. Indexed on `(entity_type, entity_id)`, `occurred_at`. |

### 6.2 Customers (Phase 2)

| Table | Key columns | Notes |
|---|---|---|
| `customers` | `id`, `name`, `gstin`, `state_code`, `phone`, `email`, `notes`, `is_active` | `gstin` unique when present (partial unique index). |
| `customer_addresses` | `customer_id`, `kind` (`BILLING`/`SHIPPING`), `line1..3`, `city`, `state`, `state_code`, `pincode`, `is_default` | |
| `customer_contacts` | `customer_id`, `name`, `phone`, `email`, `designation` | |
| `customer_aliases` | `customer_id`, `alias`, `alias_normalized` | Unique on `alias_normalized`; source for resolution ("Sample" → "Sample Customer"). |

### 6.3 Products (Phase 2)

| Table | Key columns | Notes |
|---|---|---|
| `products` | `id`, `canonical_name`, `description`, `technical_description`, `hsn_sac`, `default_gst_rate_bp`, `unit`, `is_active` | |
| `product_aliases` | `product_id`, `alias`, `alias_normalized` | User-managed, not hard-coded. |
| `product_prices` | `product_id`, `price_paise`, `effective_from`, `effective_to`, `status` (`APPROVED`/`SUPERSEDED`), `approved_by`, `approved_at`, `label` | **Authoritative.** At most one open `APPROVED` price per product+label (partial unique index). Multiple labels (e.g. variants) ⇒ Copilot asks. |
| `historical_prices` | `product_id`, `customer_id`, `price_paise`, `observed_on`, `source_document_id`, `source_kind` (`GENERATED`/`IMPORTED`), `confidence` | **Evidence only.** Never read as an approved price. |

### 6.4 Documents (Phases 4–7)

One shared core; the three document types differ by configuration, not by duplicated logic. Type-specific tables
exist only because the spec names them and because they give each type clean constraints; they share one schema shape.

| Table | Key columns | Notes |
|---|---|---|
| `number_series` | `document_type`, `prefix`, `padding`, `next_value`, `reset_rule` (`NEVER`/`FINANCIAL_YEAR`), `current_period` | Allocated via single `UPDATE … RETURNING` in the finalize transaction. |
| `documents` | `id`, `document_type`, `status`, `number` (nullable until allocated), `document_date`, `customer_id`, `company_id`, `current_version_id`, `language` | `UNIQUE(document_type, number)`. Common index for vault, history, search. |
| `document_versions` | `id`, `document_id`, `version_no`, `snapshot` (JSON of the full rendered view-model), `totals` columns, `created_by`, `reason` | Immutable once written; a finalized document's version is what was printed. |
| `document_relationships` | `from_document_id`, `to_document_id`, `kind` (`CONVERTED_TO`, `REVISION_OF`, `PAYMENT_FOR`, `REFERENCES`) | Quotation → PI → Invoice → Payment chain. |
| `quotations` / `proforma_invoices` / `invoices` | `document_id` (PK/FK), type-specific header fields (validity, dispatch, e-way bill, PO no/date, place of supply, payment terms) | 1:1 extension of `documents`. |
| `quotation_items` / `proforma_invoice_items` / `invoice_items` | `document_id`, `line_no`, `product_id` (nullable), `description`, `technical_description`, `hsn_sac`, `quantity_milli`, `unit`, `rate_paise`, `discount_bp`/`discount_paise`, `gst_rate_bp`, computed `taxable_paise`, `tax_paise` | Descriptions are **copied** into the line so a document stays correct if the master changes. Same columns in all three. |
| `document_charges` | `document_id`, `kind` (`PACKING_FORWARDING`, `INSTALLATION`, `FREIGHT`, …), `amount_paise` (nullable), `text` ("In your scope"), `taxable` | |
| `payments` | `id`, `customer_id`, `amount_paise`, `received_on`, `mode`, `reference`, `kind` (`ADVANCE`/`PAYMENT`) | |
| `payment_allocations` | `payment_id`, `document_id`, `amount_paise` | Lets advances on a PI carry over to the invoice. |

Finalized-document protection: triggers raise on `UPDATE`/`DELETE` of items/charges/versions whose document
status is `FINALIZED`, in addition to service-layer checks.

### 6.5 Vault, import, search (Phases 8–9)

| Table | Key columns | Notes |
|---|---|---|
| `vault_files` | `id`, `sha256` (unique), `size_bytes`, `mime`, `stored_path` (nullable), `origin` (`GENERATED`/`IMPORTED`) | One row per unique file content. |
| `vault_file_sources` | `vault_file_id`, `source_path`, `discovered_at` | Every place the same file was seen. Originals untouched. |
| `import_jobs` / `import_items` | job status, per-file stage (`DISCOVERED`→`HASHED`→`EXTRACTED`→`CLASSIFIED`→`IN_REVIEW`→`APPROVED`/`REJECTED`), error | Resumable, incremental. |
| `extracted_fields` | `import_item_id`, `field`, `value`, `confidence` (0–1000), `status` (`AUTO`/`NEEDS_REVIEW`/`CONFIRMED`/`CORRECTED`) | Low confidence ⇒ `NEEDS_REVIEW`. |
| `search_index` | FTS5 virtual table over document text + metadata | Rebuilt incrementally by background indexer. |

### 6.6 Settings

`app_settings` (per installation: UI language, paths, backup retention) vs `company_settings`
(per company: letterhead data, terms). Both validated by zod registries in code.
