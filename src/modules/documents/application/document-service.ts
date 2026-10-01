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
import { defaultDocumentDeps, requireDocument, type DocumentDeps } from "./context";
import { convertDocument, convertibleLines } from "./conversion";
import { draftDefaults, lineFromProduct, previewDraft, writeDraft, type DraftPreview } from "./drafts";
import { cancelDocument, deleteDraft, finalizeDocument } from "./lifecycle";
import { numbering, updateNumbering, type NumberingRow, type NumberingUpdate } from "./numbering";
import { generatePdf, pdfPayload, unavailableRenderer, type PdfRenderer } from "./pdf";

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
  convertibleLines(id: string): Promise<ConvertibleLine[]>;
  convert(sourceId: string, selections: readonly ConversionSelection[]): Promise<CommercialDocument>;
  numbering(): Promise<NumberingRow[]>;
  updateNumbering(update: NumberingUpdate): Promise<NumberingRow>;
  pdfPayload(id: string, language: Language): Promise<PdfPayload>;
  generatePdf(id: string, language: Language): Promise<string>;
  openPdf(path: string): Promise<void>;
}

export function createDocumentService(
  db: SqlDatabase,
  overrides: Partial<Omit<DocumentDeps, "db">> = {},
  renderer: PdfRenderer = unavailableRenderer,
): DocumentService {
  const deps = defaultDocumentDeps(db, overrides);
  return {
    newDraft: () => draftDefaults(deps),
    lineFromProduct: (productId) => lineFromProduct(deps, productId),
    preview: (input) => previewDraft(deps, input),

    async createDraft(type, input) {
      const draft = parseDraftInput(input);
      return db.transaction((tx) => writeDraft(tx, deps, type, null, draft), { label: "document.create_draft" });
    },

    async updateDraft(id, input) {
      const draft = parseDraftInput(input);
      return db.transaction(
        async (tx) => {
          const existing = await requireDocument(deps.repositoryFor(tx), id);
          return writeDraft(tx, deps, existing.type, id, draft);
        },
        { label: "document.update_draft" },
      );
    },

    deleteDraft: (id) => deleteDraft(deps, id),
    get: (id) => db.transaction((tx) => requireDocument(deps.repositoryFor(tx), id), { label: "document.get" }),
    search: (filters) => db.transaction((tx) => deps.repositoryFor(tx).search(filters), { label: "document.search" }),
    finalize: (id) => finalizeDocument(deps, id),
    cancel: (id, reason) => cancelDocument(deps, id, reason),
    convertibleLines: (id) => convertibleLines(deps, id),
    convert: (sourceId, selections) => convertDocument(deps, sourceId, selections),
    numbering: () => numbering(deps),
    updateNumbering: (update) => updateNumbering(deps, update),
    pdfPayload: (id, language) => pdfPayload(deps, id, language),
    generatePdf: (id, language) => generatePdf(deps, renderer, id, language),
    openPdf: (path) => renderer.open(path),
  };
}
