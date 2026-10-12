# TEKNIC OS — Development Plan

Each phase ends with: **implement → test → run → verify → document**. We do not start a phase on a broken foundation.
`pnpm check` must be green at the end of every phase.

## Roadmap

| Phase | Goal | Exit criteria | Status |
|---|---|---|---|
| 0 | Architecture + repository setup | Docs; Tauri + React + strict TS; SQLite bridge; migration runner; i18n; shell UI; tests green; app launches | ✅ Done |
| 0.1 | Foundation corrections (B1–B10) | SQLite hardening; Rust-owned SQL migrations with integrity check + pre-migration backup; unit-of-work transactions with watchdogs; row mapping; type-aware lint; error boundary; central formatting; shared data root; Windows CI | ✅ Done locally — Windows CI run pending first push |
| 1 | Business core, first document workflow | Company profile first, then customers, products, calculation, quotation, PDF | ✅ Company, customers, products, calculation, documents and PDF done locally. Local owner and staff accounts are in place (schema 8) |
| 2 | Customer / product master | CRUD with validation; aliases; approved prices with history; name resolution service with ambiguity reporting; paginated lists | |
| 3 | Calculation engine | Money (paise), rounding, GST regimes, advances/balance; synthetic reference fixture passes | ✅ Done locally — `src/core/money`, HSN summary, amount in words |
| 4 | Quotation | Document core (documents → versions → lines), document types as data, workflow, FY numbering with continuation, draft editor, finalize protection | ✅ Done locally with phases 5–7 as one document model (`0005_documents.sql`) |
| 5 | Proforma Invoice | Advances, conversion Quotation → PI, relationships | ✅ Done locally — advances, Quotation → PI, partial quantities |
| 6 | Tax Invoice | Conversion PI → Invoice, correction workflow, place of supply | ✅ Done locally — PI → invoice, cancel (a correction is a new document), place of supply |
| 7 | PDF template engine | Engine chosen by the Typst vs WebView2 proof of concept; bundled Devanagari fonts; reference PI layout reproduced; preview = PDF; generated files stored in vault | ✅ Done locally — embedded Typst, bundled Noto fonts, files under `generated/` |
| 8 | Document Vault + historical evidence | Folder scan, hashing, dedupe, text extraction, OCR adapter, classification, evidence model with field confidence, explicit approval, review UI | ✅ Done locally — migration 6, import center, review. Local Windows OCR is a text adapter. Structured extraction is deterministic (label, next line, spacing, validators) and does not call a model. Field review (migration 7) accepts, corrects or rejects one field at a time and does not verify the others. Links to customers and machines are explicit. Evidence never updates masters |
| 9 | Search | Tokenizer chosen by trigram prototype + Marathi search tests; exact / keyword / structured filters; source-linked results | ✅ Historical search done locally — character trigrams, no FTS. Broader app search is still open |
| 10 | AI Copilot | Provider calls in the Rust host (keys never in the webview), command schema, resolver, confirmations, live preview, cited answers, graceful offline | ✅ Foundation plus read-only historical tools. Verified evidence is preferred; rejected evidence is excluded unless asked; current masters are shown beside observations and are not updated. Document text stays data |
| 11 | English / Marathi completion | Full UI coverage, Marathi/mixed command tests, document language options | |
| 12 | Backup + audit viewer + polish | Backups of DB + PDFs + metadata with integrity and restore verification, second location (USB/network), retention & status, audit viewer, performance pass | ✅ Backup and restore, and local users with audit identity (schema 8). Owner and staff, Argon2id, session held in Rust, permissions on the service and on the database connection. Copilot uses that same session. Usability pass (schema 9): EN/MR on the sign-in screen, keep-signed-in, local password change, owner recovery key, owner reset of staff passwords, Teknic AI key stored in the real OS credential store with an owner-only status panel, display name as the document header, registered/plant issuer address per document, Marathi logo, duplicate-customer warning, owner-only verified data-folder move, document presentation foundation (designer connection point in `presentation.ts`). Document identity (schema 11): optional legal-name line, separate default terms per document type, configurable "For" name and signatory. Document appearance (schema 12): English/Marathi/both logos with adjustable size, one document text-size setting, company-wide and per-draft bank-details visibility, customer folders (`Customers/<Name> - <ID>/` with a folder per document type) that receive a verified copy of every generated PDF, and a per-customer document register. Trash file cleanup (schema 12, no migration): totals right-aligned on the Amount column at every text size; Trash removes the record's own TEKNIC OS PDFs from `generated/` and the customer folder (host-checked, exact failure report, retry), restore regenerates them. Terms as a QR code (schema 13): company default and per-draft choice between the full terms page and a QR at the bottom right of the last page; the QR holds the document's own terms sealed at finalization with a SHA-256, never a link; terms over 1,272 bytes are refused for QR, never cut. Post-testing fixes (schema 10): terms and conditions on their own page after the signature, issuer address joined into one line with phones and e-mail below, two optional company phones, customer deletion when unused, owner-only Trash for customers and issued documents with restore. The audit viewer, scheduler, retention cleaner and document designer are still not built |

