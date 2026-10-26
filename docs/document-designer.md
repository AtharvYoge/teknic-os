# Document Designer

Status: **Phase 7 done** (preview path, parity, performance, accessibility). Phases 0–7 of the Document Designer are done.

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

## Phase 1 scope: design model, validation, renderer and finalize snapshot

- **Migration 0021** (`0021_document_designer.sql`): `document_designs` (one design per document type and layout, `STANDARD` / `SPIRAL`), `design_templates`, `design_assets` (images stored once by SHA-256, immutable, `original` or `processed` with its source), `brand_kit` (single row) and `document_versions.design_snapshot`. All four tables are owner-only business tables in `auth/policy.rs`.
- **Design JSON v1** (`src-tauri/src/design/model.rs`, mirrored in `src/modules/designer/domain/design.ts`): page setup, first-page and continuation elements, brand colours. Element types cover every data block (logos, company, meta, bill/ship to, items, spiral spec, totals, words, HSN summary, bank, notes, terms QR, signature) and design elements (text, image, line, rectangle, divider, header band). Unknown fields are refused on both sides.
- **Rich text is structured JSON**, never HTML: paragraphs (align, line height, spacing, indent, bullet/numbered lists with levels) of runs (text xor whitelisted placeholder) with marks (bold, italic, underline, strike, super/subscript, colour, highlight, font family, size, letter spacing). Rust normalises runs (merges identical neighbours, drops empty runs).
- **Validation** (`validate.rs`): caps (200 elements per page list, 200 paragraphs, 200 runs, 10,000 characters, 1 MB); colours `#RRGGBB` or `brand.*`; images by SHA-256 only. Out-of-range numbers are clamped with a warning. Structural problems reject the whole design, and the document prints **Classic** with a `design_refused` warning first.
- **Tax Invoice guard**: company info, document meta, bill to, items table and HSN summary must be present and visible (not hidden, opacity > 0), text ≥ 6 pt and contrast ≥ 3:1; the items table must keep the HSN and GST columns. Other documents only get `low_contrast` warnings.
- **Shared fixtures** (`src-tauri/design/fixtures/valid|invalid`, `ti-*` = Tax Invoice only) and the placeholder whitelist (`src-tauri/design/placeholders.json`) are run by both the Rust tests and the vitest mirror, so the editor and the host agree on what is refused.
- **Renderer**: `pdf/designed.typ` lays out a free design; `pdf/document.typ` is untouched and still prints documents without a design and any Classic-base design.
- **Finalize** writes `design_snapshot` in the same UPDATE that seals the version: the design in force for the type and layout, the brand kit merged in (the design's own colours win), every brand token replaced by its colour. Later edits to the design or kit never change an issued document; snapshots reference immutable hashed assets. No design saved → `NULL` → today's template.
- **PDF and draft preview** send `design`, `documentType`, `placeholders` (formatted values for the whitelisted keys only) and `assets` (bytes of the referenced hashes; the host re-hashes each). The preview shows an EN/MR banner when the design was adjusted or replaced by Classic.

### Flow rule

1. Elements inside the header zone are placed absolutely.
2. Other top-anchored elements are grouped into bands of vertically overlapping elements. Content taller than its reserved box grows its band and pushes everything below down.
3. The first table-like element in a band (items, spiral spec, HSN summary, notes) may break across pages; the band is padded to its reserved height.
4. Bottom-anchored elements (signature, typically) form one non-breaking block pushed to the bottom of the last body page.
5. With `repeatHeader`, the header band is drawn on every page and the top margin of later pages is raised to the header bottom + 2 mm.

## Phase 2 scope: canvas editor

- **Where:** Company settings → **Document Designer** tab (`src/modules/designer/ui/DesignerTab.tsx`, lazy-loaded from `CompanyPage.tsx`). One design per document type and layout; Discard reloads the saved design. Staff see the same canvas read-only: no save, add or delete controls, and every editor command is a no-op (selection still works).
- **Editor core** (`src/modules/designer/editor/`, no React): `editor.ts` is the command API (select, marquee, move, resize, rotate, nudge, copy/cut/paste/duplicate, delete, add, images, undo/redo) used by the UI and by tests; `geometry.ts`, `snapping.ts`, `transform.ts`, `history.ts`, `images.ts`, `elements.ts`.
- **Canvas** (`ui/DesignCanvas.tsx`): A4 at true millimetre scale (96 px per inch at 100 %), zoom 25–400 % (toolbar, Ctrl+=/−/0/1, Ctrl+wheel around the pointer), fit to screen, pan (Space-drag or middle button), mm rulers with the selection highlighted, margin guide, 5 mm grid toggle.
- **Manipulation:** move, eight resize handles, rotation handle on design elements only (15° steps with Shift, otherwise snaps to right angles within 3°), Shift-click and marquee multi-select, group move and group resize. Nudge 1 mm, 10 mm with Shift. Locked elements are never moved, resized, rotated or deleted.
- **Smart snapping** (6 screen px): page edges and centre, margins, other visible elements' edges and centres, plus equal spacing between neighbours, with magenta guides and gap labels (in mm). Hold Alt to place freely.
- **History:** 200 steps. A drag, resize or rotate gesture is one step; repeated nudges and other edits with the same key within 1 s coalesce into one step.
- **Images:** desktop file drops (Tauri `onDragDropEvent` → `design_read_image`), HTML drops, paste and the Image… picker; up to 8 per drop, offset 5 mm each. Drop on a logo slot or image to replace its picture (keeping its box), elsewhere to place a new image as fit / fill / original size. The logos and images tray drags the company logos and uploaded images onto the page with the pointer; dropping a company logo on its own slot goes back to the profile logo. Crop… reuses `LogoCropDialog` / `logo-crop.ts`. Friendly EN/MR errors for wrong type, over 512 KB, unreadable or mislabelled files.
- **Saving** goes through the Rust command `design_save` (owner only): it parses, validates and clamps with `validate.rs`, checks and hashes every new image, refuses designs that reference missing images, stores the design and its images in one transaction and writes a `designer.design_saved` audit row. The clamped design comes back to the editor.
- **Bundle:** the lazy `DesignerTab` chunk is 43.8 kB (15.3 kB gzip). A static import would make the initial bundle 299.2 kB gzip; with lazy loading it is 287.3 kB, against 273.5 kB before Phase 2. The 13.8 kB gzip added up front is the EN/MR strings (about 5 kB), the designer service, the image byte checks and the platform bindings, which the main bundle needs for loading and saving.

## Phase 3 scope: panels, inspector, continuation, header layouts

- **Page:** the canvas edits the first page or the continuation list (`editor.setSurface`). Repeat header is a checkbox. Adding, selecting, nudging and images follow the page on screen.
- **Left panel:** element library (data blocks copied from Classic, plus a header band), layers (click to select; hidden names are struck through), and the logos tray.
- **Right panel:** name, position in mm, lock, hide/show, items-table columns (HSN/SAC and GST stay on for a Tax Invoice), group, ungroup, align, distribute, front and back.
- **Selecting one member of a group selects the whole group.** Shift-toggle still hits a single element.
- **Tax Invoice:** the last visible element of a required type cannot be hidden or deleted. Rust `required_hidden` refuses a hidden required element on save; a quotation may hide it.
- **Header layouts:** Classic, logo left, centred, logos both sides, stacked, compact. One click moves the two logos and the company information and sizes a header band over them. Undoable. Text elements can shrink to fit (min 6 pt, 4 lines); Typst already applies that fit.
- **Header guides** are the existing snap lines (logo edges and centres, equal gaps). There is no separate company-info gap slider in the designer. The company profile gap still belongs to the Classic template.

## Phase 4 scope: rich text

- **Model** (`editor/rich-text.ts`): paragraphs of runs, the same JSON Typst prints. Edits normalise (merge identical neighbours, drop empty runs). A mark on part of a run splits it. Placeholders stay one unit and keep the marks around them.
- **Word toggles:** a mixed selection becomes all set; a selection that is all set is cleared. A caret does not change existing text; it sets the marks for the next characters.
- **Also:** change case, clear formatting, format painter, and paste sanitising. Clipboard HTML keeps only bold, italic, underline, strike, superscript and subscript. `<script>` is removed and never stored.
- **Undo:** `editText` uses the key `text:<id>`, so edits of one element within a second are one step, including a canvas move if it shares that window only when the key matches. Canvas gestures keep their own key.
- **Inspector:** Bold, Italic, Underline, Strikethrough, clear, upper case, and a text box. Italic is disabled when the text is Devanagari, because that face does not exist and is never synthesised. Ctrl+B in the text box toggles bold.
- **Windows IME:** a composition commits on the textarea `change` event as one string, so Marathi input is not assembled key by key. That path is not tested on a Windows build.

## Phase 5 scope: templates, brand kit, samples, layout checks

- **Built-in templates:** Classic (today's design, `base: classic`), Modern, Minimal and Spiral Machinery. The last three apply a header layout and a brand colour. All four pass Tax Invoice validation.
- **Saved templates** go in `design_templates` (owner only). Apply, Reset to Classic and Save as template are on the designer toolbar. Reset loads Classic, so an unedited reset prints with today's template.
- **Brand kit:** `saveBrand` writes the single `brand_kit` row. `setBrand` on the editor puts colours on the design in one undo step.
- **Sample gallery:** the Samples button shows the four templates with the same sample company the canvas uses.
- **Pre-finalize checklist:** text that will not fit its box, and unknown placeholders, are advisory items (`textOverflow`, `unknownPlaceholder`). A Classic design and a document with no saved design add neither. They do not block Finalize.

## Phase 6 scope: background remover

- **Where:** Remove background, on a selected PNG, JPEG or WebP image (not SVG). It runs in the webview on the pixels. Nothing is uploaded.
- **Flat graphics:** the corner colour is the key, measured in OKLab. Edge-connected pixels of that colour become transparent. A short band fades the edge. Light pixels on the cut lose their halo. Interior holes stay unless a later control asks for them; the button keeps holes.
- **Photographs:** detected when the edge is not one colour. The button stops and explains that photo cutout is not installed. No model is downloaded and no result is invented.
- **Non-destructive:** the cutout is a new asset whose `sourceSha256` is the original. Saving stores the original first, then the cutout as `processed`. The design points at the cutout. The original remains.

## Phase 7 scope: preview, parity, performance, accessibility

- **True PDF:** a saved design is already sent through the draft preview (`previewPdf`), which uses the same Typst render as the issued PDF, with the watermark. The designer Samples button is the on-screen approximation. Open a draft and choose Preview to see the design on the real pages.
- **1 mm:** `fixed_elements_print_within_a_millimetre_of_their_design_position` in `src-tauri/src/pdf/designed_tests.rs` checks fixed elements against the design. Flow elements follow the flow rule and are not in that assertion.
- **Performance:** moving 50 elements for 60 frames stays under a second in the editor command test. That is the data update, not a measured paint rate on a desktop GPU.
- **Accessibility:** the canvas is a labelled application, the toolbars and panels are labelled, and the inspector fields have labels. Empty and failed loads have their own sentences. Staff see the read-only notice.

## Decision log

1. **The preview is a finalize that is always rolled back.** `finalizeWithin` contains the exact finalize steps, so the preview uses the same snapshots, calculation and next number. The transaction is then rolled back, so no number is consumed or reserved, the status stays `DRAFT` and no audit row is kept. Because of this, financial calculations are not duplicated or changed. Tests check that the sequences, audit count, status and sealed-version count are unchanged, and that a later finalize gets exactly the provisional number.
2. **The provisional label is in the viewer, not on the PDF.** Putting it in the PDF would shift the layout. The PDF carries only the watermark, so the layout matches the issued document exactly (covered by the Rust parity test).
3. **Page images are rendered by Typst in Rust** (`typst-render`, PNG data URLs). The webview does not need a PDF viewer. To do this, `typst-render` moved from dev-dependencies to dependencies.
4. **Previews require a watermark in the host**, so a preview can never be mistaken for an issued PDF. They live only in the system temp folder.
5. **Documents are tombstoned, never deleted**, through the new migration 0020. Existing immutability triggers stay untouched. A released number (`XXX~<id>`) is resolved from the `document.number_released` audit row only to find the document's PDFs. The existing protection against reissued numbers still applies.
6. **The 30-day auto retention stays in TypeScript** (`src/app/trash-retention.ts`). It shares the file rules with the purge but not `purge()` itself. Merging the two is left for a later phase.
7. **Overflow and placeholder checks are stubbed** in Phase 0 and shown as "not checked yet".
8. **Installer impact of `typst-render`:** measured on macOS arm64 as a release build of `bcb8ab0` against Phase 0. The binary grows from 39,793,648 to 40,703,680 bytes (+909 KB, +2.3 %). With gzip -9 it grows from 17,524,032 to 17,958,392 bytes (+434 KB). That number covers all Phase 0 host code, but it is mostly `typst-render` and `tiny-skia`. The `.dmg` / `.msi` bundles were not built.
9. **A Classic-base design renders with today's template**, so it is byte-identical to the current PDF (Rust test for EN/MR × three types). The editor switches the base to `free` on the first edit.
10. **Rust is the authority; TS is a mirror.** The TS check only classifies accept/refuse so the editor can warn early; clamping and normalisation happen in Rust on every render.
11. **Line height 1 = 0.65 em leading.** Opacity is applied as colour alpha; images get no opacity yet.
12. **Italic is dropped on Devanagari** segments (Noto Sans Devanagari has no italic); runs carry a font list so mixed text picks the right face.
13. **Fonts:** `NotoSans-Italic.ttf` and `NotoSans-BoldItalic.ttf` were added from notofonts.github.io (latin-greek-cyrillic, hinted, © 2022 The Noto Project Authors, OFL, covered by the existing `OFL.txt`). They are a newer build than the bundled Regular/Bold files.
14. **Continuation pages** use the first-page margins with the repeated header; a separate continuation layout is Phase 3.
15. **Placeholder values are formatted in TS** from the same payload the PDF prints; the host prints only whitelisted keys and warns on unknown ones.
16. **A custom DOM pointer layer instead of react-moveable.** The editor already owns the geometry (rotated resize, group resize, snapping, clamping to the page) for tests and Rust parity, so a library would duplicate it and add a dependency. Elements are absolutely positioned DOM nodes in mm × scale; one pointer handler with pointer capture drives every gesture.
17. **Images and logos keep their aspect ratio by default**; Shift frees it. Other elements resize freely and Shift keeps the aspect.
18. **Resize snaps only for unrotated elements**; rotated elements resize in their own frame without snapping.
19. **Phase 2 edits the first page only.** Continuation design is Phase 3, so the canvas leaves `continuation` untouched.
20. **Tax Invoice delete guard in the editor:** the last element of each required type can't be deleted (the refusal names it). Full Tax Invoice locks, also enforced in Rust, are Phase 3; `validate.rs` already refuses a Tax Invoice design without them.
21. **`design_save` validates in Rust before storing** (the migration's "Rust validates on every read" still applies on render). Without the desktop host (tests, browser dev) the service runs the TypeScript mirror and the same SQL in one transaction.
22. **SVG images are allowed** (PNG, JPEG, WebP, SVG, ≤ 512 KB, signature-checked on both sides). SVGs that contain `<script`, `<foreignObject` or `javascript:` are refused. The PDF host now writes design SVG assets with an `.svg` extension so Typst lays them out (new Rust test).
23. **Desktop drop positions** come from Tauri in physical pixels and are divided by `devicePixelRatio` before hit-testing the page. While Tauri drag-and-drop is enabled the webview gets no HTML5 file drops, so the desktop path is the Tauri event; HTML drops remain for browser dev and tests.
24. **The host reads dropped files** (`design_read_image`): owner only, absolute path to a regular file, size checked before reading, at most 512 KB + 1 byte read; the webview never gets file-system access.
25. **Canvas text is an approximation.** It uses the webview's fonts and shows placeholders as chips with sample data. Typst is the line-break authority, and 1 mm parity with bundled fonts is Phase 7.
26. **Copies get new ids and a shared new group id, and lose `locked`.** Paste offsets grow 5 mm per paste and are clamped to the page.
27. **Header alignment reuses element snapping.** A separate gap slider would duplicate the snap lines (logo edges, centres, equal gaps). The company-profile gap is unchanged and only affects the Classic template.
28. **Shrink-to-fit is stored on text elements** (`props.fit`) and rendered by Typst. The inspector sets min 6 pt and 4 lines. The canvas still approximates the wrap until the Phase 7 parity pass.
29. **Rich text is edited as the stored JSON, not through a second editor document.** ProseMirror would keep its own document beside the paragraphs Typst already prints. The command module is the editor; the inspector is a thin view over it. Paste never stores HTML.
30. **The sample gallery is the showcase.** It draws the four built-in templates with sample company data. Comparing one real draft under three designs is still the draft preview, opened after applying each design. A side-by-side of three live drafts is not a separate screen.
31. **Photo cutout is not installed.** u2netp via tract was the chosen model, but the model file is not in the repo and the button does not pretend to cut a photograph out. Flat logos use the OKLab flood fill, which is the path logos need. Adding the model is a later change with its SHA-256 recorded.
32. **The 60 fps figure is the editor, not the paint.** The test updates 50 elements 60 times and expects that to finish within a second. It does not sample a display.

## Slicer layout (2026-10-26)

Slicer is a second machine layout that mirrors Spiral Machinery in every respect: the same layout dropdown (Standard / Spiral Machinery / Slicer Machinery), the same specification table, Kind Attn., discussion date, note and "show only basic cost" option, the same conversions and the same Typst templates (`document.typ` and `designed.typ` print whatever heading the payload carries). Only these differ:

- **PDF heading:** "Machine Details" (Marathi: "यंत्राचा तपशील", literally "the machine's details") instead of "Only Spiral Machinery Details".
- **Machine name:** "Slicer Machine" for the starting priced line and in "Total Basic cost of Slicer Machine" (Marathi: "स्लायसर मशीनची एकूण मूळ किंमत").
- **Labels:** "Slicer Machinery" in the dropdown (Marathi "स्लायसर मशिनरी"), the "Slicer" badge in the documents list ("स्लायसर") and the "Slicer Machinery only" filter ("फक्त स्लायसर मशिनरी").
- **Folder:** a customer's Slicer PDFs go to `Slicer Machinery/<type folder>`, next to `Spiral Machinery/`.

Storage needs no migration: a Slicer version is the Spiral JSON in `document_versions.spiral` with `"machine":"SLICER"`. Spiral documents keep their JSON exactly as before, without a `machine` key, so they are unaffected.

Decisions:

- **Design:** Slicer documents use the Spiral Machinery design in the designer (`document_designs` layout `SPIRAL`), so a design change to the Spiral layout also changes Slicer. A separate `SLICER` design would need migration 0026 to widen the `layout` CHECK; it was left out because the request is for the same format.
- **Letterhead, company and numbering:** Spiral uses the ordinary company letterhead and number series, so Slicer does too. There is no separate letterhead or prefix.
- **Revisions:** the `document.revised` audit row now also records `layout` (STANDARD, SPIRAL or SLICER). Switching a revision between any two of the three layouts moves the customer-folder copy, just as a customer change does. Older audit rows, which only have `spiral`, are still read correctly.

