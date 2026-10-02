import type { SqlDatabase } from "@/core/database";
import { AppError } from "@/core/errors";
import { formatMoney, formatQuantity } from "@/core/format";
import { createUlid } from "@/core/ids";
import { recordAudit } from "@/modules/audit";
import type { CompanyService } from "@/modules/company";
import type { CustomerService } from "@/modules/customers";
import type { CopilotGateway, AdvanceRequest, DocumentPatch, DocumentSearchRequest, LineRequest } from "@/core/copilot/context";
import { CopilotError } from "@/core/copilot/errors";
import type { CompanyView, ConversionView, DocumentListRow, DocumentView, NameMatch, ProductPriceView } from "@/core/copilot/types";
import type { DocumentService } from "@/modules/documents";
import { DocumentValidationError, emptySearch, type CommercialDocument, type DocumentDraftInput } from "@/modules/documents";
import { lineToInput, paiseToInput, versionToInput } from "@/modules/documents/domain/text";
import type { HistoricalService } from "@/modules/historical/services/historical-service";
import type { ProductService } from "@/modules/products";

export interface CopilotServices {
  db: SqlDatabase;
  company: CompanyService;
  customers: CustomerService;
  products: ProductService;
  documents: DocumentService;
  historical: HistoricalService;
}

function failure(error: unknown): never {
  if (error instanceof CopilotError) throw error;
  if (error instanceof DocumentValidationError) {
    const codes = error.fields.map((field) => field.code);
    if (codes.includes("customerRequired")) throw new CopilotError("NOT_FOUND", "copilot.missingCustomer");
    if (codes.includes("quantity")) throw new CopilotError("INVALID_ARGUMENTS", "copilot.invalidQuantity");
    throw new CopilotError("INVALID_ARGUMENTS", "copilot.invalidArguments");
  }
  if (error instanceof AppError) {
    if (error.code === "CUSTOMER_NOT_FOUND") throw new CopilotError("NOT_FOUND", "copilot.missingCustomer");
    if (error.code === "PRODUCT_NOT_FOUND") throw new CopilotError("NOT_FOUND", "copilot.missingProduct");
    if (error.code === "DOCUMENT_NOT_FOUND") throw new CopilotError("NOT_FOUND", "copilot.errors.generic");
    if (error.code === "DOCUMENT_NOT_EDITABLE") throw new CopilotError("NOT_EDITABLE", "copilot.notEditable");
    if (error.code === "CUSTOMER_DUPLICATE_GSTIN") throw new CopilotError("SERVICE", "copilot.duplicateGstin");
    if (error.code === "VALIDATION_FAILED" && error.detail?.includes("gstin")) {
      throw new CopilotError("INVALID_ARGUMENTS", "copilot.errors.gstin");
    }
    throw new CopilotError("SERVICE", "copilot.errors.generic");
  }
  throw new CopilotError("SERVICE", "copilot.errors.generic");
}

async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    failure(error);
  }
}

function viewOf(document: CommercialDocument): DocumentView {
  const totals = document.version.totals;
  return {
    id: document.id,
    type: document.type,
    status: document.status,
    displayNumber: document.displayNumber,
    customerId: document.customerId,
    customerName: document.version.customerName,
    terms: document.version.terms,
    lines: document.version.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      name: line.productName,
      quantityMilli: line.quantityMilli,
      unitPricePaise: line.unitPricePaise,
      approvedPricePaise: line.approvedPricePaise,
      gstRateBp: line.gstRateBp,
    })),
    totals: totals
      ? {
          taxablePaise: totals.taxablePaise,
          cgstPaise: totals.cgstPaise,
          sgstPaise: totals.sgstPaise,
          igstPaise: totals.igstPaise,
          grandTotalPaise: totals.grandTotalPaise,
          totalAdvancePaise: totals.totalAdvancePaise,
          balanceDuePaise: totals.balanceDuePaise,
        }
      : null,
  };
}

