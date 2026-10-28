# TEKNIC OS

Teknic's local business operating system: customer & machine master data, Quotations / Proforma Invoices /
Tax Invoices, a document vault of historical documents, and an AI Copilot that understands English and Marathi.
Runs on an ordinary Windows PC, offline-first.

| Document | Purpose |
|---|---|
| [PRODUCT_SPEC.md](PRODUCT_SPEC.md) | What we are building and the business rules |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How it is built: layers, boundaries, key decisions |
| [DATABASE.md](DATABASE.md) | Schema conventions, migration rules, current & planned schema |
| [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) | Phased roadmap and status |

## Prerequisites

- Node.js 24 (`package.json` → `engines.node`; the test driver uses `node:sqlite`) and pnpm 11 (`packageManager`)
- Rust (stable) — `rustup` from <https://rustup.rs>
- Windows: Microsoft C++ Build Tools and WebView2 (preinstalled on Windows 10/11).
  See <https://v2.tauri.app/start/prerequisites/>.

## Commands

| Command | What it does |
|---|---|
| `pnpm install` | Install frontend dependencies |
| `pnpm app:dev` | Run the desktop app with hot reload |
| `pnpm app:build` | Build the Windows installer (run on Windows) → `src-tauri/target/release/bundle/nsis/`. On macOS `pnpm tauri build` produces `TEKNIC OS.app` and an unsigned `.dmg` in `src-tauri/target/release/bundle/dmg/` (CI uploads it as `TEKNIC-OS-macOS-dmg`). |
| `pnpm test` | TypeScript tests (Vitest; database tests use real SQLite via `node:sqlite`) |
| `pnpm test:rust` | Rust host tests |
| `pnpm lint:rust` / `pnpm fmt:rust` | Clippy (warnings are errors) / rustfmt check |
| `pnpm check:hygiene` | Fails if the repo tracks secrets, databases, documents, or real-looking GSTINs, PANs, IFSC codes, emails or phone numbers |
| `pnpm check` | Hygiene + typecheck + type-aware lint + Vitest + rustfmt + clippy + Rust tests — must pass before every commit |

## Windows installer (GitHub Actions)

The **Windows CI and installer** workflow (`.github/workflows/ci.yml`) runs on `windows-latest` for every push to
`main`, every pull request, and on demand (Actions → Windows CI and installer → Run workflow). It needs no secrets.
It runs the full `pnpm check` gate, builds the NSIS installer with `pnpm tauri build --bundles nsis`, checks that
every SQL migration is embedded in the binary, then installs the installer on the runner: it verifies the shared
`%ProgramData%\TEKNIC OS` folder and its Users modify rights, starts the app twice (migrations on the first start,
none on the second) and uninstalls it, checking that company data survives. Only then is the installer uploaded as
the artifact **`TEKNIC-OS-Windows-Installer`** (kept 30 days). The run summary lists each check, the Tauri version,
the installer file name and its SHA-256.

To install on the office PC: open the latest green run of the workflow on `main`, download
`TEKNIC-OS-Windows-Installer` from **Artifacts** (a zip containing `TEKNIC OS_<version>_x64-setup.exe`), extract it
and run the installer as an administrator. The installer is unsigned, so Windows SmartScreen shows "Windows protected
your PC": choose **More info → Run anyway**.

`pnpm dev` alone starts only the web UI in a browser; it will show a "must be opened from the desktop
application" screen because there is no database outside the desktop host.

## Where data lives

Company data is shared by every Windows user of the PC (see ARCHITECTURE.md §7).

