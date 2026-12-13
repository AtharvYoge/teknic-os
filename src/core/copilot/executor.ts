import { ZodError } from "zod";
import type { CopilotGateway } from "./context";
import { CopilotError } from "./errors";
import { priceIntent } from "./historical-intent";
import { isAllowedTool } from "./permissions";
import { userNamed } from "./resolver";
import { parseToolArguments, type ToolName } from "./toolSchemas";
import type { ConfirmationCard, DocumentView, NameMatch, PreviewCard, ToolCall } from "./types";

export interface TurnState {
  gateway: CopilotGateway;
  userText: string;
  customers: readonly NameMatch[];
  products: readonly NameMatch[];
  confirmed: boolean;
}

export type ToolOutcome =
  | { kind: "result"; tool: ToolName; value: unknown; preview: PreviewCard | null; customers?: readonly NameMatch[]; products?: readonly NameMatch[] }
  | { kind: "confirmation"; confirmation: ConfirmationCard }
  | { kind: "question"; messageKey: "copilot.ambiguousCustomer" | "copilot.ambiguousProduct"; matches: readonly NameMatch[] }
  | { kind: "error"; error: CopilotError };

function decodeArguments(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new CopilotError("INVALID_ARGUMENTS", "copilot.invalidArguments");
  }
}

function previewOf(document: DocumentView): PreviewCard {
  const overridden = document.lines.some(
    (line) => line.approvedPricePaise !== null && line.unitPricePaise !== line.approvedPricePaise,
  );
  return {
    documentId: document.id,
    status: document.status,
    displayNumber: document.displayNumber,
    customerName: document.customerName,
    lines: document.lines.map((line) => ({
      name: line.name,
      quantityMilli: line.quantityMilli,
      unitPricePaise: line.unitPricePaise,
      approvedPricePaise: line.approvedPricePaise,
      gstRateBp: line.gstRateBp,
    })),
    totals: document.totals,
    priceNoteKey: overridden ? "copilot.priceOverride" : document.lines.length > 0 ? "copilot.priceSource" : null,
    priceNoteParams: {},
  };
}

function namedOrAsk(
  id: string,
  matches: readonly NameMatch[],
  userText: string,
  messageKey: "copilot.ambiguousCustomer" | "copilot.ambiguousProduct",
): ToolOutcome | null {
  if (matches.length <= 1) return null;
  const chosen = matches.find((match) => match.id === id);
  if (chosen && userNamed(userText, chosen)) return null;
  return { kind: "question", messageKey, matches };
}

