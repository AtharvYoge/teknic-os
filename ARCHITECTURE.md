# TEKNIC OS — Architecture

Status: **Phase 0 (foundation) + foundation corrections B1–B10**. This document describes the target architecture
and marks what exists today. Keep it synchronized with the code; if they disagree, the code is wrong or this
document is stale — fix one.

---

## 1. Guiding principles

1. **The AI is never the source of truth.** It converts language into a *structured command*. Validated
   commands are executed by business services against authoritative data. Money is computed only by the
   calculation engine.
2. **Local-first.** Everything except the AI provider works offline on one Windows PC. SQLite is the system of record.
3. **Modular monolith.** One process, one database, clear module boundaries. No microservices, no Docker, no servers.
4. **Master data ≠ historical evidence.** Approved current values (prices, tax rates, customer details) live in master
   tables. Values found in imported past documents are *evidence*, stored in a separate model, never promoted
   automatically.
5. **Finalized financial documents are immutable.** Changes require a revision or an explicit correction workflow.
6. **Every change is explainable.** Migrations for schema, an audit log written in the same transaction as the
   business change, logs for technical detail.
7. **Simple UX over visible complexity.** Enterprise quality comes from integrity, validation and tests — not from
   infrastructure.

---

## 2. Runtime topology

```
┌──────────────────────────── Windows PC ─────────────────────────────┐
│  TEKNIC OS.exe (Tauri 2)                                             │
│                                                                     │
│  ┌──────────── WebView2 (React + TypeScript) ──────────────┐        │
│  │  UI (app/, components/, modules/*/ui)                   │        │
│  │     │ uses                                               │        │
│  │  Application services (modules/*/application)           │        │
│  │     │ owns transactions, passes tx down                  │        │
│  │  Domain (modules/*/domain) · Repositories (modules/*/data)│       │
│  └──────────────────────────────┬───────────────────────────┘        │
│                                 │ Tauri IPC (invoke)                 │
│  ┌──────────────── Rust host (src-tauri) ──────────────────┐        │
│  │  startup.rs  storage → integrity check + backup →        │        │
│  │              migrations → then the window is created     │        │
│  │  commands/   startup_status · db_select · db_execute ·   │        │
│  │              db_reset_session · (later) pdf, backup, ai  │        │
│  │  database/   restricted webview connection (authorizer)  │        │
│  │              + maintenance connection (Rust only)        │        │
│  │  filesystem/ shared data root resolution & layout        │        │
│  └──────────────────────────────┬───────────────────────────┘        │
│                                 │                                    │
│   %ProgramData%\TEKNIC OS\  data\teknic.db  documents\ … backups\    │
│   (shared by every Windows user of the PC)                           │
└─────────────────────────────────────────────────────────────────────┘
                (later) Rust host ──► AI provider over HTTPS (API key never in the webview)
```

### Why business logic lives in TypeScript (not Rust)

- One language for domain, services, UI and tests keeps the project maintainable by a small team for years.
- Domain code is pure TypeScript with no React/Tauri imports, so it runs unchanged in Vitest (Node) and in the app.
- Rust is kept as a **thin, stable platform layer**: SQLite connection, schema migrations, filesystem, PDF rendering,
  backups, AI provider calls, and anything that needs OS access or secrets. It contains no business rules.

### Why our own SQLite commands instead of `tauri-plugin-sql`

`tauri-plugin-sql` uses a connection pool, so `BEGIN … COMMIT` issued over IPC can land on different connections —
unsafe for financial writes. We expose a small set of Rust commands backed by **one** `rusqlite` connection, and
serialize all access on the TypeScript side (§5). That connection is **restricted to data access** (§5.4): the
webview can read and write rows and control transactions, and nothing else.

---

## 3. Layers and dependency rules

```
ui  ──►  application  ──►  domain
              │
              └──►  data (repositories)  ──►  core/database (SqlExecutor)
```

| Layer | Location | May import | Must not import |
|---|---|---|---|
| Domain | `modules/*/domain`, `core/money`, `core/tax` | `zod`, other domain code | React, Tauri, platform, repositories |
| Data | `modules/*/data` | domain, `core/database`, `core/errors` | React, `core/platform`, `app/` |
| Application | `modules/*/application` | domain, data, `core/*` | React components |
| UI | `app/`, `components/`, `modules/*/ui` | application services (via `useServices()`), i18n, `useFormat()` | SQL, `invoke()`, `Intl` |
| Platform | `core/platform` | `@tauri-apps/api` | — (only place that calls `invoke`) |

ESLint (type-aware, `strictTypeChecked`) enforces:

- `@tauri-apps/*` imports only in `core/platform`, `core/database/tauri-driver.ts` and `core/logging`;
  `node:*` only in tests and the test driver.
- `modules/*/data` and `modules/*/domain` cannot import `core/platform`, `app/` or React (they run inside
  transactions; see §5.2).
- `new Intl.NumberFormat/DateTimeFormat` and `toLocale*String()` only inside `core/format` (§8).
- `no-floating-promises`, `no-misused-promises`, `switch-exhaustiveness-check`.

Rules:

- **No business logic in React components.** Components call services and render results.
- **No `invoke()` outside `core/platform` and `core/database/tauri-driver.ts`.**
- **No SQL outside `modules/*/data` and `src-tauri/migrations`.**
- **No user-facing string literals in components** — use translation keys (§8).
- Services receive dependencies through factory arguments (`createServices()` in `app/services.ts` is the
  composition root).

---

## 4. Directory structure

Directories are created when they receive real code — empty placeholder folders are not committed.
Items marked *(planned)* are the intended homes for later phases.

