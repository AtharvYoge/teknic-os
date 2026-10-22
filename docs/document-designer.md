# Document Designer

Status: **Phase 0 done** (draft preview, permanent Trash deletion). The later phases (template designer, layout checks) are not started.

## Phase 0 scope

### A. Draft preview

- **Where:** a *Preview* button on every draft row in **Documents** (`src/modules/documents/ui/DocumentsPage.tsx`) and in the draft editor next to *Finalize* (`DocumentEditor.tsx`). Both open the viewer in `src/modules/documents/ui/DraftPreview.tsx`.
- **Viewer:** page thumbnails (when there are 2+ pages), zoom 50–200 %, previous/next page, EN/MR PDF-language switch, *Refresh preview*, *Back to edit*, *Finalize* (opens the normal finalize confirmation; it is disabled while the checklist has blocking items). It shows the provisional number ("nothing is reserved").
- **Service:** `documents.previewPdf(id, language)` → `src/modules/documents/application/draft-preview.ts`. It needs the `document.draft` permission.
- **Host:** `render_preview_pdf` / `preview_clear` (`src-tauri/src/commands/pdf.rs`, `src-tauri/src/pdf/preview.rs`). Previews go to `<system temp>/TEKNIC OS preview/`, never to `generated/` or a customer folder. The host refuses to write a preview without a watermark. The folder is cleared when the viewer closes and again when the app starts.
- **Watermark:** `document.typ` draws a diagonal blue `DRAFT PREVIEW` / `मसुदा पूर्वावलोकन` when the payload has `watermark`. A cancelled stamp takes priority. A Rust test checks that the preview has exactly the same text and positions as the issued PDF, apart from the watermark.
- **Checklist (read-only):** blocking items are the finalize validation errors (for example *no lines*, *customer state*, *issuer GSTIN*). Advisory items are *customer GSTIN missing on a Tax Invoice* and *line without HSN/SAC on a Tax Invoice*. Text overflow and leftover placeholders are **stubbed**: they always show as "not checked yet".

### B. Permanent Trash deletion

- **Where:** **Trash** page (`src/app/pages/TrashPage.tsx`). Each item has *Delete permanently* and a checkbox. The toolbar has a filter (everything / documents / customers), *Select all* (for the visible items), *Delete selected (n)* and *Empty trash*.
- **One routine:** every permanent deletion goes through `trash::purge` in `src-tauri/src/trash/mod.rs` (command `trash_purge`). The Owner-only check happens in Rust (`Database::write_as_owner`), so the webview cannot get around it.
- **Dialogs:** every dialog runs a dry run first, using the same code path with `dryRun: true`, which changes nothing.
  - The single-item dialog shows the item, its number, the customer, the PDF count and the size on disk.
  - Bulk and Empty trash show counts (documents, customers, PDFs, size) and list kept in-use customers. They need the typed word `DELETE`.
  - Every dialog has *Back up now*, which calls `backup_create` into the backups folder.
- **Database:**
  - Customers are deleted.
  - Documents become **tombstones** in the new table `trash_purged` (migration `0020_trash_purged.sql`). The document rows, versions, lines and audit history stay. No existing trigger is weakened.
  - A trigger refuses restoring a tombstoned document. A second trigger allows a document tombstone only for a document that is in Trash.
  - Tombstones are hidden from the Trash list.
- **Order of work:**
  1. All rows are written in one transaction, with audit rows per item (`trash.document_deleted_permanently` / `trash.customer_deleted_permanently`) and one summary row (`trash.purged`: ids, counts, kept-in-use, user id).
  2. Files are removed only **after commit**.
  3. A file that cannot be removed (for example locked) is written as `files_pending = 1` and audited as `trash.files_not_removed`. The next purge retries it and reports `retried` / `stillFailing`.
- **In-use customers** (documents or historical evidence refer to them) are refused. They are reported with the document numbers that refer to them.
- **Empty trash on an empty Trash** is a no-op: no host call and no audit row.
- Outside the desktop app (no host) the page says permanent deletion is unavailable.

## Decision log

1. **The preview is a finalize that is always rolled back.** `finalizeWithin` contains the exact finalize steps, so the preview uses the same snapshots, calculation and next number. The transaction is then rolled back, so no number is consumed or reserved, the status stays `DRAFT` and no audit row is kept. Because of this, financial calculations are not duplicated or changed. Tests check that the sequences, audit count, status and sealed-version count are unchanged, and that a later finalize gets exactly the provisional number.
2. **The provisional label is in the viewer, not on the PDF.** Putting it in the PDF would shift the layout. The PDF carries only the watermark, so the layout matches the issued document exactly (covered by the Rust parity test).
3. **Page images are rendered by Typst in Rust** (`typst-render`, PNG data URLs). The webview does not need a PDF viewer. To do this, `typst-render` moved from dev-dependencies to dependencies.
4. **Previews require a watermark in the host**, so a preview can never be mistaken for an issued PDF. They live only in the system temp folder.
5. **Documents are tombstoned, never deleted**, through the new migration 0020. Existing immutability triggers stay untouched. A released number (`XXX~<id>`) is resolved from the `document.number_released` audit row only to find the document's PDFs. The existing protection against reissued numbers still applies.
6. **The 30-day auto retention stays in TypeScript** (`src/app/trash-retention.ts`). It shares the file rules with the purge but not `purge()` itself. Merging the two is left for a later phase.
7. **Overflow and placeholder checks are stubbed** in Phase 0 and shown as "not checked yet".
8. **Installer impact of `typst-render`:** measured on macOS arm64 as a release build of `bcb8ab0` against Phase 0. The binary grows from 39,793,648 to 40,703,680 bytes (+909 KB, +2.3 %). With gzip -9 it grows from 17,524,032 to 17,958,392 bytes (+434 KB). That number covers all Phase 0 host code, but it is mostly `typst-render` and `tiny-skia`. The `.dmg` / `.msi` bundles were not built.
