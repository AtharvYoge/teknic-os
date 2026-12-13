import { z } from "zod";

const id = z.string().trim().min(1).max(40);
const quantity = z.number().int().positive().max(1_000_000_000);
const paise = z.number().int().nonnegative().max(9_000_000_000_000_000);

export const searchCustomersSchema = z.object({ query: z.string().trim().min(1).max(200) }).strict();
export const getCustomerSchema = z.object({ customerId: id }).strict();
export const searchProductsSchema = z
  .object({ query: z.string().trim().min(1).max(200), activeOnly: z.boolean() })
  .strict();
export const getProductSchema = z.object({ productId: id }).strict();
export const getProductPriceSchema = z.object({ productId: id }).strict();
export const createQuotationDraftSchema = z.object({ customerId: id }).strict();
export const getDocumentSchema = z.object({ documentId: id }).strict();
export const documentIdSchema = z.object({ documentId: id }).strict();

export const discountSchema = z
  .object({
    kind: z.enum(["NONE", "PERCENT", "FIXED"]),
    percent: z.string().trim().max(8).optional(),
    amountPaise: paise.optional(),
  })
  .strict();

export const addDocumentLineSchema = z
  .object({
    documentId: id,
    productId: id,
    quantityMilliUnits: quantity,
    unitPricePaise: paise.nullable(),
    discount: discountSchema.optional(),
  })
  .strict();

export const removeDocumentLineSchema = z.object({ documentId: id, lineId: id }).strict();
export const setDocumentCustomerSchema = z.object({ documentId: id, customerId: id }).strict();
export const setDocumentTermsSchema = z.object({ documentId: id, terms: z.string().max(4000) }).strict();
export const updateDocumentSchema = z
  .object({
    documentId: id,
    terms: z.string().max(4000).optional(),
    notes: z.string().max(4000).optional(),
    paymentTerms: z.string().max(500).optional(),
    validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .strict();
export const setDocumentAdvanceSchema = z
  .object({
    documentId: id,
    receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    amountPaise: paise.positive(),
    reference: z.string().max(200),
  })
  .strict();

export const finalizeDocumentSchema = z.object({ documentId: id }).strict();
export const cancelDocumentSchema = z.object({ documentId: id, reason: z.string().trim().min(1).max(500) }).strict();
export const deleteDraftSchema = z.object({ documentId: id }).strict();
export const convertDocumentSchema = z
  .object({
    sourceDocumentId: id,
    selections: z
      .array(z.object({ sourceLineId: id, quantityMilli: quantity }).strict())
      .min(1)
      .max(100),
  })
  .strict();

export const searchDocumentsSchema = z
  .object({
    query: z.string().max(200),
    type: z.enum(["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"]).nullable(),
    status: z.enum(["DRAFT", "FINALIZED", "CANCELLED"]).nullable(),
  })
  .strict();

const historicalType = z.enum(["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE", "PURCHASE_ORDER", "OTHER", "UNKNOWN"]).nullable();

export const searchHistoricalDocumentsSchema = z
  .object({
    query: z.string().max(200),
    mode: z.enum(["keyword", "exact", "structured"]),
    type: historicalType,
    dateFrom: z.string().max(10),
    dateTo: z.string().max(10),
    includeRejected: z.boolean().optional(),
  })
  .strict();

export const getHistoricalDocumentSchema = z.object({ documentId: id }).strict();
export const historicalQuerySchema = z
  .object({
    query: z.string().trim().min(1).max(200),
    includeRejected: z.boolean().optional(),
  })
  .strict();

export const getCompanyProfileSchema = z.object({}).strict();
export const searchInventorySchema = z.object({ query: z.string().trim().min(1).max(200) }).strict();
export const inventoryAlertsSchema = z.object({}).strict();
export const manufacturingRequirementsSchema = z
  .object({ itemId: id, quantityMilli: quantity })
  .strict();

export const TOOL_SCHEMAS = {
  search_customers: searchCustomersSchema,
  get_customer: getCustomerSchema,
  search_products: searchProductsSchema,
  get_product: getProductSchema,
  get_product_price: getProductPriceSchema,
  create_quotation_draft: createQuotationDraftSchema,
  get_document: getDocumentSchema,
  update_document: updateDocumentSchema,
  add_document_line: addDocumentLineSchema,
  remove_document_line: removeDocumentLineSchema,
  set_document_customer: setDocumentCustomerSchema,
  set_document_terms: setDocumentTermsSchema,
  set_document_advance: setDocumentAdvanceSchema,
  preview_document: documentIdSchema,
  finalize_document: finalizeDocumentSchema,
  cancel_document: cancelDocumentSchema,
  convert_document: convertDocumentSchema,
  delete_document_draft: deleteDraftSchema,
  get_company_profile: getCompanyProfileSchema,
  search_documents: searchDocumentsSchema,
  search_historical_documents: searchHistoricalDocumentsSchema,
  get_historical_document: getHistoricalDocumentSchema,
  find_historical_prices: historicalQuerySchema,
  find_customer_history: historicalQuerySchema,
  find_product_history: historicalQuerySchema,
  search_inventory: searchInventorySchema,
  inventory_alerts: inventoryAlertsSchema,
  manufacturing_requirements: manufacturingRequirementsSchema,
} as const;

export type ToolName = keyof typeof TOOL_SCHEMAS;

export function parseToolArguments<K extends ToolName>(name: K, value: unknown): z.infer<(typeof TOOL_SCHEMAS)[K]> {
  return TOOL_SCHEMAS[name].parse(value) as z.infer<(typeof TOOL_SCHEMAS)[K]>;
}
