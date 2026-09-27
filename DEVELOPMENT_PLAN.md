# TEKNIC OS — Development Plan

Each phase ends with: **implement → test → run → verify → document**. We do not start a phase on a broken foundation.
`pnpm check` must be green at the end of every phase.

## Roadmap

| Phase | Goal | Exit criteria | Status |
|---|---|---|---|
| 0 | Architecture + repository setup | Docs; Tauri + React + strict TS; SQLite bridge; migration runner; i18n; shell UI; tests green; app launches | ✅ Done |
| 1 | Database + company settings | Company/users/roles/audit migrations; pre-migration backup; company profile screen (letterhead, bank, terms); audit writer; ULIDs | ⏳ Next |
| 2 | Customer / product master | CRUD with validation; aliases; approved prices with history; name resolution service with ambiguity reporting; paginated lists | |
| 3 | Calculation engine | Money (paise), rounding, GST regimes, charges, advances/balance, HSN tax summary, amount in words (Indian system); synthetic reference fixture passes | |
| 4 | Quotation | Shared document core, workflow state machine, numbering, draft editor, finalize protection | |
| 5 | Proforma Invoice | Advances, conversion Quotation → PI, relationships | |
| 6 | Tax Invoice | Conversion PI → Invoice, correction workflow, place of supply | |
| 7 | PDF template engine | Reusable template sections; reference PI layout reproduced; preview = PDF; generated files stored in vault | |
| 8 | Document Vault + historical import | Folder scan, hashing, dedupe, text extraction, OCR adapter, classification, field confidence, review UI | |
| 9 | Search | Exact / FTS5 / structured filters; source-linked results; semantic interface | |
| 10 | AI Copilot | AIProvider abstraction, command schema, resolver, confirmations, live preview, cited answers, graceful offline | |
| 11 | English / Marathi completion | Full UI coverage, Marathi/mixed command tests, document language options | |
| 12 | Backup + audit viewer + polish | Scheduled backups with retention & status, audit viewer, Windows installer, performance pass | |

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
- **Not yet verified on Windows** — first Windows run and `pnpm app:build` (NSIS installer) are the opening task of
  Phase 1.

## Phase 1 — plan (awaiting go-ahead)

1. ULID generator in `core/ids` (dependency-free, tested).
2. Migrations `0002_company` (`companies`, `company_addresses`, `company_settings`), `0003_users_roles`
   (single default local user, roles, permissions), `0004_audit_logs` (append-only via triggers).
3. `backup_database_to` Rust command using `VACUUM INTO`; runner calls it before applying pending migrations on a
   non-empty DB.
4. Audit service (`audit.record(action, entity, old, new)`) used by settings and company services.
5. Company profile service + screen: legal name, GSTIN (validated format + checksum), UDYAM, state, addresses,
   phones, emails, bank details, default terms, declaration, notes, jurisdiction, logo.
6. First-run setup: if no company exists, the app opens the company profile screen (no hard-coded company data).
7. Tests: migrations from empty, trigger immutability of audit, GSTIN validation, company service, pre-migration backup.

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
