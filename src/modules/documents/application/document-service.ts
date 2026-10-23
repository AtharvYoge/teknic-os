import type { SqlDatabase } from "@/core/database";
import type { Language } from "@/i18n";
import type {
  CommercialDocument,
  ConversionSelection,
  ConvertibleLine,
  DocumentDraftInput,
  DocumentListItem,
  DocumentSearch,
  DocumentType,
  DraftLineInput,
} from "../domain/model";
import type { PdfPayload } from "../domain/pdf-payload";
import { documentNotTrashable } from "../domain/errors";
import { parseDraftInput } from "../domain/validation";
import { authorize, defaultDocumentDeps, requireDocument, type DocumentDeps } from "./context";
import { convertDocument, convertibleLines } from "./conversion";
import { draftDefaults, lineFromProduct, previewDraft, writeDraft, type DraftPreview } from "./drafts";
import {
  cancelDocument,
  deleteDraft,
  discardRevision,
  finalizeDocument,
  markGstFiled,
  moveToTrash,
  releaseDocumentNumber,
  restoreFromTrash,
  startRevision,
  type RenumberRequest,
} from "./lifecycle";
import {
  checkDocumentNumber,
  numbering,
  updateNumbering,
  type NumberCheck,
  type NumberCheckRequest,
  type NumberingRow,
  type NumberingUpdate,
} from "./numbering";
import { AppError } from "@/core/errors";
import { previewDraftPdf, type DraftPdfPreview } from "./draft-preview";
import { generatePdf, pdfPayload, unavailableRenderer, type CustomerFiles, type PdfRenderer, type RenderedPdf } from "./pdf";
import { purgeDocumentFiles, recreateDocumentFiles, removeCustomerFiles, removeDocumentFiles, restoreCustomerFiles } from "./trash-files";

/**
 * The one entry point for commercial documents (UI today, a copilot later).
 * Callers never write SQL and never calculate totals: every number comes from the engine here.
 */
export interface DocumentService {
  newDraft(type: DocumentType): Promise<DocumentDraftInput>;
  lineFromProduct(productId: string): Promise<DraftLineInput>;
  preview(input: DocumentDraftInput): Promise<DraftPreview>;
  createDraft(type: DocumentType, input: DocumentDraftInput): Promise<CommercialDocument>;
  updateDraft(id: string, input: DocumentDraftInput): Promise<CommercialDocument>;
  deleteDraft(id: string): Promise<void>;
  get(id: string): Promise<CommercialDocument>;
  search(filters: DocumentSearch): Promise<DocumentListItem[]>;
  /** For a document with a pending revision, seals the revision under the same number. */
  finalize(id: string): Promise<CommercialDocument>;
  /** Opens (or returns) the pending revision of a finalized document; edit it with `updateDraft`. */
  startRevision(id: string): Promise<CommercialDocument>;
  /** Discards a pending revision; the finalized version is untouched. */
  discardRevision(id: string): Promise<CommercialDocument>;
  /** Marks a finalized tax invoice as filed in GSTR-1; it can no longer be revised. */
  markGstFiled(id: string): Promise<CommercialDocument>;
  cancel(id: string, reason: string): Promise<CommercialDocument>;
  /**
   * Finalized or cancelled documents only. Issued documents are never physically deleted; their
   * PDFs are removed from the data folder. A removal that fails throws `TrashFilesError` carrying
   * the document, which is in Trash either way.
   */
  moveToTrash(id: string): Promise<CommercialDocument>;
  /** Tries again to remove the files of a document already in Trash. */
  removeTrashedFiles(id: string): Promise<CommercialDocument>;
  /**
   * Brings the document back; with `pdfLanguage`, writes its PDF and customer-folder copy again
   * from the stored version. A PDF that cannot be written throws `TrashFilesError` after the restore.
   * The number is required: a document in Trash holds none (it shows "XXX"), so the owner chooses one
   * that no live document of the same type and fiscal year holds. It is assigned atomically with the
   * restore and audited; a refused number throws `DocumentValidationError` (field `newSequence`) and
   * changes nothing.
   */
  restoreFromTrash(id: string, pdfLanguage: Language | undefined, number: RenumberRequest): Promise<CommercialDocument>;
  /**
   * Retention: removes any PDFs still on disk for a document that has been in Trash. The record stays.
   * Writes one `trash.files_purged` audit row only when something was removed, and
   * `trash.files_purge_failed` (once per distinct reason) when removal fails; the error is rethrown.
   */
  purgeTrashedFiles(id: string): Promise<string[]>;
  /** After a customer moves to Trash or is deleted: removes the TEKNIC OS files in its folder. */
  removeCustomerFiles(customerId: string): Promise<CustomerFiles>;
  /** After a customer is restored: recreates its folder with its active documents' PDFs. */
  restoreCustomerFiles(customerId: string): Promise<string[]>;
  convertibleLines(id: string): Promise<ConvertibleLine[]>;
  convert(sourceId: string, selections: readonly ConversionSelection[]): Promise<CommercialDocument>;
  numbering(): Promise<NumberingRow[]>;
  /** The number a draft would get and the other documents that already have it (allowed, with a warning). */
  checkNumber(request: NumberCheckRequest): Promise<NumberCheck>;
  updateNumbering(update: NumberingUpdate): Promise<NumberingRow>;
  pdfPayload(id: string, language: Language): Promise<PdfPayload>;
  /** Renders the PDF and copies it into the linked customer's folder for its document type. */
  generatePdf(id: string, language: Language): Promise<RenderedPdf>;
  openPdf(path: string): Promise<void>;
  /**
   * Draft preview: lays the draft out exactly as Finalize would, watermarked, into a temp folder.
   * Consumes no number, changes no status, writes no audit row and no file under generated/ or a
   * customer folder.
   */
  previewPdf(id: string, language: Language): Promise<DraftPdfPreview>;
  /** Removes every preview file (viewer closed). */
  clearPreviews(): Promise<void>;
  /** Creates the customer's document folder. Null outside the desktop app. */
  provisionCustomerFolder(customerId: string): Promise<string | null>;
  openCustomerFolder(customerId: string): Promise<void>;
}