/** The copilot's only door into TEKNIC OS. Every write goes through the existing services. */
export function createCopilotGateway(services: CopilotServices): CopilotGateway {
  const { db, company, customers, products, documents, historical } = services;

  function hitFrom(document: Awaited<ReturnType<HistoricalService["get"]>>, fieldKey: string | null) {
    if (!document) return null;
    const field = fieldKey ? document.fields.find((item) => item.key === fieldKey) : document.fields[0];
    return {
      documentId: document.id,
      filename: document.filename,
      evidenceStatus: document.status,
      classification: document.classification,
      documentDate: document.documentDate,
      citation: historical.citation(document, field?.page ?? 1),
      confidence: field?.confidence ?? document.classificationConfidence,
      field: field?.key ?? null,
      value: field?.value ?? null,
      authoritative: false as const,
    };
  }

  async function draft(id: string): Promise<CommercialDocument> {
    const document = await documents.get(id);
    if (document.status !== "DRAFT") throw new CopilotError("NOT_EDITABLE", "copilot.notEditable");
    return document;
  }

  async function replace(id: string, input: DocumentDraftInput): Promise<DocumentView> {
    return viewOf(await documents.updateDraft(id, input));
  }

  return {
    searchCustomers(query) {
      return guard(async () => {
        const rows = await customers.search(query);
        return rows.map((row) => ({ id: row.id, name: row.name, detail: row.billingState }));
      });
    },

    getCustomer(customerId) {
      return guard(async () => {
        const customer = await customers.get(customerId);
        return { id: customer.id, name: customer.name, detail: customer.billingAddress?.state || null };
      });
    },

    searchProducts(query, activeOnly) {
      return guard(async () => {
        const rows = await products.listProductCandidates(query);
        return rows
          .filter((row) => (activeOnly ? row.isActive : true))
          .map((row) => ({ id: row.id, name: row.name, detail: row.hsnSac }));
      });
    },

    getProduct(productId) {
      return guard(async () => {
        const product = await products.findProduct(productId);
        return { id: product.id, name: product.name, detail: product.hsnSac };
      });
    },

    getProductPrice(productId) {
      return guard(async (): Promise<ProductPriceView> => {
        const product = await products.findProduct(productId);
        const approvedPricePaise = await products.resolveCurrentApprovedPrice(productId);
        return { productId, name: product.name, approvedPricePaise, gstRateBp: product.gstRateBp };
      });
    },

    createQuotationDraft(customerId) {
      return guard(async () => {
        const base = await documents.newDraft("QUOTATION");
        return viewOf(await documents.createDraft("QUOTATION", { ...base, customerId }));
      });
    },

    getDocument(documentId) {
      return guard(async () => viewOf(await documents.get(documentId)));
    },

    updateDocument(patch: DocumentPatch) {
      return guard(async () => {
        const document = await draft(patch.documentId);
        const input = versionToInput(document.customerId, document.version);
        return replace(document.id, {
          ...input,
          terms: patch.terms ?? input.terms,
          notes: patch.notes ?? input.notes,
          paymentTerms: patch.paymentTerms ?? input.paymentTerms,
          validUntil: patch.validUntil ?? input.validUntil,
          dueDate: patch.dueDate ?? input.dueDate,
        });
      });
    },

    addDocumentLine(request: LineRequest) {
      return guard(async () => {
        const document = await draft(request.documentId);
        const line = await documents.lineFromProduct(request.productId);
        const discount = request.discount;
        const input = versionToInput(document.customerId, document.version);
        return replace(document.id, {
          ...input,
          lines: [
            ...input.lines,
            {
              ...line,
              quantity: formatQuantity(request.quantityMilliUnits).replace(/,/g, ""),
              unitPrice: request.unitPricePaise === null ? line.unitPrice : paiseToInput(request.unitPricePaise),
              discountKind: discount?.kind ?? "NONE",
              discountValue:
                discount?.kind === "PERCENT"
                  ? (discount.percent ?? "")
                  : discount?.kind === "FIXED" && discount.amountPaise !== undefined
                    ? paiseToInput(discount.amountPaise)
                    : "",
            },
          ],
        });
      });
    },

    removeDocumentLine(documentId, lineId) {
      return guard(async () => {
        const document = await draft(documentId);
        const lines = document.version.lines.filter((line) => line.id !== lineId);
        if (lines.length === document.version.lines.length) throw new CopilotError("NOT_FOUND", "copilot.errors.generic");
        const input = versionToInput(document.customerId, document.version);
        return replace(document.id, { ...input, lines: lines.map(lineToInput) });
      });
    },

    setDocumentCustomer(documentId, customerId) {
      return guard(async () => {
        const document = await draft(documentId);
        return replace(document.id, versionToInput(customerId, document.version));
      });
    },

    setDocumentTerms(documentId, terms) {
      return guard(async () => {
        const document = await draft(documentId);
        const input = versionToInput(document.customerId, document.version);
        return replace(document.id, { ...input, terms });
      });
    },

    setDocumentAdvance(request: AdvanceRequest) {
      return guard(async () => {
        const document = await draft(request.documentId);
        const input = versionToInput(document.customerId, document.version);
        return replace(document.id, {
          ...input,
          advances: [
            ...input.advances,
            { receivedOn: request.receivedOn, amount: paiseToInput(request.amountPaise), reference: request.reference },
          ],
        });
      });
    },

    previewDocument(documentId) {
      return guard(async () => {
        const document = await documents.get(documentId);
        const preview = await documents.preview(versionToInput(document.customerId, document.version));
        const view = viewOf(document);
        const calculation = preview.calculation;
        if (!calculation) return view;
        return {
          ...view,
          totals: {
            taxablePaise: calculation.taxablePaise,
            cgstPaise: calculation.cgstPaise,
            sgstPaise: calculation.sgstPaise,
            igstPaise: calculation.igstPaise,
            grandTotalPaise: calculation.grandTotalPaise,
            totalAdvancePaise: calculation.totalAdvancePaise,
            balanceDuePaise: calculation.balanceDuePaise,
          },
        };
      });
    },

    finalizeDocument(documentId) {
      return guard(async () => viewOf(await documents.finalize(documentId)));
    },

    cancelDocument(documentId, reason) {
      return guard(async () => viewOf(await documents.cancel(documentId, reason)));
    },

    async convertDocument(sourceDocumentId, selections): Promise<ConversionView> {
      try {
        const created = await documents.convert(sourceDocumentId, selections);
        const remaining = await documents.convertibleLines(sourceDocumentId);
        return {
          draft: viewOf(created),
          remaining: remaining.map((line) => ({
            sourceLineId: line.line.id,
            remainingMilli: line.remainingMilli,
            convertedMilli: line.convertedMilli,
          })),
          reservesQuantity: false,
        };
      } catch (error) {
        if (error instanceof DocumentValidationError && error.fields.some((field) => field.code === "overConverted")) {
          const lines = await documents.convertibleLines(sourceDocumentId).catch(() => []);
          const requested = selections[0];
          const line = lines.find((item) => item.line.id === requested?.sourceLineId);
          const quantity = formatQuantity(line?.remainingMilli ?? 0).replace(/,/g, "");
          throw new CopilotError("OVER_CONVERTED", "copilot.overConverted", { quantity });
        }
        failure(error);
      }
    },

    deleteDraft(documentId) {
      return guard(() => documents.deleteDraft(documentId));
    },

    getCompanyProfile() {
      return guard(async (): Promise<CompanyView | null> => {
        const profile = await company.current();
        if (!profile) return null;
        return { legalName: profile.legalName, stateCode: profile.stateCode, hasGstin: profile.gstin !== null && profile.gstin !== "" };
      });
    },

    searchHistorical(request) {
      return guard(async () => {
        const rows = await historical.search({
          mode: request.mode,
          query: request.query,
          type: request.type,
          dateFrom: request.dateFrom,
          dateTo: request.dateTo,
          gstin: null,
          limit: 20,
          offset: 0,
        });
        return rows.flatMap((row) => {
          const hit = hitFrom(row, null);
          return hit ? [hit] : [];
        });
      });
    },

    getHistorical(documentId) {
      return guard(async () => hitFrom(await historical.get(documentId), null));
    },

    findHistoricalPrices(query) {
      return guard(async () => {
        const rows = await historical.prices(query);
        return rows.map((row) => ({
          documentId: row.documentId,
          filename: row.filename,
          evidenceStatus: row.evidenceStatus,
          classification: "UNKNOWN",
          documentDate: row.observedOn,
          citation: `Source: ${row.filename}`,
          confidence: row.confidence,
          field: "unit_price",
          value: formatMoney(row.pricePaise),
          authoritative: false as const,
        }));
      });
    },

    findCustomerHistory(query) {
      return guard(() =>
        historical
          .search({ mode: "keyword", query, type: null, dateFrom: "", dateTo: "", gstin: null, limit: 20, offset: 0 })
          .then((rows) => rows.flatMap((row) => {
            const hit = hitFrom(row, "customer_name");
            return hit ? [hit] : [];
          })),
      );
    },

    findProductHistory(query) {
      return guard(() =>
        historical
          .search({ mode: "keyword", query, type: null, dateFrom: "", dateTo: "", gstin: null, limit: 20, offset: 0 })
          .then((rows) => rows.flatMap((row) => {
            const hit = hitFrom(row, "product_name");
            return hit ? [hit] : [];
          })),
      );
    },

    searchDocuments(request: DocumentSearchRequest) {
      return guard(async (): Promise<readonly DocumentListRow[]> => {
        const rows = await documents.search({ ...emptySearch(), query: request.query, type: request.type, status: request.status });
        return rows.map((row) => ({
          id: row.id,
          type: row.type,
          status: row.status,
          displayNumber: row.displayNumber,
          customerName: row.customerName,
          grandTotalPaise: row.grandTotalPaise,
        }));
      });
    },

    note(tool, entityType, entityId) {
      return guard(() =>
        db.transaction(
          (tx) =>
            recordAudit(tx, {
              id: createUlid(),
              userId: null,
              action: "copilot.action",
              entityType,
              entityId,
              summary: `Copilot used ${tool}`,
              oldValue: null,
              newValue: JSON.stringify({ tool }),
            }),
          { label: "copilot.note" },
        ),
      );
    },
  };
}

export type { NameMatch };