i18n infrastructure exists from Phase 0; every phase ships its strings in both languages. Phase 11 is completion and
review, not a retrofit.

## Phase 0 — delivered

- Documentation: `ARCHITECTURE.md`, `PRODUCT_SPEC.md`, `DATABASE.md`, this plan, `README.md`.
- Tooling: pnpm, Vite, React 19, TypeScript (strict + `noUncheckedIndexedAccess`), Tailwind 4, ESLint, Vitest.
- Tauri 2 host with a thin Rust platform layer:
  - single `rusqlite` connection (bundled SQLite, WAL, FK on, synchronous FULL),
  - `db_select`, `db_execute`, `db_execute_script`, `db_reset_session`, `app_paths` commands,
  - app folder layout (`data/`, `documents/`, `originals/`, `generated/`, `backups/`) with configurable root,
  - file logging via `tauri-plugin-log`.
- `SqlDatabase` abstraction with serialized access and real transactions; Tauri driver and `node:sqlite` test driver.
- Migration runner (ordered, checksummed, transactional, downgrade-safe) + migration `0001_app_settings`.
- Typed settings registry (zod) + settings service; UI language persisted in SQLite.
- `AppError` with human-readable, localizable messages; SQLite error mapping.
- i18n: typed English + Marathi resources, compile-time and runtime parity.
- Professional shell: sidebar navigation for all V1 areas, top bar, status bar, dashboard with real empty states,
  settings page (language, storage locations, schema version), fatal startup screen.
- Verification: 60 Vitest tests + 15 Rust tests green; app launched via `pnpm app:dev` (macOS), created the folder
  layout, applied migration 1 to a WAL database, persisted the language choice, and was idempotent on relaunch.
- Superseded in part by the foundation corrections below (migrations moved to Rust, `db_execute_script` and
  `app_paths` replaced by `startup_status`).

## Foundation corrections (B1–B10) — delivered

Accepted architecture review decisions are recorded in `ARCHITECTURE.md` (§5, §7, §9) and `DATABASE.md`.