- Default data root: `%ProgramData%\TEKNIC OS\` on Windows (`~/Library/Application Support/com.teknic.os/` on macOS; older data in `/Users/Shared/TEKNIC OS/` is adopted automatically; if both folders hold data, TEKNIC OS lists both and asks you to move one aside). Startup errors about the database show the database file's path on screen and in the log.
  Folders: `data/` (SQLite), `documents/`, `originals/`, `generated/`, `backups/` (incl. `backups/pre-migration/`).
- The per-machine installer creates that folder and gives the local Users group modify rights.
- Logs are per Windows user: `%LOCALAPPDATA%\com.teknic.os\logs\`.

Relocate the data root (absolute path, local disk) with one of:

- Settings → *Move company data* (owner only). TEKNIC OS copies and verifies everything, switches, and restarts. The old folder is kept; delete it yourself once you are satisfied.
- environment variable `TEKNIC_OS_DATA_ROOT` (development/tests), or
- `%ProgramData%\TEKNIC OS\bootstrap.json`: `{ "dataRoot": "D:\\TEKNIC OS" }` (applies to every user).

An invalid `bootstrap.json` stops the app with an explanation rather than silently opening an empty database.
Do not place the data root on a network share or in a OneDrive/Dropbox-synced folder — SQLite WAL needs a local disk
and sync tools can corrupt a live database. Use those locations for backups only.

## Sign-in

The first launch with no users asks for an owner name, username and password. After that, the office screens stay behind a local sign-in. There is no cloud account. The owner can add staff from Users. Staff can prepare documents and review historical evidence. Staff cannot change the company profile, approved prices, document numbers, users, backups, or a finalized document. The signed-in name is shown in the top bar. Sign out returns to the sign-in screen. The sign-in screen has the English/Marathi switch.

A restart asks for the password again unless *Keep me signed in on this computer* was ticked (off by default; the token is in the Windows credential store for that Windows user, and sign-out or a password change ends it). Anyone can change their own password from Users → My account. When the owner is created, TEKNIC OS shows a recovery key once: write it down. It resets a forgotten owner password from *Forgot password?*. Staff who forget their password ask the owner to set a new one. There is no e-mail or cloud reset.

## Deleting records

Draft documents can be deleted from the editor. Finalized and cancelled documents are never deleted: the owner can move one to Trash, which hides it from the documents list, and restore it later. A customer that no document or historical record uses can be deleted for good after a confirmation. A customer that is used can be moved to Trash or deactivated instead. Trash is under Records → Trash and is owner-only. A document in Trash gives its number back and shows XXX; restoring it asks the owner for a number. A draft can be given its own number (1–8 letters or digits, for example `12` or `012A`); left blank, it gets the highest number + 1. `012A` is a new, independent document. A number already used is allowed, but the app warns and links to the other document; for a tax invoice the warning is stronger, because GST invoice numbers should be unique and consecutive. A revision may change the customer; its PDF then moves to the new customer's folder. An unused customer that has been in Trash for 30 days is deleted permanently by an automatic clean-up that runs after the owner signs in and then every hour; issued documents are never deleted, only leftover PDF files are removed.

## Backup and restore

Backup & Restore (the Backup screen) writes a folder you choose:

`TEKNIC-OS-BACKUP-<time>/` with `manifest.json`, `database/teknic.db`, and the files under `generated/`, `originals/` and `documents/`.

That folder is the company data. It is not the installed program, and it is not encrypted. Put it on another disk or a USB drive and keep that drive safe. Do not put the backup inside the live data folder.

What is included: the database (company, customers, machines, prices, documents, numbers, users, audit, historical evidence and links) and PDFs TEKNIC OS generated. User rows include an Argon2id password hash so a restored copy can sign in. The manifest does not contain that hash or the password. What is not included: the original historical files that still sit in the folders they were imported from (the backup records their path and checksum), logs, older backups, and the AI provider key. Backup and restore are owner actions.

To restore: open the backup folder on the Backup screen, check it, confirm that it replaces the company data on this computer, then replace. TEKNIC OS first saves the current data under `backups/pre-restore/`. A newer backup is refused. A damaged backup is refused. If the restore fails, the safety copy is put back. After a successful restore the window reloads and work continues, including the next document number.

## LAN sync

Paired TEKNIC OS computers on the same network (Windows and Mac) keep each other up to date in the
background: documents and their PDFs, customers, machines, settings, users and roles. Pair them on
**System → Sync** with a 6-digit code shown on one computer and typed on the other. Sessions and AI
keys stay on each computer. Conflicts are never merged silently. See `docs/sync.md`.

## Project layout

```
src/            React + TypeScript application (domain, services, UI) — see ARCHITECTURE.md §4
src-tauri/      Rust desktop host (SQLite connection + hardening, migrations, filesystem, logging, Typst PDF)
  migrations/   Plain SQL schema migrations, applied at startup before the window opens