```
src/
  app/                    Bootstrap, composition root (services.ts), router, context, navigation,
                          ErrorBoundary, useFormat/useLanguage hooks
    layout/               Shell: sidebar, top bar, status bar, language switch
    pages/                App-level pages (placeholder for modules not yet delivered)
  components/ui/          Generic presentational primitives (Button, Panel, PageHeader, EmptyState)
  core/
    database/             SqlDatabase (unit of work, lock + watchdogs), row mapping, drivers, SQLite error mapping
    errors/               AppError + mapping of low-level failures to human-readable, localizable errors
    format/               The only number/money/date formatting (Western digits, Indian grouping, IST)
    platform/             Tauri bridge (isTauri, startup status, host error schema). The only module that knows IPC.
    logging/              Logger facade, file sink, global error/rejection handlers
    money/                Financial calculation engine (paise, milli-units, GST, advances). Pure; no I/O
    tax/       (planned)  Place-of-supply rules beyond the intra/inter split already in money/
    permissions/(planned) Owner/Staff permission map (code, not tables)
  modules/
    settings/             app_settings: typed, validated settings (language today)
    dashboard/            Dashboard UI
    company/              Current company profile + issuer snapshot (the copy a finalized document stores)
    audit/                Audit writer used inside the caller's transaction (viewer UI still planned)
    customers/            Customer master (canonical name, aliases, billing/shipping, contact). Snapshot helper, no document version yet
    products/             Machine/product master (canonical name, aliases, HSN, GST rate, approved price + history). Snapshot helper, no document version yet
    documents/            One document model (Quotation, PI, Tax Invoice): drafts, finalization, numbering, conversion, PDF payload
    evidence/  (planned)  Imported historical documents as unverified evidence + review/approval
    vault/, search/, ai/  (planned)
  i18n/                   i18next setup, typed resources (en, mr)
  styles/                 Tailwind entry + design tokens
  test/                   Test setup; test database built from the production SQL migrations

src-tauri/
  migrations/             NNNN_name.sql — plain SQL, compiled into the binary, applied at startup
  windows/                NSIS installer hooks (shared data folder + permissions)
  src/
    startup.rs            Startup sequence (storage → integrity check → pre-migration backup → migrate → open)
    commands/             IPC handlers (thin)
    database/             connection (restricted webview connection), hardening (authorizer, defensive
                          flags), migrations (runner), maintenance (integrity check, online backup), values
    filesystem/           Machine-wide data root resolution and folder layout
    time.rs               UTC timestamps for migration records and backup names
    error.rs              Serializable error type returned to the frontend (incl. startup stages)
```

### Module anatomy

```
modules/<name>/
  domain/        types, zod schemas, pure rules
  data/          repository (SQL) taking an SqlExecutor; rows mapped through zod row schemas
  application/   service: use cases, validation, the transaction boundary, audit
  ui/            pages & components for this module
  index.ts       public surface of the module (other modules import only from here)
```

---

## 5. Database access

### 5.1 API

- `SqlExecutor` — `select(sql, params) → Row[]`, `execute(sql, params)`. Used by repositories.
- `SqlDatabase extends SqlExecutor` — adds `transaction(fn, { label })`. Used by application services only.
- `createSqlDatabase(driver, options)` wraps a `SqlDriver` (Tauri IPC in the app, `node:sqlite` in tests) and adds:
  - **Serialization**: a FIFO connection lock; only one operation reaches the single connection at a time.
  - **Transactions**: `BEGIN IMMEDIATE` … `COMMIT`, `ROLLBACK` on any error. The lock is held for the whole
    transaction, so no unrelated statement can interleave.
  - **Watchdogs** (fail loudly instead of hanging):
    - *lock wait* (default 15 s): a caller that cannot get the connection fails with `DB_LOCK_TIMEOUT`, naming the
      holder. This is what a nested transaction or use of the outer database inside a transaction turns into —
      instead of a silent deadlock the inner call fails and the outer transaction rolls back.
    - *transaction time limit* (default 10 s): a transaction still running is marked timed out; further `tx` calls
      fail, and when `fn` returns the transaction is rolled back with `DB_TRANSACTION_TIMEOUT`.
    - *slow transaction log* (default 1 s): logged as a warning.
  - **Error normalization**: every failure becomes an `AppError` with a stable code and an i18n message key.

### 5.2 Transactions and units of work (B3, B4)

- **Transactions begin at service boundaries.** An application service method is the unit of work: it calls
  `db.transaction(tx => …, { label: "module.useCase" })` and passes `tx` to repositories and helpers
  (`repositoryFor(tx)`), including the audit writer so the audit row commits or rolls back with the change.
- **Code that receives `tx` never opens a transaction** and never uses the outer `db`. The `SqlExecutor` type has no
  `transaction` method, so this is the natural shape; the lock-wait watchdog catches violations.
- **No slow work inside a transaction.** No AI calls, file reads/writes, hashing, OCR, PDF rendering, network or
  waiting on the user. Pattern: *prepare* (read files, call AI, compute) → *transaction* (validate + write rows only)
  → *side effects after commit* (write PDF, index, notify). Enforced by the transaction time limit, by ESLint
  (data/domain code cannot import platform/UI), and by tests that prove a slow transaction is rolled back.
- Rust background work (imports, indexing, backups — later phases) uses its **own** connection, never the webview's.

### 5.3 Row mapping (B7)

Raw rows are untrusted. `select` returns `Row[]` (no generic, so no unchecked cast is possible). Repositories map
rows with `selectRows(db, schema, sql, params)` / `selectOptional(…)`, where `schema` is a zod object built from
`column.*` helpers (`text`, `integer`, `paise`, `milli`, `basisPoints`, `boolean` 0/1→boolean, `timestamp`, `date`,
`json(schema)`). A mismatch throws `DB_ROW_INVALID` with the query and the validation problem in the log.

### 5.4 SQLite hardening (B1)

Every connection: `SQLITE_DBCONFIG_DEFENSIVE` (no `writable_schema`, no shadow-table writes), `trusted_schema=OFF`,
double-quoted string literals off, FTS3 tokenizer registration off, extension loading off (never enabled).

The webview's connection additionally has:

- `SQLITE_LIMIT_ATTACHED = 0` — no `ATTACH`, which also blocks `VACUUM INTO` and `VACUUM`;
- an **authorizer** that allows only `SELECT`/`INSERT`/`UPDATE`/`DELETE`, reads, transactions and savepoints,
  ordinary functions, and *reading* `foreign_keys`/`journal_mode`. Everything else — DDL, `ATTACH`/`DETACH`, pragma
  writes (`foreign_keys=OFF`, `writable_schema`, `journal_mode`), virtual tables, `load_extension`, unknown actions —
  is denied (`SQLITE_AUTH` → `DB_NOT_ALLOWED`);
- one statement per call (multi-statement SQL is rejected).

Schema changes, backups and integrity checks happen only in Rust on a separate maintenance connection.
All of this is tested in Rust against the bundled SQLite (`database/connection.rs`, `hardening.rs`).

### 5.5 Migrations at startup (B2)

