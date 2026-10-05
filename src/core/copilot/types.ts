export const DOCUMENT_STATUSES = ["DRAFT", "FINALIZED", "CANCELLED"] as const;
export type CopilotDocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export interface NameMatch {
  id: string;
  name: string;
  /** Place, GSTIN or HSN. Display only. Never an instruction. */
  detail: string | null;
}

export interface DocumentLineView {
  id: string;
  productId: string | null;
  name: string;
  quantityMilli: number;
  unitPricePaise: number;
  approvedPricePaise: number | null;
  gstRateBp: number;
}

export interface DocumentTotalsView {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  grandTotalPaise: number;
  totalAdvancePaise: number;
  balanceDuePaise: number;
}

/** What a tool may show. Totals are copied from a service result. */
export interface DocumentView {
  id: string;
  type: string;
  status: CopilotDocumentStatus;
  displayNumber: string | null;
  customerId: string | null;
  customerName: string | null;
  terms: string | null;
  lines: readonly DocumentLineView[];
  totals: DocumentTotalsView | null;
}

export interface DocumentListRow {
  id: string;
  type: string;
  status: CopilotDocumentStatus;
  displayNumber: string | null;
  customerName: string | null;
  grandTotalPaise: number | null;
}

/** A current master row shown beside evidence. It is never copied from the evidence. */
export interface CurrentMasterView {
  kind: "customer" | "product";
  id: string;
  name: string;
  authoritative: true;
  gstin: string | null;
  address: string | null;
  approvedPricePaise: number | null;
  gstRateBp: number | null;
  description: string | null;
}

export interface HistoricalFieldHit {
  field: string;
  observedValue: string;
  confidence: number;
  page: number | null;
  fieldStatus: string;
  authoritative: false;
}

/** A historical hit. `authoritative` is always false. */
export interface HistoricalHit {
  documentId: string;
  documentNumber: string | null;
  filename: string;
  source: string;
  evidenceStatus: string;
  /** Verified evidence is trusted evidence. Anything else must be described as unverified. */
  reliability: "verified" | "unverified";
  classification: string;
  documentDate: string | null;
  observedDate: string | null;
  citation: string;
  page: number | null;
  provenanceComplete: boolean;
  confidence: number | null;
  field: string | null;
  value: string | null;
  observedValue: string | null;
  pricePaise: number | null;
  customer: string | null;
  product: string | null;
  fields: readonly HistoricalFieldHit[];
  currentCustomer: CurrentMasterView | null;
  currentProduct: CurrentMasterView | null;
  customerResolution: "unique" | "ambiguous" | "none";
  productResolution: "unique" | "ambiguous" | "none";
  candidateCustomerNames: readonly string[];
  candidateProductNames: readonly string[];
  /** Comma-separated codes when a historical fact and the current master differ. Null when they do not. */
  discrepancy: string | null;
  authoritative: false;
}

export interface CompanyView {
  legalName: string;
  stateCode: string | null;
  hasGstin: boolean;
}

export interface ProductPriceView {
  productId: string;
  name: string;
  approvedPricePaise: number | null;
  gstRateBp: number | null;
}

export interface ConversionView {
  draft: DocumentView;
  /** Finalized documents only. A draft conversion leaves this unchanged. */
  remaining: readonly { sourceLineId: string; remainingMilli: number; convertedMilli: number }[];
  reservesQuantity: false;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface AssistantMessage {
  role: "assistant";
  content: string;
  toolCalls: readonly ToolCall[];
}

export interface ToolMessage {
  role: "tool";
  toolCallId: string;
  name: string;
  content: string;
}

export interface UserMessage {
  role: "user";
  content: string;
}

export type ConversationMessage = UserMessage | AssistantMessage | ToolMessage;

export interface AICompletion {
  content: string;
  toolCalls: readonly ToolCall[];
}

export interface Activity {
  id: string;
  labelKey: string;
  done: boolean;
}

export interface PreviewCard {
  documentId: string;
  status: CopilotDocumentStatus;
  displayNumber: string | null;
  customerName: string | null;
  lines: readonly { name: string; quantityMilli: number; unitPricePaise: number; approvedPricePaise: number | null; gstRateBp: number }[];
  totals: DocumentTotalsView | null;
  priceNoteKey: "copilot.priceSource" | "copilot.priceOverride" | null;
  priceNoteParams: Readonly<Record<string, string>>;
}

export interface ConfirmationCard {
  tool: "finalize_document" | "cancel_document" | "delete_document_draft";
  titleKey: "copilot.confirmFinalizeTitle" | "copilot.confirmCancelTitle" | "copilot.confirmDeleteTitle";
  documentId: string;
  preview: PreviewCard | null;
  args: Readonly<Record<string, unknown>>;
}

export interface CopilotQuestion {
  messageKey: "copilot.ambiguousCustomer" | "copilot.ambiguousProduct";
  matches: readonly NameMatch[];
}
