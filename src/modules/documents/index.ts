export { createDocumentService } from "./application/document-service";
export type { DocumentService } from "./application/document-service";
export type { RenumberRequest } from "./application/lifecycle";
export type { DocumentClock } from "./application/context";
export type { DraftPreview } from "./application/drafts";
export type { ChecklistItem, DraftPdfPreview } from "./application/draft-preview";
export type { NumberingRow, NumberingUpdate } from "./application/numbering";
export type { CustomerFiles, PdfRenderer, PdfRenderRequest, RenderedPdf } from "./application/pdf";
export { TrashFilesError } from "./application/trash-files";
export { createDocumentRepository } from "./data/document-repository";
export type { DocumentRepository } from "./data/document-repository";
export {
  DISCOUNT_KINDS,
  DOCUMENT_STATUSES,
  emptyDraftInput,
  emptySearch,
  type CommercialDocument,
  type ConversionSelection,
  type ConvertibleLine,
  type DocumentDraftInput,
  type DocumentListItem,
  type DocumentSearch,
  type DocumentStatus,
  type DocumentType,
  type DraftLineInput,
} from "./domain/model";
export { buildPdfPayload } from "./domain/pdf-payload";
export type { PdfPayload } from "./domain/pdf-payload";
export { versionToInput } from "./domain/text";
export { DOCUMENT_VALIDATION_CODES, DocumentValidationError, parseDraftInput } from "./domain/validation";
export type { DocumentValidationCode, FieldError } from "./domain/validation";
