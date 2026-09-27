# TEKNIC OS — Architecture

Status: **Phase 0 (foundation)**. This document describes the target architecture and marks what exists today.
Keep it synchronized with the code; if they disagree, the code is wrong or this document is stale — fix one.

---

## 1. Guiding principles

1. **The AI is never the source of truth.** It converts language into a *structured command*. Validated
   commands are executed by business services against authoritative data. Money is computed only by the
   calculation engine.
2. **Local-first.** Everything except the AI provider works offline on one Windows PC. SQLite is the system of record.
3. **Modular monolith.** One process, one database, clear module boundaries. No microservices, no Docker, no servers.
4. **Master data ≠ historical data.** Approved current values (prices, tax rates, customer details) live in master
   tables. Values found in past documents are *evidence*, stored separately, never promoted automatically.
5. **Finalized financial documents are immutable.** Changes require a revision or an explicit correction workflow.
6. **Every change is explainable.** Migrations for schema, audit log for business actions, logs for technical detail.
7. **Simple UX over visible complexity.** Enterprise quality comes from integrity, validation and tests — not from
   infrastructure.

---

## 2. Runtime topology

```
┌──────────────────────────── Windows PC ────────────────────────────┐
│  TEKNIC OS.exe (Tauri 2)                                            │
│                                                                    │
│  ┌──────────── WebView2 (React + TypeScript) ──────────────┐       │
│  │  UI (app/, components/, modules/*/ui)                   │       │
│  │     │ uses                                               │       │
│  │  Application services (modules/*/application)           │       │
│  │     │ uses                                               │       │
│  │  Domain (modules/*/domain, core/money, core/tax …)      │       │
│  │  Repositories (modules/*/data) ── SqlDatabase interface │       │
│  └──────────────────────────────┬───────────────────────────┘       │
│                                 │ Tauri IPC (invoke)                │
│  ┌──────────────── Rust host (src-tauri) ──────────────────┐       │
│  │  commands/  db_* · app_paths · (later) pdf, backup, fs  │       │
│  │  database/  single rusqlite connection (WAL, FK on)     │       │
│  │  filesystem/ path resolution & folder layout            │       │
│  └──────────────────────────────┬───────────────────────────┘       │
│                                 │                                   │
│   %LOCALAPPDATA%\com.teknic.os\  data\teknic.db  documents\ …       │
└────────────────────────────────────────────────────────────────────┘
                     (optional, later) ──► AI provider over HTTPS
```

### Why business logic lives in TypeScript (not Rust)

- One language for domain, services, UI and tests keeps the project maintainable by a small team for years.
- Domain code is pure TypeScript with no React/Tauri imports, so it runs unchanged in Vitest (Node) and in the app.
- Rust is kept as a **thin, stable platform layer**: SQLite connection, filesystem, PDF rendering, backups, and
  anything that needs OS access. It contains no business rules.

This separation is also what makes a future sync/server layer possible: domain + services can run in Node against a
different `SqlDatabase` implementation without rewriting business logic.

### Why our own SQLite commands instead of `tauri-plugin-sql`

`tauri-plugin-sql` uses a connection pool, so `BEGIN … COMMIT` issued over IPC can land on different connections —
unsafe for financial writes (document numbering, document + items). We instead expose a small set of Rust commands
backed by **one** `rusqlite` connection, and serialize all access on the TypeScript side (see §5). This gives real,
interactive transactions with ~150 lines of Rust.

---

## 3. Layers and dependency rules

```
ui  ──►  application  ──►  domain
              │
              └──►  data (repositories)  ──►  core/database (SqlDatabase)
```

| Layer | Location | May import | Must not import |
|---|---|---|---|
| Domain | `modules/*/domain`, `core/money`, `core/tax` | `zod`, other domain code | React, Tauri, repositories |
| Data | `modules/*/data` | domain, `core/database`, `core/errors` | React |
| Application | `modules/*/application` | domain, data interfaces, `core/*` | React components |
| UI | `app/`, `components/`, `modules/*/ui` | application services (via `useServices()`), i18n | SQL, `invoke()` |
| Platform | `core/platform` | `@tauri-apps/api` | — (only place that calls `invoke`) |

ESLint enforces two of these boundaries: `@tauri-apps/*` imports are allowed only in `core/platform`,
`core/database/tauri-driver.ts` and `core/logging`; `node:*` imports only in tests and the test driver.

Rules:

- **No business logic in React components.** Components call services and render results.
- **No `invoke()` outside `core/platform` and `core/database/tauri-driver.ts`.**
- **No SQL outside `modules/*/data` and `core/database/migrations`.**
- **No user-facing string literals in components** — use translation keys (§8).
- Services receive dependencies through constructors (`createServices()` in `app/services.ts` is the composition root).

---

## 4. Directory structure

Directories are created when they receive real code — empty placeholder folders are not committed.
Items marked *(planned)* are the intended homes for later phases.