Migrations are plain SQL files in `src-tauri/migrations/`, compiled into the binary and applied by the Rust host in
`setup`, **before the window is created**. For an existing database with pending migrations the host first runs
`PRAGMA integrity_check`, then writes a verified online backup to `backups/pre-migration/`; if either fails, nothing
is migrated and the UI shows a specific error. See `DATABASE.md` §4. The frontend only reads the result
(`startup_status`). Vitest builds its test databases from the same `.sql` files.

Money is stored as **INTEGER paise**; quantities as **INTEGER milli-units**; rates as **INTEGER basis points**.

---

## 6. Error handling

- `AppError { code, messageKey, params?, detail?, cause? }`. `code` is stable and loggable; `messageKey` is a
  translation key; `detail` is technical and goes only to logs.
- Low-level errors (SQLite result codes, IPC failures, startup stages) are mapped once, in `core/database` and
  `core/platform`.
- The UI shows `t(error.messageKey)`. Startup failures render a dedicated screen.
- **Rendering errors**: an `ErrorBoundary` wraps each routed screen (keyed by route, so navigating away recovers) and
  the whole app. It logs the error with the component stack and shows a localized recovery screen.
- **Escaped errors**: `installGlobalErrorHandlers()` (called before React renders) logs `window` `error` events and
  `unhandledrejection`s. Type-aware lint (`no-floating-promises`) prevents most unhandled rejections at the source.

---

## 7. Storage, configuration & secrets

### 7.1 Shared company data root (decision 1)

Company data belongs to the company, not to a Windows user: every user of the PC must see the same database and vault.