export function createDocumentService(
  db: SqlDatabase,
  overrides: Partial<Omit<DocumentDeps, "db">> = {},
  renderer: PdfRenderer = unavailableRenderer,
): DocumentService {
  const deps = defaultDocumentDeps(db, overrides);
  return {
    newDraft: (type) => draftDefaults(deps, type),
    lineFromProduct: (productId) => lineFromProduct(deps, productId),
    preview: (input) => previewDraft(deps, input),

    async createDraft(type, input) {
      const draft = parseDraftInput(input);
      const authorized = await authorize(deps, "document.draft");
      return db.transaction((tx) => writeDraft(tx, authorized, type, null, draft), { label: "document.create_draft" });
    },

    async updateDraft(id, input) {
      const draft = parseDraftInput(input);
      const authorized = await authorize(deps, "document.draft");
      return db.transaction(
        async (tx) => {
          const existing = await requireDocument(authorized.repositoryFor(tx), id);
          return writeDraft(tx, authorized, existing.type, id, draft);
        },
        { label: "document.update_draft" },
      );
    },

    deleteDraft: async (id) => deleteDraft(await authorize(deps, "document.draft"), id),
    get: (id) => db.transaction((tx) => requireDocument(deps.repositoryFor(tx), id), { label: "document.get" }),
    search: (filters) => db.transaction((tx) => deps.repositoryFor(tx).search(filters), { label: "document.search" }),
    finalize: async (id) => finalizeDocument(await authorize(deps, "document.finalize"), id),
    startRevision: async (id) => startRevision(await authorize(deps, "document.draft"), id),
    discardRevision: async (id) => discardRevision(await authorize(deps, "document.draft"), id),
    markGstFiled: async (id) => markGstFiled(await authorize(deps, "document.finalize"), id),
    cancel: async (id, reason) => cancelDocument(await authorize(deps, "document.cancel"), id, reason),
    moveToTrash: async (id) => {
      const allowed = await authorize(deps, "document.trash");
      const document = await moveToTrash(allowed, id);
      // The PDFs are named by the number, so they go first; only then is the number released. A failed
      // removal leaves the record in Trash with its number until "Remove files again" succeeds.
      await removeDocumentFiles(allowed, renderer, document);
      return releaseDocumentNumber(allowed, id);
    },
    removeTrashedFiles: async (id) => {
      const allowed = await authorize(deps, "document.trash");
      const document = await db.transaction((tx) => requireDocument(deps.repositoryFor(tx), id), { label: "document.get" });
      if (document.trashedAt === null) throw documentNotTrashable(id, document.status);
      await removeDocumentFiles(allowed, renderer, document);
      return releaseDocumentNumber(allowed, id);
    },
    restoreFromTrash: async (id, pdfLanguage, number) => {
      const allowed = await authorize(deps, "document.trash");
      const document = await restoreFromTrash(allowed, id, number);
      await recreateDocumentFiles(allowed, renderer, document, pdfLanguage);
      return document;
    },
    purgeTrashedFiles: async (id) => {
      const allowed = await authorize(deps, "document.trash");
      const document = await db.transaction((tx) => requireDocument(deps.repositoryFor(tx), id), { label: "document.get" });
      if (document.trashedAt === null) throw documentNotTrashable(id, document.status);
      const removed = await purgeDocumentFiles(allowed, renderer, document);
      await releaseDocumentNumber(allowed, id);
      return removed;
    },
    removeCustomerFiles: async (customerId) => removeCustomerFiles(await authorize(deps, "document.trash"), renderer, customerId),
    restoreCustomerFiles: async (customerId) => {
      await authorize(deps, "document.trash");
      return restoreCustomerFiles(renderer, customerId);
    },
    convertibleLines: (id) => convertibleLines(deps, id),
    convert: async (sourceId, selections) => convertDocument(await authorize(deps, "document.draft"), sourceId, selections),
    numbering: () => numbering(deps),
    checkNumber: (request) => checkDocumentNumber(deps, request),
    updateNumbering: async (update) => updateNumbering(await authorize(deps, "document.numbering"), update),
    pdfPayload: (id, language) => pdfPayload(deps, id, language),
    generatePdf: (id, language) => generatePdf(deps, renderer, id, language),
    openPdf: (path) => renderer.open(path),
    previewPdf: async (id, language) => previewDraftPdf(await authorize(deps, "document.draft"), renderer, id, language),
    clearPreviews: async () => {
      await renderer.clearPreviews?.();
    },
    provisionCustomerFolder: async (customerId) => (renderer.provisionCustomerFolder ? renderer.provisionCustomerFolder(customerId) : null),
    openCustomerFolder: async (customerId) => {
      if (!renderer.openCustomerFolder) {
        throw new AppError("PLATFORM_UNAVAILABLE", "errors.platformUnavailable", { detail: "No file manager outside the desktop app." });
      }
      await renderer.openCustomerFolder(customerId);
    },
  };
}