```
src/
  app/                    Bootstrap, composition root (services.ts), router, context, navigation
    layout/               Shell: sidebar, top bar, status bar, language switch
    pages/                App-level pages (placeholder for modules not yet delivered)
  components/ui/          Generic presentational primitives (Button, Panel, PageHeader, EmptyState).
                          No business logic, no app/ imports.
  core/
    database/             SqlDatabase interface, transaction/serialization wrapper, drivers, migrations
    errors/               AppError + mapping of low-level failures to human-readable, localizable errors
    platform/             Tauri bridge (isTauri, app paths). The only module that knows about IPC.
    logging/              Logger facade (file log via tauri-plugin-log; console in tests)
    money/     (planned)  Paise-based Money type, rounding, Indian formatting, amount in words
    tax/       (planned)  GST rule abstraction (CGST+SGST / IGST), configurable rates
    events/    (planned)  In-process domain events (e.g. DocumentFinalized → audit, search index)
    permissions/(planned) Role/permission checks at financial authorization points
  modules/
    settings/             app_settings: typed, validated key/value settings (language today)
    dashboard/            Dashboard UI
    customers/ (planned)  Customer master, contacts, addresses, aliases, resolution
    products/  (planned)  Product master, aliases, approved prices, historical price evidence
    documents/ (planned)  Shared document core: lines, totals, workflow, numbering, relationships, versions
    quotations/, proforma/, invoices/ (planned)  Thin document-type configurations on top of documents/
    payments/  (planned)  Advances and payments, allocation to documents
    vault/     (planned)  Document Vault + Import Center (scan → classify → extract → review → approve → index)
    search/    (planned)  Hybrid search (exact, FTS5 keyword, structured filters, semantic later)
    ai/        (planned)  Copilot: AIProvider abstraction, command schema, resolver, conversation state
    audit/     (planned)  Audit log writer + viewer
  i18n/                   i18next setup, typed resources (en, mr)
  templates/ (planned)    HTML/CSS document templates built from reusable sections
  styles/                 Tailwind entry + design tokens
  test/                   Test setup and helpers (in-memory migrated database)

src-tauri/src/
  commands/               IPC command handlers (thin; delegate to modules below)
  database/               Connection lifecycle, pragmas, JSON⇄SQLite value conversion
  filesystem/             App folder layout and path resolution
  pdf/       (planned)    HTML → PDF rendering
  backup/    (planned)    Online SQLite backup (VACUUM INTO), retention, metadata export
  error.rs                Serializable error type returned to the frontend
```

### Module anatomy

Every business module follows the same shape (only the parts it needs):

```
modules/<name>/
  domain/        types, zod schemas, pure rules
  data/          repository (SQL) implementing an interface
  application/   service: use cases, validation, transactions, audit
  ui/            pages & components for this module
  index.ts       public surface of the module (other modules import only from here)
```

---

## 5. Database access

- `SqlDatabase` (`core/database/types.ts`) is the only database API the app uses:
  `select`, `execute`, `executeScript`, `transaction(fn)`.
- `createSqlDatabase(driver)` wraps a low-level `SqlDriver` and adds:
  - **Serialization**: an async mutex so only one operation reaches the connection at a time.
  - **Transactions**: `BEGIN IMMEDIATE` … `COMMIT`, `ROLLBACK` on any error. The mutex is held for the whole
    transaction, so no unrelated statement can interleave.
  - **Error normalization**: every failure becomes an `AppError` with a stable code and an i18n message key.
- Drivers:
  - `tauri-driver.ts` — `invoke('db_select' | 'db_execute' | 'db_execute_script')` to the Rust host.
  - `node-driver.ts` — `node:sqlite` for tests (same SQLite engine family, same pragmas, same error codes).
- Rust opens exactly one connection with `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`,
  `busy_timeout=5000`. On frontend start, `db_reset_session` rolls back any transaction left open by a crashed
  or reloaded webview.
- **Migrations** are TypeScript modules containing SQL, registered in order in `core/database/migrations/index.ts`
  and applied by `runMigrations()` at startup. See `DATABASE.md` for the rules.

Money is stored as **INTEGER paise**; quantities as **INTEGER milli-units**; rates as **INTEGER basis points**.
No floating point is used for any persisted financial value (see `DATABASE.md`).

---

## 6. Error handling

- `AppError { code, messageKey, params?, cause? }`. `code` is stable and loggable; `messageKey` is a translation key.
- Low-level errors (SQLite constraint, IPC failure) are mapped once, in `core/errors` / `core/database`.
  Services may re-map to domain-specific keys (e.g. unique `number` on invoices → `errors.invoice.numberExists`).
- The UI shows `t(error.messageKey)`. Technical details go to the log file, never to the user.
- Startup failures render a dedicated fatal screen with a human message and the log folder location.

---

## 7. Configuration & secrets

| Kind | Where | Examples |
|---|---|---|
| Bootstrap (before DB opens) | env `TEKNIC_OS_DATA_ROOT`, else `<app config dir>/bootstrap.json` `{ "dataRoot": "…" }`, else default | data root folder |
| Business settings | `app_settings` / `company_settings` tables, validated by zod | language, numbering rules, tax config, AI model name |
| Secrets | OS credential store (planned, Phase 10) — never the DB in plain text, never Git | AI API key |