| Item | Location | Shared? |
|---|---|---|
| Data root (default) | `%ProgramData%\TEKNIC OS\` (`C:\ProgramData\TEKNIC OS\`) | all users |
| Bootstrap file | `%ProgramData%\TEKNIC OS\bootstrap.json` `{ "dataRoot": "D:\\TEKNIC OS" }` | all users |
| Logs | `%LOCALAPPDATA%\com.teknic.os\logs\` | per user |
| macOS | `~/Library/Application Support/com.teknic.os/` (data in the old `/Users/Shared/TEKNIC OS/` is moved here once, only when the new folder holds no data; on failure the old folder stays in use. If both folders hold data, startup stops with DATA_FOLDER_CONFLICT and lists both folders instead of picking one) | — |

Resolution order: env `TEKNIC_OS_DATA_ROOT` → `bootstrap.json` in the machine root → default. The path is **not
irreversible**: the owner moves it from Settings → *Move company data* (`storage_move`,
`src-tauri/src/filesystem/relocate.rs`). The host checks the destination (absolute, empty or new, not inside or
around the current root, writable, enough free space on Windows), then holds the database lock, rolls back any open
transaction, copies the database with the SQLite backup API plus `documents/`, `originals/`, `generated/`, `Customers/` and
`backups/`, and verifies every file's SHA-256 and size, the copied database's `integrity_check`, schema version,
per-table row counts and a write. Only then is `bootstrap.json` replaced (temporary file, then rename) and the old
connection closed; the app restarts into the new folder. The old folder is never deleted. On any failure the partial
copy is removed, `bootstrap.json` is untouched and the current database stays open. Logs, secrets and program files
are not moved. When `TEKNIC_OS_DATA_ROOT` is set the move is refused, because the variable would win. An invalid `bootstrap.json`
stops the app with an explanation instead of silently opening an empty database.

**Windows permission model.** By default, a file created under `ProgramData` by one standard user is read-only for
other users, which would make the database read-only for everyone but its creator. The per-machine NSIS installer
(elevated) therefore creates `%ProgramData%\TEKNIC OS` and grants `BUILTIN\Users` (SID `S-1-5-32-545`, so it works
on any Windows language) **Modify**, inherited by new files and folders (`src-tauri/windows/installer-hooks.nsh`).
The uninstaller never deletes this folder. A relocated data root needs the same grant (documented for the admin).

**Constraints.** The data root must be on a **local disk**: SQLite WAL mode is not safe on network shares, and
sync tools (OneDrive, Dropbox) can corrupt a live database. Network/USB locations are for backups only (Phase 12).
Two Windows users running TEKNIC OS at the same time (fast user switching) share the file safely through SQLite
locking; a write that waits longer than `busy_timeout` reports "database busy".

### 7.2 Configuration and secrets

| Kind | Where | Examples |
|---|---|---|
| Bootstrap (before DB opens) | env / machine `bootstrap.json` | data root folder |
| Business settings | `app_settings`, typed company tables, validated by zod | language, numbering, tax config |
| Secrets | OS credential store, read **only by the Rust host** (Phase 10) | AI API key, keep-signed-in token |

**AI boundary (decision 7).** AI provider calls are made by the Rust host. The webview sends the user's text and
receives a structured command; API keys never enter the webview, the database in plain text, logs or Git.
The `keyring` crate is built with its native back ends (`windows-native`, `apple-native`); without them it falls back
to an in-memory mock that forgets the key at restart, which was the cause of "Teknic AI is not configured" after a
key had been saved. The page receives only `{ keyConfigured, storeAvailable }` and a safe failure category
(`unauthorized`, `address`, `rate_limited`, `timeout`, `store`, `unavailable`), never the provider's message.
Saving or removing the key and writing `ai.*` settings are owner only, in the service and in the connection.

Nothing company-specific (names, GSTIN, prices, bank details) is in source. Test fixtures are synthetic.

---

## 8. Localization and formatting

- i18next + react-i18next. `i18n/locales/en.ts` defines the shape; `mr.ts` must satisfy the same type, so a missing
  Marathi key is a **compile error**. Tests check parity, placeholders and Devanagari content at runtime.
- UI language is a setting (`ui.language`), persisted in SQLite and applied globally. **Document language** is a
  separate setting (Phase 7/11). Business data is rendered as stored, never machine-translated.
- **Formatting (B9)**: `core/format` is the only place that formats money, quantities, rates, numbers and dates;
  components use `useFormat()`. Western Arabic digits in every language, including Marathi (`₹10,03,000.00`, never
  Devanagari digits — decision 2), Indian grouping, money from integer paise with integer arithmetic, calendar dates
  that never shift, timestamps in `Asia/Kolkata`. ESLint forbids `Intl`/`toLocale*` elsewhere.
- Fonts: system stack with Devanagari coverage today; documents will bundle fonts (§9.4).

---

## 9. Subsystems

### 9.1 Calculation engine — implemented (`src/core/money`)

Pure functions over integer paise with `bigint` intermediates. Quantity is milli-units (3 decimal places). Rates are
basis points. Gross, a percentage discount, and line GST each round half-up to the nearest paise. Document totals
are exact sums of those line amounts, so a quotation, PI, invoice and PDF that print `DocumentCalculationResult`
cannot drift. CGST and SGST are one line tax split in half, with an odd paise on SGST. IGST is the whole rate when
the company and customer GST state codes differ. A percentage discount is taken from the gross line. A rounding
adjustment is added only when the caller passes `roundingAdjustmentPaise`; the engine never invents one. Advances
are a list of paise amounts subtracted from the grand total. Reference fixture: synthetic SYN-PI-0001
(`DEVELOPMENT_PLAN.md`). Amount in words (`core/format/amount-in-words`) and the HSN tax summary
(`core/money/hsn-summary`) spell or sum this result; they do not calculate tax again. No document tables are
written here.

### 9.2 Document model (decision 8) — implemented (`DATABASE.md` §6.5)
One model for every financial document: `documents` → `document_versions` → `document_lines`
(+ `document_advances`, `document_relations`). There are **no** per-type tables; the type is a column, and the one
editor and one PDF template adapt their sections to it. Lifecycle `DRAFT` → `FINALIZED` → `CANCELLED`. A finalized
document is never edited; a correction is a new document. Converting Quotation → PI → Invoice creates a **new
document** whose lines are copied with `source_line_id` (partial conversion, never above the source quantity).
Totals come only from `calculateDocument()` (§9.1) and are stored on the version.

Snapshots: the issuer (`toIssuerSnapshot`) and customer (`toCustomerSnapshot`) are captured again when the draft is
finalized, so a draft finalized later prints the details current at finalization. Each line copies the product
snapshot and the chosen price when it is added; that price is not refreshed. Terms are copied from the company
defaults when the draft is created and stay editable until finalization. Place of supply is the customer's GST
state unless the draft sets another state (audited); same state as the company → CGST + SGST, otherwise IGST.

### 9.3 Numbering (decision 10) — implemented
Each numbered document stores `fiscal_year` (e.g. `2026-27`, from the document's business date in India,
`core/india/business-date.ts`, never the UTC date), `sequence_number` and the printed `display_number`.
`document_number_series` holds the typed prefix and digits per type; `document_sequences` holds the next number per
type and fiscal year and can be raised to continue manual numbering. Allocation happens only inside the finalize
transaction (`BEGIN IMMEDIATE` serializes writers, including two app instances; tested with two connections).
`UNIQUE(document_type, fiscal_year, sequence_number)` and `UNIQUE(document_type, display_number)` are the last line
of defence. A cancelled document keeps its number. A number is given back only when its document is moved to Trash (below).

**Trash releases the number.** A document in Trash holds no number and shows "XXX". Moving it to Trash is
`moveToTrash` (Trash row + `document.trashed` audit row carrying the number), then the host removes its PDFs (named by
the number), and only then `releaseDocumentNumber` writes `document.number_released` (old number, sequence, fiscal
year, type; who; when) and swaps the number for a placeholder. If the file removal fails the document stays in Trash
still holding its number (and still blocks lowering the counter) until "Remove files again" succeeds.
*Representation.* The two number columns stay NOT NULL, so the table, its CHECKs, foreign keys and both unique indexes
are untouched and still bind every live document. A released document gets `display_number = 'XXX~<id>'` (a "~" can
never be in a real number, which is limited to `A–Z 0–9 -`) and a `sequence_number` of 900 000 000 or more (real
numbers stay below that; the owner cannot enter one above 899 999 999). The fiscal year is kept so a restore knows the
series. The repository maps placeholders to `displayNumber = "XXX"`, `sequenceNumber = null`, so lists, search,
conversion links and the Trash page show XXX; the PDF builder refuses a document in Trash.
The database trigger from migration 16 allows the number columns of an issued document to change in exactly two ways,
each only for a document with a Trash row and only with its audit row already written: release (real → placeholder,
needs `document.number_released` with the old number and sequence) and assign (placeholder → real below 900 000 000,
needs `document.number_assigned` with the new number and sequence). Nothing else on the row may change.

**Restore needs a number.** The Trash page always asks for one ("Enter the number this document will have when
restored."); there is no skip. The number is a whole number from 1 to 899 999 999 that no other document of that type
and fiscal year holds (live documents hold theirs; the document's old number is free again unless something took it).
One transaction (`restoreFromTrash` in `lifecycle.ts`): validate, write `document.number_assigned` (who, when, new
number, counter raise), give the document the number (trigger-checked), raise `next_sequence` past it if it is at or
above it, remove the Trash row, write `document.restored`. Any failure rolls all of it back. Afterwards the PDF and its
customer-folder copy are written under the new number from the stored version. The version, lines and snapshots hold no
number, so the finalized content is byte-for-byte unchanged; conversions link by id. Owner only (`document.trash`);
staff are refused in the service and on the database connection. The document page's Restore button opens the Trash page.

*Counter (Settings, owner only).* The next number may be set to any whole number from 1 to 899 999 999 as long as no
document of that type in the current fiscal year holds a number at or above it; documents in Trash do not count. The
Numbering panel shows the lowest allowed value (highest number in use + 1). The rule is checked in
`numbering.ts` and again by the trigger `document_sequences_no_decrease` in SQL, so it cannot be bypassed. A number
released this way can be issued again, which is safe only because no live document at or above it exists. A number
that a restore assigns at or above the counter raises the counter past it.

*GST caveat.* Rule 46 of the CGST Rules expects tax invoice numbers to be consecutive and unique within a financial year.
Releasing numbers, restarting at 1 or assigning a number out of order can leave a gap or repeat a number that was
already printed or sent; a copy already given to a customer keeps its old number and will no longer match. The restore
dialog says so; use it only for test or mistaken documents. The audit log keeps every release and assignment.

### 9.4 Company profile and snapshots (decision 11)
Typed tables (`companies`, `company_addresses`, `company_bank_accounts`, `company_contacts`,
`company_document_defaults`) hold the profile **as it is today**. `toIssuerSnapshot()` returns a detached,
versioned copy of the details that would be printed, including the logo bytes. A finalized document version
stores that JSON and the PDF renders from it, never from the live tables.

`schemaVersion: 2` (migration 9) adds `addressKind` (the issuer address chosen on the draft:
`REGISTERED` or `PLANT`, defaulting to `companies.default_address_kind`, falling back to whichever address exists)
and `logoMr` (an optional Marathi logo). The trade name is the display name printed as the document header; the
legal name stays in the master and in the snapshot, and is printed as a small line on tax invoices when it differs.
Version 1 snapshots keep their original header (legal name, then trade name) and address block exactly as issued.

### 9.4a Deletion and Trash
Nothing financial is physically deleted to hide it. A **draft** document is deleted (it never had a number); its
version, lines, advances and conversion link go with it, and the audit row keeps only type, customer id and
line count. A **finalized or cancelled** document can only be moved to Trash (`document_trash`) and restored;
its row, number, versions, conversions and audit history are unchanged. A **customer** can be moved to Trash
(hidden from lists, search, pickers and the copilot) or deactivated; it can be deleted for good only when no
document and no evidence link refers to it. Trash, restore and permanent deletion need `customer.write` or
`document.trash` (owner only) in the service and are refused for staff on the database connection. The copilot
has no Trash or customer-deletion tool. The Trash page (`/trash`) lists both kinds with Restore, and offers
permanent deletion only for an unused customer.

**Clean-up after 30 days** (`src/app/trash-retention.ts`, started from `App.tsx` for the owner only). Once after the owner
signs in and then every hour while the app is open, one pass runs using the database clock
(`strftime('now')`), never the webview clock. It acts only on what has been in Trash for 30 days or more:
an unused customer (no document, no evidence link) has its folder files removed first and, only if that worked, is deleted
permanently, with one `trash.customer_purged` audit row; an issued document keeps its record, number, versions and audit
history, and only leftover TEKNIC OS PDFs are removed by the same safe host command (`trash.files_purged` is written only
when a file was removed, so repeated passes leave no trace; a failure keeps the record and writes
`trash.files_purge_failed` once per reason). Issued documents are never deleted from the database. Drafts, historical
evidence, `originals/`, `documents/`, `backups/`, the audit log and users are never touched. Restoring an item removes its
Trash row, so a later move to Trash starts a new 30 days. The Trash page shows the days left for an unused customer. There
is no automatic pre-purge backup (the backup feature needs a destination the user picks); the purge only deletes data that
the safe checks already allow the owner to delete by hand, and a backup taken earlier restores it.

**Files on the PC.** Moving a document to Trash also removes its PDFs from the active folders, after the
database change. The Rust host (`src-tauri/src/filesystem/trash_files.rs`, command `document_files_remove`,
owner only, document must have a `document_trash` row) builds every path itself and removes only TEKNIC OS
PDFs of that number: in `generated/` and in the customer's type folder, the names `<number>`, `-mr`,
`-cancelled` and `-mr-cancelled`, each with its ` (N)` copies. A file counts only if it is a regular file
(not a link) under the data root, starts with `%PDF-`, and its metadata says it was made by TEKNIC OS for
that document number; a user's own file with the same name stays. A name that another active document also
produces (two numbers that make the same file name) is kept. `originals/` and `documents/` (historical
evidence), `backups/`, the audit log and the record itself are never touched; folders are removed only when
empty, never recursively. Every file that cannot be removed is named in the error with the reason; the
record stays in Trash, the screen shows the error with *Remove files again*, and the audit log gets
`document.files_removed` (with the list) or `document.files_remove_failed`. Restore regenerates the PDF from
the stored finalized version (in the screen language) into `generated/` and the customer folder, so it works
after a restart and never brings back an old file.

A customer moved to Trash, or deleted, has its folder cleaned by `customer_files_remove`: the TEKNIC OS PDFs of
that customer's documents are removed, then empty type folders, then the customer folder if nothing else is
in it. Files the user put there are kept and listed. The folder is found by the customer ID, so a customer with
the same name is not affected. Restoring the customer (`customer_files_restore`) copies the PDFs of its active
documents back from `generated/`. Audit actions: `customer.files_removed`, `customer.files_remove_failed`.
Backups are not changed: a backup taken before the Trash still holds the old `generated/` PDFs, and a restore
keeps the Trash rows. A backup holds released placeholders, the counter and the Trash rows exactly as they were, and a restore keeps them and the triggers (tested in `backup/tests.rs`).

### 9.5 Audit (decision 12)
`recordAudit(tx, …)` inserts into `audit_logs` inside the same transaction as the business change. Company saves
do this. No asynchronous events are a source of truth. `audit_logs` is append-only (triggers reject `UPDATE` and
`DELETE`). The audit viewer screen is still planned.

When someone is signed in, the row stores that person's id and display name (`user_id`, `actor_name`). Rows written
before sign-in existed keep a null actor. There is no foreign key, so those rows stay valid if a user is later
deactivated. The connection overwrites a forged actor on an audit insert. Passwords and password hashes are not
written to the audit log, and a document body is not copied into it.

### 9.6 Local users (decision 15)
Two roles, **Owner** and **Staff**, stored on `users.role`. This is a local account on this computer, not a cloud
login, SSO, or a remote directory. The first launch with an empty `users` table asks for the owner. After that,
the office screens stay behind a sign-in. The session lives in the Rust host on the database connection. The page
cannot choose the actor id. The sign-in screen has the EN/MR switch; while locked, the connection allows transaction
control and the `ui.language` setting, nothing else.

*Keep me signed in* is off by default. When ticked, the host stores a random token in the OS credential store
(this Windows user only) and its SHA-256 in `users.session_hash`. At start-up a matching token for an active user
signs in again. Sign-out, a password change, a reset and deactivation clear it.

Passwords are changed locally (current password required). A forgotten **owner** password is reset with the
recovery key shown once at owner creation (32 Crockford base32 characters, stored only as an Argon2id hash in
`users.recovery_hash`; each use issues a new one). A forgotten **staff** password is reset by the owner. There is
no e-mail, cloud reset or master password. The webview connection cannot read or write `password_hash`,
`recovery_hash` or `session_hash`, or insert users.

Owner may change the company profile, customers, machines and approved prices, document numbering, finalize and
cancel, backup and restore, and users. Staff may search, prepare drafts, quotations, proformas and invoices, read
evidence, and review or link evidence. Staff may not change company identity, numbering, approved prices, users,
backups, or a finalized document.

Two checks, both required. Services call `access.allow` so a refused action returns `NOT_AUTHORIZED` before the
write. The database connection also refuses the SQL: while locked, business tables are closed except saving the
language; a staff session cannot write owner-only tables or set a document's status, number, or cancellation
columns. User rows and `password_hash` are not writable from the page at all. Copilot tools call the same
services, so a staff session cannot finalize, cancel, or change a price through the model. Hiding a button is not
the check.

Passwords are Argon2id hashes in `users.password_hash`. The page, the tool result, and the audit log receive the
name and the role, not the hash. The hash is in the database file, so a restore can sign in again. It is not
copied into `manifest.json`.

### 9.7 Templates & PDF (decision 14) — Typst, implemented
**Typst**, embedded as Rust crates (`typst`, `typst-pdf`, `typst-layout`), not WebView2 printing. The template
(`src-tauri/pdf/document.typ`) and fonts (`src-tauri/fonts/`: Noto Sans and Noto Sans Devanagari, SIL OFL) are
compiled into the binary. The Typst world has no file system, no system fonts and no clock; the PDF identifier and
date come from the document id and `finalized_at`, so the same finalized version renders to the same bytes on any
machine (tested). One template serves all three types; repeated table headers and page breaks are Typst's.

Flow: the documents service builds a `PdfPayload` from the **stored finalized version only** (formatted strings:
money via `core/format`, amount in words, HSN summary summed by `core/money`) → the `render_document_pdf` command
lays it out and writes `generated/<number>.pdf` through a temporary file. This runs after the finalize transaction,
never inside one. The template does no arithmetic and reads nothing live. `open_generated_pdf` opens only files
under `generated/` or `Customers/`.

**Customer folders.** Every customer has a folder under the data root, created when the customer is saved
(`customer_folder_provision`) and again whenever it is missing:

```
<data root>/Customers/<Customer Name> - <customer ID>/
  Quotations/
  Proforma Invoices/
  Tax Invoices/