async function run(name: ToolName, args: Record<string, unknown>, state: TurnState): Promise<ToolOutcome> {
  const gateway = state.gateway;
  switch (name) {
    case "search_customers": {
      const parsed = parseToolArguments(name, args);
      const customers = await gateway.searchCustomers(parsed.query);
      return { kind: "result", tool: name, value: customers, preview: null, customers };
    }
    case "get_customer": {
      const parsed = parseToolArguments(name, args);
      const customer = await gateway.getCustomer(parsed.customerId);
      return { kind: "result", tool: name, value: customer, preview: null };
    }
    case "search_products": {
      const parsed = parseToolArguments(name, args);
      const products = await gateway.searchProducts(parsed.query, parsed.activeOnly);
      return { kind: "result", tool: name, value: products, preview: null, products };
    }
    case "get_product": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.getProduct(parsed.productId), preview: null };
    }
    case "get_product_price": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.getProductPrice(parsed.productId), preview: null };
    }
    case "create_quotation_draft": {
      const parsed = parseToolArguments(name, args);
      const blocked = namedOrAsk(parsed.customerId, state.customers, state.userText, "copilot.ambiguousCustomer");
      if (blocked) return blocked;
      const document = await gateway.createQuotationDraft(parsed.customerId);
      await gateway.note(name, "document", document.id);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "get_document": {
      const parsed = parseToolArguments(name, args);
      const document = await gateway.getDocument(parsed.documentId);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "update_document": {
      const parsed = parseToolArguments(name, args);
      const document = await gateway.updateDocument(parsed);
      await gateway.note(name, "document", document.id);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "add_document_line": {
      const parsed = parseToolArguments(name, args);
      const blocked = namedOrAsk(parsed.productId, state.products, state.userText, "copilot.ambiguousProduct");
      if (blocked) return blocked;
      const document = await gateway.addDocumentLine(parsed);
      await gateway.note(name, "document", document.id);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "remove_document_line": {
      const parsed = parseToolArguments(name, args);
      const document = await gateway.removeDocumentLine(parsed.documentId, parsed.lineId);
      await gateway.note(name, "document", document.id);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "set_document_customer": {
      const parsed = parseToolArguments(name, args);
      const blocked = namedOrAsk(parsed.customerId, state.customers, state.userText, "copilot.ambiguousCustomer");
      if (blocked) return blocked;
      const document = await gateway.setDocumentCustomer(parsed.documentId, parsed.customerId);
      await gateway.note(name, "document", document.id);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "set_document_terms": {
      const parsed = parseToolArguments(name, args);
      const document = await gateway.setDocumentTerms(parsed.documentId, parsed.terms);
      await gateway.note(name, "document", document.id);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "set_document_advance": {
      const parsed = parseToolArguments(name, args);
      const document = await gateway.setDocumentAdvance(parsed);
      await gateway.note(name, "document", document.id);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "preview_document": {
      const parsed = parseToolArguments(name, args);
      const document = await gateway.previewDocument(parsed.documentId);
      return { kind: "result", tool: name, value: document, preview: previewOf(document) };
    }
    case "finalize_document":
    case "cancel_document":
    case "delete_document_draft": {
      const parsed = parseToolArguments(name, args);
      if (!state.confirmed) {
        const document = name === "delete_document_draft" ? null : await gateway.getDocument(parsed.documentId);
        return {
          kind: "confirmation",
          confirmation: {
            tool: name,
            titleKey:
              name === "finalize_document"
                ? "copilot.confirmFinalizeTitle"
                : name === "cancel_document"
                  ? "copilot.confirmCancelTitle"
                  : "copilot.confirmDeleteTitle",
            documentId: parsed.documentId,
            preview: document ? previewOf(document) : null,
            args: parsed,
          },
        };
      }
      if (name === "finalize_document") {
        const document = await gateway.finalizeDocument(parsed.documentId);
        await gateway.note(name, "document", document.id);
        return { kind: "result", tool: name, value: document, preview: previewOf(document) };
      }
      if (name === "cancel_document") {
        const cancel = parseToolArguments("cancel_document", args);
        const document = await gateway.cancelDocument(cancel.documentId, cancel.reason);
        await gateway.note(name, "document", document.id);
        return { kind: "result", tool: name, value: document, preview: previewOf(document) };
      }
      await gateway.deleteDraft(parsed.documentId);
      await gateway.note(name, "document", parsed.documentId);
      return { kind: "result", tool: name, value: { deleted: true }, preview: null };
    }
    case "convert_document": {
      const parsed = parseToolArguments(name, args);
      const converted = await gateway.convertDocument(parsed.sourceDocumentId, parsed.selections);
      await gateway.note(name, "document", converted.draft.id);
      return { kind: "result", tool: name, value: converted, preview: previewOf(converted.draft) };
    }
    case "get_company_profile": {
      parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.getCompanyProfile(), preview: null };
    }
    case "search_documents": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.searchDocuments(parsed), preview: null };
    }
    case "search_historical_documents": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.searchHistorical(parsed), preview: null };
    }
    case "get_historical_document": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.getHistorical(parsed.documentId), preview: null };
    }
    case "find_historical_prices": {
      const parsed = parseToolArguments(name, args);
      const rows = await gateway.findHistoricalPrices(parsed.query, parsed.includeRejected ?? false);
      const intent = priceIntent(state.userText);
      return {
        kind: "result",
        tool: name,
        value: rows.map((row) => ({
          ...row,
          questionIntent: intent,
          presentation: intent === "ambiguous" ? "show_both" : intent === "current" ? "current_master" : "historical_evidence",
          historicalAnswersThisQuestion: intent === "historical",
        })),
        preview: null,
      };
    }
    case "find_customer_history": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.findCustomerHistory(parsed.query, parsed.includeRejected ?? false), preview: null };
    }
    case "find_product_history": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.findProductHistory(parsed.query, parsed.includeRejected ?? false), preview: null };
    }
    case "search_inventory": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.searchInventory(parsed.query), preview: null };
    }
    case "inventory_alerts": {
      return { kind: "result", tool: name, value: await gateway.inventoryAlerts(), preview: null };
    }
    case "manufacturing_requirements": {
      const parsed = parseToolArguments(name, args);
      return { kind: "result", tool: name, value: await gateway.manufacturingRequirements(parsed.itemId, parsed.quantityMilli), preview: null };
    }
  }
}

/** Validates the model's arguments, then calls the gateway. Invalid input never reaches a repository. */
export async function executeTool(call: ToolCall, state: TurnState): Promise<ToolOutcome> {
  if (!isAllowedTool(call.name)) {
    return { kind: "error", error: new CopilotError("UNKNOWN_TOOL", "copilot.unknownTool") };
  }
  try {
    const args = decodeArguments(call.arguments);
    return await run(call.name, args as Record<string, unknown>, state);
  } catch (error) {
    if (error instanceof CopilotError) return { kind: "error", error };
    if (error instanceof ZodError) return { kind: "error", error: new CopilotError("INVALID_ARGUMENTS", "copilot.invalidArguments") };
    return { kind: "error", error: new CopilotError("SERVICE", "copilot.errors.generic") };
  }
}