| Item | What changed |
|---|---|
| B1 SQLite hardening | Defensive mode, `trusted_schema` off, DQS off; webview connection with `LIMIT_ATTACHED=0` and an allow-list authorizer (no DDL, `ATTACH`, `VACUUM [INTO]`, pragma writes, extensions); one statement per call. Rust tests. |
| B2 Migrations in Rust | Plain `.sql` files in `src-tauri/migrations/`, applied in `setup` before the window exists; integrity check + verified online backup to `backups/pre-migration/` before migrating an existing DB; FK check per migration; refuses newer/foreign/edited schemas. TS runner and `db_execute_script` removed. |
| B3 Units of work | Services own `transaction(fn, { label })` and pass `tx` down; FIFO connection lock with lock-wait watchdog (`DB_LOCK_TIMEOUT`) instead of silent self-deadlock. |
| B4 No slow work in transactions | Documented rule; transaction time limit rolls back (`DB_TRANSACTION_TIMEOUT`); slow-transaction warning; ESLint keeps platform/UI imports out of data/domain code. |
| B5 Type-aware lint | `strictTypeChecked` with `projectService`; `no-floating-promises`, `no-misused-promises`, `switch-exhaustiveness-check`. |
| B6 Error handling | `ErrorBoundary` per screen and for the app (localized recovery screen, logged); global `error`/`unhandledrejection` logging. |
| B7 Row mapping | `select` returns untyped `Row[]`; `selectRows`/`selectOptional` + zod row schemas with `column.*` helpers. |
| B8 Synthetic data | Real customer and financial values removed from source, docs and history (initial commit rewritten locally). |
| B9 Formatting | `core/format` + `useFormat()`: money from paise, quantities, rates, numbers, dates; Western digits in Marathi; Indian grouping; IST; ESLint bans direct `Intl`. |
| B10 Windows CI | `.github/workflows/ci.yml` on `windows-latest`: hygiene, typecheck, lint, Vitest, rustfmt, clippy, cargo test, NSIS build, embedded-migration check, install smoke test, `TEKNIC-OS-Windows-Installer` artifact. |
| Storage (decision 1) | Default data root `%ProgramData%\TEKNIC OS` shared by all Windows users; machine-wide `bootstrap.json`; per-machine installer grants Users modify rights. |

**Gate before Phase 1:** push, get the Windows CI job green, then install the NSIS artifact on the office PC and run
the manual checklist (two Windows users see the same data; language persists; relaunch is idempotent).

## Phase 1 — in progress

Company profile, the customer master, the machine/product master, the calculation engine, and the document
system are in place. Customers use migration `0003_customers`. Products use migration `0004_products`.
Documents use migration `0005_documents`: one model for Quotation, Proforma Invoice and Tax Invoice
(`DATABASE.md` §6.5, `ARCHITECTURE.md` §9.2–9.3, §9.7). A draft is edited in place and has no number.
Finalizing captures the issuer and customer again, runs `calculateDocument()`, and allocates the fiscal-year
number in the same transaction. Lifecycle is `DRAFT` → `FINALIZED` → `CANCELLED`. A finalized document is not
edited; cancelling it keeps the number. Quotation → PI → Tax Invoice copies lines and allows a partial quantity.
PDFs are rendered by embedded Typst from the stored finalized version only, after that transaction commits, into
`generated/`. Still to do before this phase is finished: users and the Owner/Staff permission map. No company,
customer or product data is seeded.

The PDF engine is Typst (decision 14), not a WebView2 print spike. The trigram tokenizer spike remains before
Phase 9.

## Reference fixture (for Phase 3+)

Synthetic document *SYN-PI-0001 — Sample Customer — NC Cutter*. The values are invented; they keep the arithmetic
shape of the real reference document (one inter-state line, IGST 18%, zero round-off, two dated advances, balance).

| Field | Value |
|---|---|
| Line | HSN 0000 · GST 18% · Qty 1 No · Rate 8,50,000.00 |
| Taxable | 8,50,000.00 → `85000000` paise |
| IGST 18% | 1,53,000.00 → `15300000` |
| Round-off | 0.00 |
| Grand total | 10,03,000.00 → `100300000` |
| Advance 1 (01-04-2030) | 1,50,000.00 |
| Advance 2 (05-04-2030) | 2,50,000.00 |
| Total advance | 4,00,000.00 → `40000000` |
| Balance | 6,03,000.00 → `60300000` |
| In words | "Ten Lakh Three Thousand Only" |
| Tax in words | "One Lakh Fifty-Three Thousand Only" |

## Working agreements

- Small, reviewable changes; tests alongside code; docs updated in the same change.
- New dependencies need a one-line justification in the PR/commit and in `README.md` → *Dependencies*.
- Never commit secrets, `.env`, databases, or customer documents.
- Windows is the target platform; development may happen on macOS. Every phase is verified on Windows before release.