Nothing company-specific (names, GSTIN, prices, bank details) is hard-coded in source. The Teknic PI appears only
as a **test fixture**.

---

## 8. Localization

- i18next + react-i18next. Resources are TypeScript objects: `i18n/locales/en.ts` defines the shape;
  `mr.ts` must satisfy the same type, so a missing Marathi key is a **compile error**. A test also checks parity
  and non-empty values at runtime.
- Keys are namespaced by area: `nav.*`, `dashboard.*`, `settings.*`, `errors.*`, `common.*`.
- UI language is a setting (`ui.language`), persisted in SQLite and applied globally.
- **Document language** (English / Marathi / bilingual) is a separate setting from UI language (Phase 7/11).
- Canonical business data (customer names, product descriptions) is stored once and never machine-translated
  destructively. Labels are translated; data is rendered as stored.
- Fonts: system stack with Devanagari coverage (`Segoe UI` + `Nirmala UI` on Windows) — no network fonts.

---

## 9. Planned subsystems (design notes, not yet built)

### 9.1 Calculation engine (Phase 3)
Pure functions over integer paise with `bigint` intermediates. Inputs: lines (qty, rate, discount), charges
(packing/forwarding, installation), tax regime, rounding rule, advances. Outputs: every derived value
(taxable, CGST/SGST/IGST, round-off, grand total, advance, balance, tax summary by HSN, amount in words).
The UI and PDF only *display* engine output. Reference fixture: synthetic SYN-PI-0001 (see `DEVELOPMENT_PLAN.md`).

### 9.2 Document core (Phases 4–6)
One `documents`-centric model shared by Quotation / PI / Invoice. A document type is configuration:
number series, allowed workflow transitions, template, which sections apply. Workflow is a state machine;
`FINALIZED` rows are write-protected in the service layer *and* by SQLite triggers. Revisions create a new
`document_versions` row; conversions (Quotation → PI → Invoice) create a new document and a
`document_relationships` edge.

### 9.3 Numbering (Phase 4)
`number_series` table (prefix, padding, next value, optional financial-year reset). Allocation happens inside the
document-finalization transaction with a single `UPDATE … RETURNING` statement plus a `UNIQUE(document_type, number)`
constraint as the last line of defence.

### 9.4 Templates & PDF (Phase 7)
React components render a document view-model into print-ready HTML/CSS (A4). The same components power the live
preview and the PDF. Rust renders the PDF from the HTML via the system WebView2 print pipeline
(to be spiked in Phase 7; fallback: headless Edge `--print-to-pdf`, which ships with every Windows 10/11 PC).

### 9.5 Vault & import (Phase 8)
Pipeline stages are resumable jobs persisted in SQLite: discover → hash (SHA-256) → dedupe → extract text →
(OCR adapter) → classify → extract fields with per-field confidence → human review → approve → index. Originals are
**never** moved, renamed or modified; the source path and hash are recorded. Heavy work runs off the UI thread
(Rust background task or web worker) and processes files incrementally.

### 9.6 Search (Phase 9)
SQLite FTS5 for keyword search, structured SQL filters, exact-number lookup. Semantic search is added behind a
`SemanticIndex` interface (local embeddings or provider embeddings) without changing callers.

### 9.7 AI Copilot (Phase 10)
```
text ─► AIProvider.parse() ─► CopilotCommand (zod-validated, discriminated union)
      ─► Resolver (customers/products via master data + aliases; ambiguity ⇒ question to user)
      ─► Application service (same services the manual UI uses)
      ─► Calculation engine ─► updated draft ─► live preview
```
`AIProvider` is an interface (OpenAI first; local models later). The model never sees authority it could abuse: it
returns commands; it cannot write the DB or produce totals. Historical answers cite source documents.
When AI is unavailable, the Copilot panel says so and every workflow remains available manually.

### 9.8 Future scalability hooks
- Stable, globally unique IDs (ULID text) for business entities — safe to merge across PCs later.
- `created_at` / `updated_at` / `created_by` on business rows; an append-only audit log.
- Services depend on `SqlDatabase`, not on Tauri — a server can host the same services.
- Users/roles tables exist from Phase 1 even though V1 has a single local user.

---

## 10. Testing strategy

| Level | Tool | What |
|---|---|---|
| Domain / services | Vitest (Node) | calculations, GST, rounding, numbering, resolution, command validation |
| Database | Vitest + `node:sqlite` | migrations from empty DB, constraints, repositories, transactions |
| UI | Vitest + Testing Library (jsdom) | shell renders, localization switching, critical flows |
| Rust | `cargo test` | value conversion, pragmas, path layout |
| End-to-end | manual checklist per phase (automated later if justified) | app launch, flows on Windows |

`pnpm check` runs typecheck, lint, Vitest and Rust tests.
