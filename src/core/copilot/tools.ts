import type { ToolDefinition } from "./providers/provider";
import { toolGuide } from "./prompts/system";
import { TOOL_SCHEMAS, type ToolName } from "./toolSchemas";

const REQUIRED: Record<ToolName, readonly string[]> = {
  search_customers: ["query"],
  get_customer: ["customerId"],
  search_products: ["query", "activeOnly"],
  get_product: ["productId"],
  get_product_price: ["productId"],
  create_quotation_draft: ["customerId"],
  get_document: ["documentId"],
  update_document: ["documentId"],
  add_document_line: ["documentId", "productId", "quantityMilliUnits", "unitPricePaise"],
  remove_document_line: ["documentId", "lineId"],
  set_document_customer: ["documentId", "customerId"],
  set_document_terms: ["documentId", "terms"],
  set_document_advance: ["documentId", "receivedOn", "amountPaise", "reference"],
  preview_document: ["documentId"],
  finalize_document: ["documentId"],
  cancel_document: ["documentId", "reason"],
  convert_document: ["sourceDocumentId", "selections"],
  delete_document_draft: ["documentId"],
  get_company_profile: [],
  search_documents: ["query", "type", "status"],
  search_historical_documents: ["query", "mode", "type", "dateFrom", "dateTo"],
  get_historical_document: ["documentId"],
  find_historical_prices: ["query"],
  find_customer_history: ["query"],
  find_product_history: ["query"],
  search_inventory: ["query"],
  inventory_alerts: [],
  manufacturing_requirements: ["itemId", "quantityMilli"],
};

function propertiesOf(name: ToolName): Record<string, unknown> {
  const shape = TOOL_SCHEMAS[name].shape;
  return Object.fromEntries(
    Object.keys(shape).map((key) => [key, { type: key === "includeRejected" || key === "activeOnly" ? "boolean" : "string" }]),
  );
}

/** Descriptions the model sees. The executor still validates with Zod, not with this JSON. */
export function toolDefinitions(): readonly ToolDefinition[] {
  const guide = Object.fromEntries(
    toolGuide()
      .split("\n")
      .map((line) => {
        const index = line.indexOf(": ");
        return [line.slice(0, index), line.slice(index + 2)] as const;
      }),
  );
  return (Object.keys(TOOL_SCHEMAS) as ToolName[]).map((name) => ({
    name,
    description: guide[name] ?? name,
    parameters: {
      type: "object",
      properties: propertiesOf(name),
      required: REQUIRED[name],
      additionalProperties: false,
    },
  }));
}
