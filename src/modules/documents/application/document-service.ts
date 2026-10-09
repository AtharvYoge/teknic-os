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
import { parseDraftInput } from "../domain/validation";
import { authorize, defaultDocumentDeps, requireDocument, type DocumentDeps } from "./context";
import { convertDocument, convertibleLines } from "./conversion";
import { draftDefaults, lineFromProduct, previewDraft, writeDraft, type DraftPreview } from "./drafts";
import { cancelDocument, deleteDraft, finalizeDocument, moveToTrash, restoreFromTrash } from "./lifecycle";
import { numbering, updateNumbering, type NumberingRow, type NumberingUpdate } from "./numbering";
import { AppError } from "@/core/errors";
import { generatePdf, pdfPayload, unavailableRenderer, type PdfRenderer, type RenderedPdf } from "./pdf";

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
  finalize(id: string): Promise<CommercialDocument>;
  cancel(id: string, reason: string): Promise<CommercialDocument>;
  /** Finalized or cancelled documents only. Issued documents are never physically deleted. */
  moveToTrash(id: string): Promise<CommercialDocument>;
  restoreFromTrash(id: string): Promise<CommercialDocument>;
  convertibleLines(id: string): Promise<ConvertibleLine[]>;
  convert(sourceId: string, selections: readonly ConversionSelection[]): Promise<CommercialDocument>;
  numbering(): Promise<NumberingRow[]>;
  updateNumbering(update: NumberingUpdate): Promise<NumberingRow>;
  pdfPayload(id: string, language: Language): Promise<PdfPayload>;
  /** Renders the PDF and copies it into the linked customer's folder for its document type. */
  generatePdf(id: string, language: Language): Promise<RenderedPdf>;
  openPdf(path: string): Promise<void>;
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
    cancel: async (id, reason) => cancelDocument(await authorize(deps, "document.cancel"), id, reason),
    moveToTrash: async (id) => moveToTrash(await authorize(deps, "document.trash"), id),
    restoreFromTrash: async (id) => restoreFromTrash(await authorize(deps, "document.trash"), id),
    convertibleLines: (id) => convertibleLines(deps, id),
    convert: async (sourceId, selections) => convertDocument(await authorize(deps, "document.draft"), sourceId, selections),
    numbering: () => numbering(deps),
    updateNumbering: async (update) => updateNumbering(await authorize(deps, "document.numbering"), update),
    pdfPayload: (id, language) => pdfPayload(deps, id, language),
    generatePdf: (id, language) => generatePdf(deps, renderer, id, language),
    openPdf: (path) => renderer.open(path),
    provisionCustomerFolder: async (customerId) => (renderer.provisionCustomerFolder ? renderer.provisionCustomerFolder(customerId) : null),
    openCustomerFolder: async (customerId) => {
      if (!renderer.openCustomerFolder) {
        throw new AppError("PLATFORM_UNAVAILABLE", "errors.platformUnavailable", { detail: "No file manager outside the desktop app." });
      }
      await renderer.openCustomerFolder(customerId);
    },
  };
}