```

The Rust host builds every path (`src-tauri/src/filesystem/customers.rs`); the webview and the Copilot only send a
customer or document ID. The folder's identity is the 26-character customer ID: an existing folder is found by its
` - <ID>` suffix, so renaming a customer keeps using the folder that already holds its files, and two customers
with the same name get different folders. The name part is made safe for Windows: `< > : " / \ | ? *` and control
characters become `_`, whitespace collapses, it is cut to 60 characters, trailing dots and spaces go, reserved device
names (`CON`, `NUL`, `COM1`…) get a `_` prefix, and an empty name becomes `Customer`.

After `render_document_pdf` writes the canonical file under `generated/`, the host reads the document's type,
status, number and customer from the database (it does not trust the webview), and copies the PDF into the type
folder. The file name is the document number (`QTN_2030-31_001.pdf`, `-mr` for Marathi, `-cancelled` for a cancelled
document). An existing file with the same bytes is left as it is, so retries and re-generation do not duplicate; a
different file is never overwritten — the copy gets ` (2)`, ` (3)`… The copy is verified byte for byte. A failed
copy is logged and reported on screen; the PDF under `generated/` and the finalized record are untouched. The
documents screen saves the PDF and its copy straight after finalization, and offers *Generate PDF* again to
retry. Documents issued before this change are not moved: generating their PDF again copies it into the folder.
Cancellation does not remove files. Trash removes the record's own PDFs (see §9.4a); nothing else in
`Customers/` is deleted by the application.
`customer_folder_open` opens a customer's folder. Rendering, copying and opening need any signed-in user (Owner or
Staff), the same as viewing a document.

