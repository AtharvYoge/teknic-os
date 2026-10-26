/** Evidence only. These values are never approved prices, customers or official documents. */

export const HISTORICAL_CLASSIFICATIONS = [
  "QUOTATION",
  "PROFORMA_INVOICE",
  "TAX_INVOICE",
  "PURCHASE_ORDER",
  "OTHER",
  "UNKNOWN",
] as const;
export type HistoricalClassification = (typeof HISTORICAL_CLASSIFICATIONS)[number];

export const EVIDENCE_STATUSES = ["IMPORTED", "REVIEW_REQUIRED", "VERIFIED", "REJECTED"] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

/** Field review is separate from the document status. REJECTED does not delete the printed value. */
export const FIELD_REVIEW_STATUSES = ["AUTO", "NEEDS_REVIEW", "CONFIRMED", "CORRECTED", "REJECTED"] as const;
export type FieldReviewStatus = (typeof FIELD_REVIEW_STATUSES)[number];

export const FIELD_KEYS = [
  "document_type",
  "document_number",
  "document_date",
  "customer_name",
  "customer_gstin",
  "customer_address",
  "product_name",
  "hsn_sac",
  "quantity",
  "unit",
  "unit_price",
  "discount",
  "tax_rate",
  "cgst",
  "sgst",
  "igst",
  "taxable_amount",
  "grand_total",
  "advance",
  "balance",
  "po_number",
  "payment_terms",
] as const;
export type HistoricalFieldKey = (typeof FIELD_KEYS)[number];

/** Below this, the field is flagged and the document needs review. 8000 = 80%. */
export const LOW_CONFIDENCE = 8000;

export interface ExtractedField {
  key: HistoricalFieldKey;
  value: string;
  confidence: number;
  page: number | null;
  sourceSpan: string | null;
}

export interface HistoricalFileInfo {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
}

/** Reads the user's files. Implementations must not delete, rename or move them. */
export interface HistoricalFileSource {
  list(root: string): Promise<readonly HistoricalFileInfo[]>;
  read(path: string): Promise<Uint8Array>;
  /** Text of a PDF whose streams are compressed. Empty when it has no text layer. */
  pdfText?(path: string): Promise<readonly { page: number; text: string }[]>;
}

export interface ImportItemResult {
  path: string;
  filename: string;
  outcome: "IMPORTED" | "ALREADY_IMPORTED" | "CHANGED" | "FAILED" | "UNREADABLE";
  errorCode: string | null;
}

export interface ImportProgress {
  found: number;
  done: number;
  imported: number;
  alreadyImported: number;
  duplicates: number;
  changed: number;
  failed: number;
  unreadable: number;
  items: readonly ImportItemResult[];
}

export interface EvidenceFieldView {
  id: string;
  key: HistoricalFieldKey;
  /** Current value. After a correction this is the human value, not the first print. */
  value: string;
  /** First extracted text, kept once a person corrects the field. Null until then. */
  originalValue: string | null;
  confidence: number;
  page: number | null;
  sourceSpan: string | null;
  fieldStatus: FieldReviewStatus;
}

/** How the text was obtained. Failed and unreadable are still evidence, not master data. */
export type ExtractionMethod = "native" | "ocr" | "unreadable" | "failed";

export interface EvidenceDocument {
  id: string;
  filename: string;
  sourcePath: string;
  sha256: string;
  classification: HistoricalClassification;
  classificationConfidence: number;
  status: EvidenceStatus;
  documentNumber: string | null;
  documentDate: string | null;
  previousDocumentId: string | null;
  importedAt: string;
  fields: readonly EvidenceFieldView[];
  extraction: ExtractionMethod;
  /** False for every historical row. Masters are a different store. */
  authoritative: false;
}

export interface PriceObservation {
  id: string;
  documentId: string;
  filename: string;
  productLabel: string;
  /** Set only after an explicit product link. Null does not mean the label was matched. */
  productId: string | null;
  observedOn: string | null;
  pricePaise: number;
  confidence: number;
  evidenceStatus: EvidenceStatus;
  authoritative: false;
}

export interface HistoricalSearchQuery {
  mode: "keyword" | "exact" | "structured";
  query: string;
  type: HistoricalClassification | null;
  dateFrom: string;
  dateTo: string;
  gstin: string | null;
  /** Evidence status. Omitted searches do not filter on it. */
  status?: EvidenceStatus | null;
  limit: number;
  offset: number;
}
