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

- Node.js ≥ 22.13 (developed on 24) and pnpm ≥ 10
- Rust (stable) — `rustup` from <https://rustup.rs>
- Windows: Microsoft C++ Build Tools and WebView2 (preinstalled on Windows 10/11).
  See <https://v2.tauri.app/start/prerequisites/>.

## Commands

| Command | What it does |
|---|---|
| `pnpm install` | Install frontend dependencies |
| `pnpm app:dev` | Run the desktop app with hot reload |
| `pnpm app:build` | Build the Windows installer (run on Windows) → `src-tauri/target/release/bundle/nsis/` |
| `pnpm test` | TypeScript tests (Vitest; database tests use real SQLite via `node:sqlite`) |
| `pnpm test:rust` | Rust host tests |
| `pnpm check` | Typecheck + lint + all tests — must pass before every commit |

`pnpm dev` alone starts only the web UI in a browser; it will show a "must be opened from the desktop
application" screen because there is no database outside the desktop host.

## Where data lives

Default data root: `%LOCALAPPDATA%\com.teknic.os\` on Windows (`~/Library/Application Support/com.teknic.os/` on
macOS). Folders: `data/` (SQLite), `documents/`, `originals/`, `generated/`, `backups/`. Logs:
`%LOCALAPPDATA%\com.teknic.os\logs\`.

Override the data root (absolute path) with either:

- environment variable `TEKNIC_OS_DATA_ROOT`, or
- `bootstrap.json` in the app config folder (`%APPDATA%\com.teknic.os\bootstrap.json`):
  `{ "dataRoot": "D:\\TEKNIC OS" }`

An invalid `bootstrap.json` stops the app with an explanation rather than silently opening an empty database.
Do not place the data root in a OneDrive/Dropbox-synced folder — sync tools can corrupt a live SQLite database.

## Project layout

```
src/            React + TypeScript application (domain, services, UI) — see ARCHITECTURE.md §4
src-tauri/      Rust desktop host (SQLite connection, filesystem, logging)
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
| `rusqlite` (`bundled`) | SQLite with a known, bundled version — no system SQLite dependency on Windows |
| `serde`, `serde_json` | IPC serialization |
| `thiserror`, `log` | Error types and logging |
| dev: `tempfile` | Isolated folders in Rust tests |

Tauri npm packages and Rust crates must share the same major.minor version (`tauri` 2.11 ↔ `@tauri-apps/api`
2.11). `Cargo.lock` pins the whole Tauri 2.11 crate family (`tauri-runtime*` 2.11.1, `tauri-build`/`-macros`/
`-codegen`/`-plugin` 2.6.3, `tauri-utils` 2.9.3) because newer 2.12-era crates are not compatible with tauri 2.11.
Upgrade npm and Rust Tauri packages together, deliberately, in one change. TypeScript is pinned to 6.0 until
`typescript-eslint` supports 7.

## Rules of the road

- The AI never calculates money or writes to the database directly — see ARCHITECTURE.md §1.
- Never commit secrets, `.env`, databases, logs or customer documents.
- Schema changes only through new migrations (DATABASE.md §4).
- No user-facing strings in components — add translation keys in `src/i18n/locales/en.ts` and `mr.ts`.