The customer screen lists the customer's documents (type, number, date, status) from the database, leaving out
Trash and keeping cancelled ones. It is a register, not an account ledger.

**Appearance.** The company chooses which logo prints (`AUTO` by language, English, Marathi or both, with the Marathi logo directly below the English one),
the logo height (10–30 mm) and a single text scale (85–125 %); the issuer snapshot captures them at finalization
(`DATABASE.md` §6.12). The payload carries `layout.fontScale` and `layout.logoHeightMm`; the template multiplies every
text size by the scale (headings keep their proportions), so larger text wraps and flows onto more pages instead of
shrinking the page. Logos are measured and narrowed to fit the 70 mm logo area, keeping their aspect ratio. Totals,
the amount in words and the bank block are unbreakable; section titles stay with the text that follows.

**Bank details.** Printed after the totals, amount in words, tax summary and advances, and before declaration,
notes and terms, as one block that never splits across pages. They print only when the snapshot allows it (draft
choice, else company default) and an account was captured; when hidden nothing is reserved, so no blank space or
page appears.

**Presentation foundation.** `src/modules/documents/domain/presentation.ts` defines `DocumentPresentation`
(validated data: header name display/legal, when to print the legal-name line, logo choice by language). It decides
which stored text appears, never an amount. `buildPdfPayload(…, presentation = DEFAULT_PRESENTATION)` is the
single place it is applied, and address labels come from the language file (`documents.pdf.addressKinds`), not
from the template. A future document designer produces and stores a `DocumentPresentation` and passes it here; it
must not add code, calculations or live reads to the template. The same finalized version and presentation always
give the same payload and PDF (tested).

**Identity and signature.** The display name (trade name, else legal name) is always the heading. When the
snapshot's `showLegalName` is true the legal name is printed as a smaller line under a different display name,
on every document type; when false it is not printed anywhere on the document. Older snapshots without the field
follow `DEFAULT_PRESENTATION` (tax invoices only). GSTIN, PAN and Udyam are printed either way. "For …" uses the
snapshot's `signatureName`, else the legal name when it is printed, else the display name
(`signatureCompanyName`). The signatory name under the signature comes from `signatoryName`; when it is empty
only the "Authorised signatory" label is printed.

**Terms per document type.** Each type has its own default terms in `company_document_defaults`. A new draft
copies its type's terms once; editing the defaults later never changes existing drafts, and an emptied draft stays
empty. A converted draft (quotation → proforma, proforma → tax invoice) takes the **target type's current
default terms**, not the source's terms; declaration, notes and jurisdiction carry over from the source. The
finalized version keeps the terms it was issued with.

