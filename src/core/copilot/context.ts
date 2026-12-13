import type {
  CompanyView,
  ConversionView,
  DocumentListRow,
  DocumentView,
  HistoricalHit,
  NameMatch,
  ProductPriceView,
} from "./types";

export interface LineRequest {
  documentId: string;
  productId: string;
  quantityMilliUnits: number;
  unitPricePaise: number | null;
  discount?: { kind: "NONE" | "PERCENT" | "FIXED"; percent?: string; amountPaise?: number };
}

export interface AdvanceRequest {
  documentId: string;
  receivedOn: string;
  amountPaise: number;
  reference: string;
}

export interface DocumentPatch {
  documentId: string;
  terms?: string;
  notes?: string;
  paymentTerms?: string;
  validUntil?: string;
  dueDate?: string;
}

export interface DocumentSearchRequest {
  query: string;
  type: "QUOTATION" | "PROFORMA_INVOICE" | "TAX_INVOICE" | null;
  status: "DRAFT" | "FINALIZED" | "CANCELLED" | null;
}

/**
 * The only way the copilot reaches business data. Implementations call existing services.
 * There is no SQL method on this interface.
 */
export interface CopilotGateway {
  searchCustomers(query: string): Promise<readonly NameMatch[]>;
  getCustomer(customerId: string): Promise<NameMatch>;
  searchProducts(query: string, activeOnly: boolean): Promise<readonly NameMatch[]>;
  getProduct(productId: string): Promise<NameMatch>;
  getProductPrice(productId: string): Promise<ProductPriceView>;
  createQuotationDraft(customerId: string): Promise<DocumentView>;
  getDocument(documentId: string): Promise<DocumentView>;
  updateDocument(patch: DocumentPatch): Promise<DocumentView>;
  addDocumentLine(request: LineRequest): Promise<DocumentView>;
  removeDocumentLine(documentId: string, lineId: string): Promise<DocumentView>;
  setDocumentCustomer(documentId: string, customerId: string): Promise<DocumentView>;
  setDocumentTerms(documentId: string, terms: string): Promise<DocumentView>;
  setDocumentAdvance(request: AdvanceRequest): Promise<DocumentView>;
  previewDocument(documentId: string): Promise<DocumentView>;
  finalizeDocument(documentId: string): Promise<DocumentView>;
  cancelDocument(documentId: string, reason: string): Promise<DocumentView>;
  convertDocument(
    sourceDocumentId: string,
    selections: readonly { sourceLineId: string; quantityMilli: number }[],
  ): Promise<ConversionView>;
  deleteDraft(documentId: string): Promise<void>;
  getCompanyProfile(): Promise<CompanyView | null>;
  searchDocuments(request: DocumentSearchRequest): Promise<readonly DocumentListRow[]>;
  searchHistorical(request: {
    query: string;
    mode: "keyword" | "exact" | "structured";
    type: "QUOTATION" | "PROFORMA_INVOICE" | "TAX_INVOICE" | "PURCHASE_ORDER" | "OTHER" | "UNKNOWN" | null;
    dateFrom: string;
    dateTo: string;
    includeRejected?: boolean;
  }): Promise<readonly HistoricalHit[]>;
  getHistorical(documentId: string): Promise<HistoricalHit | null>;
  findHistoricalPrices(query: string, includeRejected?: boolean): Promise<readonly HistoricalHit[]>;
  findCustomerHistory(query: string, includeRejected?: boolean): Promise<readonly HistoricalHit[]>;
  findProductHistory(query: string, includeRejected?: boolean): Promise<readonly HistoricalHit[]>;
  searchInventory(query: string): Promise<unknown>;
  inventoryAlerts(): Promise<unknown>;
  manufacturingRequirements(itemId: string, quantityMilli: number): Promise<unknown>;
  note(tool: string, entityType: string, entityId: string): Promise<void>;
}