```

## Dependencies

Every dependency must earn its place.

| Package | Why |
|---|---|
| `react`, `react-dom` | UI |
| `react-router` | Navigation between modules; deep links to documents |
| `@tauri-apps/api`, `@tauri-apps/plugin-log` | Desktop IPC; frontend logs into the application log file |
| `zod` | Validation at every boundary (settings, IPC, later AI commands and forms) |
| `i18next`, `react-i18next` | English/Marathi localization with interpolation and typed keys |
| `lucide-react` | Consistent, tree-shaken icon set |
| `tailwindcss`, `@tailwindcss/vite` | Styling with design tokens |
| dev: `typescript`, `vite`, `vitest`, `jsdom`, `@testing-library/*`, `eslint`, `typescript-eslint` | Build, type safety, tests, lint |

| Crate | Why |
|---|---|
| `tauri`, `tauri-build`, `tauri-plugin-log` | Desktop shell and rotating log files |
| `rusqlite` (`bundled`, `backup`, `hooks`, `limits`) | SQLite with a known, bundled version; online backup API (pre-migration backups and operator backups); authorizer and limits (webview connection hardening) |
| `sha2` 0.10.9 | SHA-256 of backup files. An integrity hash, not encryption |
| `argon2` 0.5 | Argon2id password hashes for local users. The hash is stored in SQLite, not shown to the page |
| `serde`, `serde_json` | IPC serialization |
| `thiserror`, `log` | Error types and logging |
| `typst`, `typst-pdf`, `typst-layout` 0.15.1 | Deterministic document PDFs inside the app, with no system fonts and no clock |
| `base64` | Decode the logo stored on the finalized issuer snapshot into the PDF |
| `ureq` | One blocking HTTPS call from the Rust host to the configured AI provider. The API key stays in this process |
| `keyring` | OS credential store for the AI provider key (`com.teknic.os` / `ai-provider`). The webview never receives it |
| `windows` 0.62 (Windows target only) | Local OCR through `Windows.Media.Ocr` and `Windows.Data.Pdf`. Offline, no Python, no cloud. Not linked on macOS |
| `objc2-vision` 0.3 and objc2 family (macOS target only) | Local OCR through Apple Vision and CoreGraphics PDF rendering, in the same isolated OCR worker. See `docs/THIRD_PARTY.md` |
| `mdns-sd` 0.21 | Find other TEKNIC OS computers on the local network (mDNS), pure Rust |
| `snow` 0.10 | Noise protocol encryption between paired computers |
| `spake2` 0.4 | Turn the 6-digit pairing code into a strong key (PAKE) |
| `blake3` 1.8 | Content hashes of synced files |
| dev: `tempfile` | Isolated folders in Rust tests |

Tauri npm packages and Rust crates must share the same major.minor version (`tauri` 2.11 ↔ `@tauri-apps/api`
2.11). `Cargo.lock` pins the whole Tauri 2.11 crate family (`tauri-runtime*` 2.11.1, `tauri-build`/`-macros`/
`-codegen`/`-plugin` 2.6.3, `tauri-utils` 2.9.3) because newer 2.12-era crates are not compatible with tauri 2.11.
Upgrade npm and Rust Tauri packages together, deliberately, in one change. TypeScript is pinned to 6.0 until
`typescript-eslint` supports 7.

## Rules of the road

- The AI never calculates money or writes to the database directly — see ARCHITECTURE.md §1.
- Never commit secrets, `.env`, databases, logs or customer documents.
- Schema changes only through new migration files in `src-tauri/migrations/` (DATABASE.md §4).
- Transactions only in application services; no slow work inside them (ARCHITECTURE.md §5.2).
- Format numbers, money and dates only through `src/core/format` / `useFormat()`.
- Test data is synthetic. Never commit real customer or company financial data.
- No user-facing strings in components — add translation keys in `src/i18n/locales/en.ts` and `mr.ts`.