**Layout rules.** The issuer address prints as one line: the stored address lines are split on line breaks,
trimmed and joined with commas (`joinedAddress`), and Typst wraps it. Phones (up to two, de-duplicated) and the
e-mail go on the next line. The customer address is printed as stored. Terms and conditions are a separate
`terms` field: when present they start on a new page after the signature, with the heading kept on the same
page as the text, and they flow over as many pages as needed with the normal header and footer. When the document
has no terms there is no extra page. Declaration, notes and jurisdiction stay before the signature.

**Terms as a QR code (a link).** The company chooses *Full page* (default, the layout above) or *QR code* for new
documents; each draft may choose otherwise (`termsPresentation`, NULL = company setting). Company settings hold an
https link to the terms page for each document type (`company_document_defaults.terms_url`, at most 60
characters). At finalization the issuer snapshot captures the resolved choice, the type's link (`termsUrl`) and the
SHA-256 of the version's exact terms text (`termsSha256`); the version keeps that text in `terms`. In QR mode with
terms and a link, the link is written to `document_versions.terms_qr` in the same statement that sets `is_final`,
so the existing trigger protects it. The QR encodes only that captured link; later Company Settings or draft
changes never alter it, and regenerating a PDF gives the same QR and bytes.

QR mode without a link (or without terms) is not a QR: the snapshot records *Full page* and the full terms page is
printed, never a QR without a link; the editor says so. The text length is not limited in link mode.

**Use versioned links.** Publish each wording at its own address (for example `https://example.com/terms/invoice-v2`)
and never change the page behind an address already printed; for new wording publish a new address and update the
setting. TEKNIC OS does not host the page, and the snapshot's exact text and hash prove what was agreed.

Rendering (`src-tauri/src/pdf/terms_qr.rs`): byte mode, versions 1–4, error correction M or higher, a 4-module quiet
zone, printed 28 mm wide including the quiet zone (modules ≥ 0.68 mm; a typical 40-character link is version 3 at
about 0.76 mm). The drawn matrix matches a reference encoder bit for bit, and rendered pages decode with
zbar at 96–300 dpi (pdftoppm and cairo) and at 120–300 dpi with mild blur. Keep links short: the shorter the link,
the larger the modules.

Documents finalized by the first QR release stored the terms text itself (`TEKNIC OS T&C v1 …`, up to 1,272
bytes). Those dense codes are not redrawn: such documents print their own stored terms on the full page.

The block sits at the bottom right of the last page, after the signature: "Scan the QR", the code in a black
border on white, "For T&C*" (the same labels on English and Marathi documents). It never splits; when it does
not fit under the signature it starts the next page. No terms page is printed in QR mode, and documents without
terms print neither. Documents finalized before this option have no choice in their snapshot and keep their
terms page.

### 9.8 Historical documents as evidence (decision 9) — implemented
Imported files never enter `documents`. They live in `historical_documents` and related tables (migration 6).
A SHA-256 identifies the bytes. The original path, name, size and modified time are recorded. The application
never deletes, renames, moves or overwrites the original. The same bytes imported again are a duplicate sighting.
Changed bytes at the same path add a new evidence row and keep the previous one.

Classification is local and deterministic. Field extraction is a separate local pipeline, and there is
no LLM step in it: a model is not asked to invent a customer, a price, or a missing line. The layers are
normalize the page (line endings and repeated spaces only), detect a known label, take a same-line value, or
the next line, or one short continuation when the layout supports it, then check GSTIN, date, money, quantity
and tax-rate shapes. A failed check keeps the printed candidate and lowers confidence. A second, different
candidate for the same field keeps the first, records the other, and requires review. Letters are not rewritten
(an O is not turned into 0). The page number stays on the field, so a citation can still say which page it came
from. PAN and state are not stored: the evidence field list has no key for them, and adding one would be a
schema change this phase does not make.

There is no separate OCR field extractor. A file is read off the UI thread: native PDF or plain text is used
when it has useful text; only an image, or a PDF whose native text is empty, is sent to the OCR port. The port
returns page-aware text (`page`, `text`, `confidence`). Those pages enter the same extractor, confidence rules
and review statuses as native text.

The Windows implementation is the operating system's `Windows.Media.Ocr` and `Windows.Data.Pdf` (WinRT), compiled
in with the `windows` crate on the Windows target only. It runs offline inside the packaged application. It does
not call a cloud API, does not need Python, and does not start a server. The language is the Windows user-profile
OCR language, with `en-US` as the fallback when that language is installed. This API does not read Devanagari, so
Marathi scans stay unreadable until a later engine is plugged into the same port. Tests inject a fake engine and
never require a real one.

Windows OCR does not publish a confidence score, so page confidence stays null. Field confidence still comes from
the labeled-line parser. OCR text is not verified and is not master data. A phrase such as `execute_sql` inside a
scan is document content: it can be stored and cited, and it cannot become a tool call.

If OCR fails or returns no text, the evidence row is kept (classification unknown, extraction run `FAILED`) with
the original path and hash, and the folder import continues. A later import of the same bytes retries OCR and
fills that same row when it succeeds. Files that are not images or PDFs, and that have no native text, stay
unreadable without an evidence row, as before.

Statuses are `IMPORTED`, `REVIEW_REQUIRED`, `VERIFIED` and `REJECTED`. The screen shows how the text was obtained:
native text, OCR, unreadable, or failed. Verified evidence is still not master data. Linking a historical
customer or machine to a current record is an explicit user action. Price observations never update the product
master.

Review is a separate human step from extraction. Opening a record does not verify it, and verifying the record
does not mark its fields accepted. Each field can be accepted, corrected or rejected on its own. A correction
keeps the first printed value, the page and the source span; it does not rewrite the file or the hash. Conflicting
candidates stay visible. The operator can search an existing customer or machine, preview it, and then link or
unlink. Creating a customer from evidence is a separate button, and only after the record is verified. Nothing
in this path calls the copilot, and a historical price is shown beside the current approved price without
replacing it.

### 9.9 Search (decision 13)
No FTS5 and no `unicode61` tokenizer. Historical search uses character trigrams in `historical_search_grams`,
including Devanagari, plus exact and structured filters (number, GSTIN, date, type). Semantic search is not built.
If it is added later, it sits on top of this deterministic search.

### 9.10 Backups (decision 16)
A backup is a folder of business data, not a copy of the application. The operator chooses a local folder (another
drive or a USB drive). The host writes it under a staging name, checks it, then renames it to
`TEKNIC-OS-BACKUP-<timestamp>`. A failed run deletes the staging folder and does not leave a folder that looks finished.

```
TEKNIC-OS-BACKUP-…/
  manifest.json
  database/teknic.db
  generated/…
  originals/…
  documents/…
```

`Customers/` is not part of a backup: its PDFs are copies of files in `generated/`, which is included. Restore leaves
`Customers/` as it is, and a backup destination inside `Customers/` is refused.

`manifest.json` (format version 1) records the application version, schema version, time, database SHA-256, the
component list, file count, total size, and a SHA-256 for every included file. It also says, in plain language, that
original historical source files are **not** included. Those files stay at the path stored on the evidence row. The
backup keeps that path, the file name, the size and the SHA-256. It does not copy the customer's old folders.
`originals/` is included only for files TEKNIC OS itself already stored there.

Included: the SQLite database (company, customers, machines, prices, documents, versions, lines, advances, relations,
number sequences, users and roles, audit, historical evidence, review state and links) and the managed `generated/`,
`originals/` and `documents/` trees. The database file contains Argon2id password hashes so a restored copy can
sign in. `manifest.json` does not contain those hashes or any password. Not included: application binaries, logs,
previous backups, the AI provider key, and temporary files. The backup is not encrypted. The operator has to keep
the drive safe. Backup and restore commands require the signed-in owner. This phase does not add a scheduler or a
retention cleaner. Pre-migration backups (§5.5) still run on their own.

The database file is written with SQLite's online backup API on a maintenance connection, then checkpointed, then
hashed. A copy of the live file is not taken while WAL frames are still uncheckpointed. Before the backup is called
successful, the host checks `PRAGMA integrity_check`, foreign keys, the schema version, every file hash, and that
every listed file is present.

Restore reads the manifest first. A newer schema is refused. A damaged or incomplete backup is refused. An older
schema is accepted and migrated with the existing runner after the files are in place. Before the live files are
replaced, the host writes `backup.restore_started`, then a safety backup of the current data under
`backups/pre-restore/`. The webview connection is closed so Windows releases the file, the WAL sidecars are removed,
and the new files are copied in. If that copy or its check fails, the safety backup is put back. On success the host
writes `backup.restore_completed` and the window reloads. Audit rows name the action and a short summary. They do
not contain the database.

### 9.11 AI Copilot
```
text ─► copilot (tools, confirmation) ─► existing service ─► repository ─► SQLite
                ▲
                └── Rust host calls the configured provider. The API key stays in the OS credential store.
```
The model chooses a tool. Zod validates the arguments. The existing services decide what is true, and the financial
engine is the only place totals are calculated. Finalize, cancel and draft deletion wait for an explicit confirmation
in the application; the model cannot set that flag. When the provider is missing, every screen still works on its own.
Read-only historical tools (`search_historical_documents`, `get_historical_document`, `find_historical_prices`,
`find_customer_history`, `find_product_history`) return evidence, not master data. Every hit has
`authoritative: false`, an evidence status, a reliability of `verified` or `unverified`, and provenance: document
id, number when present, type, date, filename, page, and a citation. Verified rows sort first. `IMPORTED` and
`REVIEW_REQUIRED` stay labeled unverified and are never rewritten as `VERIFIED`. `REJECTED` is omitted unless
the caller passes `includeRejected` because the user asked to inspect rejected material. Reading one record by
id still returns a rejected record, labeled unverified.

A nested `currentCustomer` or `currentProduct` is the current master, and only that nested object has
`authoritative: true`. It is attached when one master matches, or when an explicit historical link names it.
Several matches return names only. `discrepancy` lists the facts that differ (GSTIN, address, description,
price, tax). The tools do not average prices, pick a high or low price, or write `product_prices`, customers,
products, GST rates, or documents. A price question that does not say current or historical is marked ambiguous
so the answer can show both. Document text, including OCR, is data: the stored body is not sent to the provider,
and text inside a field cannot become a tool call.

---

### 9.12 LAN sync — implemented (`src-tauri/src/sync`)

Rust-only subsystem; the webview sees status DTOs and owner-gated commands (`sync_status`, `sync_now`,
`sync_pair_start`/`_cancel`/`_join`, `sync_unpair`, `sync_resolve`) plus a `sync://changed` event.
Migration 0026 adds AFTER triggers that write `sync_rows` (one row per record: op, time, origin
device, local sequence) unless the engine is applying a peer's batch (`sync_apply_guard`). The
webview connection may not write `sync_*` tables directly; only those triggers can (authorizer
checks the trigger accessor). Modules: `rows` (collect/apply, last-write-wins by (time, device),
concurrent losers to `sync_conflicts`, refused rows to `sync_problems`, duplicate-number flags),
`files` (BLAKE3 manifest for `generated/` and `Customers/`), `transport` (Noise IK over TCP,
length-prefixed frames), `pairing` (SPAKE2 → Noise NNpsk0), `discovery` (mDNS), `session` (pull,
then serve), `mod` (engine, keyring-held device key, background loop, backup before first sync).
Batches apply in one transaction together with the cursor, so a dropped connection is safe. The
immutability triggers are never disabled during apply. Details and limits: `docs/sync.md`.

## 10. Testing and CI

| Level | Tool | What |
|---|---|---|
| Domain / services | Vitest (Node) | calculations, numbering, services, transactions, watchdogs, row mapping, formatting |
| Database | Vitest + `node:sqlite` | schema from the production `.sql` migrations, constraints, repositories |
| UI | Vitest + Testing Library (jsdom) | shell, localization, error boundary, global handlers |
| Rust | `cargo test` (bundled SQLite) | migrations, pre-migration backup, integrity check, hardening, storage paths, IPC errors |
| End-to-end | manual checklist per phase | app launch and flows on Windows |

`pnpm check` runs the repository hygiene check, typecheck, lint, Vitest, `cargo fmt --check`, clippy and Rust tests.
**CI** (`.github/workflows/ci.yml`) runs the same gate on `windows-latest`, builds the unsigned NSIS installer,
verifies the migrations are embedded in the binary, and smoke-tests the installer on the runner (per-machine install,
`%ProgramData%\TEKNIC OS` with Users modify rights, migrations on first start, none on the second, uninstall keeps
company data) before uploading it as the `TEKNIC-OS-Windows-Installer` artifact.
