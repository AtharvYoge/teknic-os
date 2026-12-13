import type { SqlDatabase } from "@/core/database";
import { AppError } from "@/core/errors";
import { formatMoney, formatQuantity } from "@/core/format";
import { createUlid } from "@/core/ids";
import { recordAudit } from "@/modules/audit";
import type { CompanyService } from "@/modules/company";
import type { CustomerService } from "@/modules/customers";
import type { CopilotGateway, AdvanceRequest, DocumentPatch, DocumentSearchRequest, LineRequest } from "@/core/copilot/context";
import { CopilotError } from "@/core/copilot/errors";
import { masterDiscrepancy, selectEvidence } from "@/core/copilot/historical-intent";
import type { CompanyView, ConversionView, CurrentMasterView, DocumentListRow, DocumentView, HistoricalHit, NameMatch, ProductPriceView } from "@/core/copilot/types";
import type { DocumentService } from "@/modules/documents";
import { DocumentValidationError, emptySearch, type CommercialDocument, type DocumentDraftInput } from "@/modules/documents";
import { lineToInput, paiseToInput, versionToInput } from "@/modules/documents/domain/text";
import type { EvidenceDocument, HistoricalFieldKey } from "@/modules/historical/domain/model";
import { observedPaise } from "@/modules/historical/extraction/fields";
import type { HistoricalService } from "@/modules/historical/services/historical-service";
import type { InventoryService } from "@/modules/inventory";
import type { ProductService } from "@/modules/products";

export interface CopilotServices {
  db: SqlDatabase;
  company: CompanyService;
  customers: CustomerService;
  products: ProductService;
  documents: DocumentService;
  historical: HistoricalService;
  inventory?: InventoryService;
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
    if (error.code === "NOT_AUTHORIZED") throw new CopilotError("NOT_ALLOWED", "copilot.notAllowed");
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

  function fieldOf(document: EvidenceDocument, key: HistoricalFieldKey) {
    return document.fields.find((item) => item.key === key) ?? null;
  }

  function evidenceHit(document: EvidenceDocument, focus: HistoricalFieldKey | null, pricePaise: number | null): HistoricalHit {
    const field = focus ? fieldOf(document, focus) : fieldOf(document, "document_number");
    const page = field?.page ?? null;
    const printedPrice = fieldOf(document, "unit_price")?.value ?? null;
    const observedPrice = pricePaise ?? (printedPrice ? observedPaise(printedPrice) : null);
    return {
      documentId: document.id,
      documentNumber: document.documentNumber,
      filename: document.filename,
      source: document.filename,
      evidenceStatus: document.status,
      reliability: document.status === "VERIFIED" ? "verified" : "unverified",
      classification: document.classification,
      documentDate: document.documentDate,
      observedDate: document.documentDate,
      citation: historical.citation(document, page),
      page,
      provenanceComplete: document.documentNumber !== null && document.documentDate !== null && page !== null,
      confidence: field?.confidence ?? document.classificationConfidence,
      field: field?.key ?? null,
      value: field?.value ?? null,
      observedValue: field?.value ?? null,
      pricePaise: observedPrice,
      customer: fieldOf(document, "customer_name")?.value ?? null,
      product: fieldOf(document, "product_name")?.value ?? null,
      fields: document.fields.map((item) => ({
        field: item.key,
        observedValue: item.value,
        confidence: item.confidence,
        page: item.page,
        fieldStatus: item.fieldStatus,
        authoritative: false as const,
      })),
      currentCustomer: null,
      currentProduct: null,
      customerResolution: "none",
      productResolution: "none",
      candidateCustomerNames: [],
      candidateProductNames: [],
      discrepancy: null,
      authoritative: false,
    };
  }

  function customerMaster(customer: { id: string; name: string; gstin: string | null; billingAddress: { line1: string | null } | null }): CurrentMasterView {
    return {
      kind: "customer",
      id: customer.id,
      name: customer.name,
      authoritative: true,
      gstin: customer.gstin,
      address: customer.billingAddress?.line1 ?? null,
      approvedPricePaise: null,
      gstRateBp: null,
      description: null,
    };
  }

  async function customerById(id: string): Promise<{ master: CurrentMasterView | null; resolution: "unique" | "none"; names: readonly string[] }> {
    const customer = await customers.get(id).catch(() => null);
    if (!customer) return { master: null, resolution: "none", names: [] };
    return { master: customerMaster(customer), resolution: "unique", names: [] };
  }

  async function customerByName(name: string | null): Promise<{ master: CurrentMasterView | null; resolution: HistoricalHit["customerResolution"]; names: readonly string[] }> {
    if (!name || name.trim().length < 3) return { master: null, resolution: "none", names: [] };
    const hits = await customers.search(name);
    const matched = historical.suggestions(name, hits.map((item) => ({ id: item.id, name: item.name })));
    const only = matched.length === 1 ? matched[0] : null;
    if (!only) return { master: null, resolution: matched.length > 1 ? "ambiguous" : "none", names: matched.map((item) => item.name) };
    return customerById(only.id);
  }

  async function productById(id: string): Promise<{ master: CurrentMasterView | null; resolution: "unique" | "none"; names: readonly string[] }> {
    const product = await products.findProduct(id).catch(() => null);
    if (!product) return { master: null, resolution: "none", names: [] };
    const approvedPricePaise = await products.resolveCurrentApprovedPrice(id).catch(() => null);
    return {
      master: {
        kind: "product",
        id: product.id,
        name: product.name,
        authoritative: true,
        gstin: null,
        address: null,
        approvedPricePaise,
        gstRateBp: product.gstRateBp,
        description: product.description,
      },
      resolution: "unique",
      names: [],
    };
  }

  async function productByName(name: string | null): Promise<{ master: CurrentMasterView | null; resolution: HistoricalHit["productResolution"]; names: readonly string[] }> {
    if (!name || name.trim().length < 3) return { master: null, resolution: "none", names: [] };
    const hits = await products.listProductCandidates(name);
    const matched = historical.suggestions(name, hits.map((item) => ({ id: item.id, name: item.name })));
    const only = matched.length === 1 ? matched[0] : null;
    if (!only) return { master: null, resolution: matched.length > 1 ? "ambiguous" : "none", names: matched.map((item) => item.name) };
    return productById(only.id);
  }

  async function decorate(document: EvidenceDocument, focus: HistoricalFieldKey | null, linkedProductId: string | null, pricePaise: number | null): Promise<HistoricalHit> {
    const hit = evidenceHit(document, focus, pricePaise);
    const links = await historical.links(document.id);
    const customerLink = links.find((link) => link.entityType === "customer");
    const productLink = links.find((link) => link.entityType === "product");
    const customer = customerLink ? await customerById(customerLink.entityId) : await customerByName(hit.customer);
    const linkedId = linkedProductId ?? productLink?.entityId ?? null;
    const product = linkedId ? await productById(linkedId) : await productByName(hit.product);
    const historicalTax = fieldOf(document, "tax_rate")?.value ?? null;
    const historicalAddress = fieldOf(document, "customer_address")?.value ?? null;
    const historicalGstin = fieldOf(document, "customer_gstin")?.value ?? null;
    return {
      ...hit,
      currentCustomer: customer.master,
      currentProduct: product.master,
      customerResolution: customer.resolution,
      productResolution: product.resolution,
      candidateCustomerNames: customer.names,
      candidateProductNames: product.names,
      discrepancy: masterDiscrepancy({
        historicalGstin,
        currentGstin: customer.master?.gstin ?? null,
        historicalAddress,
        currentAddress: customer.master?.address ?? null,
        historicalDescription: hit.product,
        currentDescription: product.master?.description ?? null,
        historicalPricePaise: hit.pricePaise,
        currentPricePaise: product.master?.approvedPricePaise ?? null,
        historicalTax,
        currentTaxBp: product.master?.gstRateBp ?? null,
      }),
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
          limit: 50,
          offset: 0,
        });
        const visible = selectEvidence(rows.map((row) => ({ ...row, evidenceStatus: row.status })), request.includeRejected ?? false).slice(0, 20);
        const hits: HistoricalHit[] = [];
        for (const row of visible) hits.push(await decorate(row, "document_number", null, null));
        return hits;
      });
    },

    getHistorical(documentId) {
      return guard(async () => {
        const document = await historical.get(documentId);
        if (!document) return null;
        return decorate(document, "document_number", null, null);
      });
    },

    findHistoricalPrices(query, includeRejected = false) {
      return guard(async () => {
        const rows = selectEvidence(await historical.prices(query), includeRejected).slice(0, 20);
        const hits: HistoricalHit[] = [];
        for (const row of rows) {
          const document = await historical.get(row.documentId);
          if (!document) {
            hits.push({
              documentId: row.documentId,
              documentNumber: null,
              filename: row.filename,
              source: row.filename,
              evidenceStatus: row.evidenceStatus,
              reliability: row.evidenceStatus === "VERIFIED" ? "verified" : "unverified",
              classification: "UNKNOWN",
              documentDate: row.observedOn,
              observedDate: row.observedOn,
              citation: `Source: ${row.filename}`,
              page: null,
              provenanceComplete: false,
              confidence: row.confidence,
              field: "unit_price",
              value: formatMoney(row.pricePaise),
              observedValue: formatMoney(row.pricePaise),
              pricePaise: row.pricePaise,
              customer: null,
              product: row.productLabel,
              fields: [],
              currentCustomer: null,
              currentProduct: null,
              customerResolution: "none",
              productResolution: "none",
              candidateCustomerNames: [],
              candidateProductNames: [],
              discrepancy: null,
              authoritative: false,
            });
            continue;
          }
          const hit = await decorate(document, "unit_price", row.productId, row.pricePaise);
          const printed = hit.observedValue ?? formatMoney(row.pricePaise);
          hits.push({ ...hit, value: printed, observedValue: printed, pricePaise: row.pricePaise, confidence: hit.confidence ?? row.confidence });
        }
        return hits;
      });
    },

    findCustomerHistory(query, includeRejected = false) {
      return guard(async () => {
        const rows = await historical.search({ mode: "keyword", query, type: null, dateFrom: "", dateTo: "", gstin: null, limit: 50, offset: 0 });
        const visible = selectEvidence(rows.map((row) => ({ ...row, evidenceStatus: row.status })), includeRejected).slice(0, 20);
        const hits: HistoricalHit[] = [];
        for (const row of visible) hits.push(await decorate(row, "customer_name", null, null));
        return hits;
      });
    },

    searchInventory(query: string) {
      return guard(async () => {
        if (!services.inventory) throw new CopilotError("NOT_CONFIGURED", "copilot.inventoryUnavailable");
        const rows = await services.inventory.listItems({ search: query, limit: 20 });
        return rows.map((row) => ({
          id: row.id,
          sku: row.sku,
          name: row.name,
          unit: row.unitCode,
          onHandMilli: row.onHandMilli,
          reservedMilli: row.reservedMilli,
          availableMilli: row.availableMilli,
          incomingMilli: row.incomingMilli,
          supplierName: row.supplierName,
        }));
      });
    },

    inventoryAlerts() {
      return guard(async () => {
        if (!services.inventory) throw new CopilotError("NOT_CONFIGURED", "copilot.inventoryUnavailable");
        const rows = await services.inventory.alerts();
        return rows.map((row) => ({
          kind: row.kind,
          severity: row.severity,
          sku: row.sku,
          name: row.name,
          detail: row.detail,
          acknowledged: row.acknowledged,
        }));
      });
    },

    manufacturingRequirements(itemId: string, quantityMilli: number) {
      return guard(async () => {
        if (!services.inventory) throw new CopilotError("NOT_CONFIGURED", "copilot.inventoryUnavailable");
        const lines = await services.inventory.requirements(itemId, quantityMilli);
        return lines.map((line) => ({
          sku: line.sku,
          name: line.name,
          unit: line.unitCode,
          requiredMilli: line.requiredMilli,
          availableMilli: line.availableMilli,
          incomingMilli: line.incomingMilli,
          shortageMilli: line.shortageMilli,
          supplierName: line.supplierName,
        }));
      });
    },

    findProductHistory(query, includeRejected = false) {
      return guard(async () => {
        const rows = await historical.search({ mode: "keyword", query, type: null, dateFrom: "", dateTo: "", gstin: null, limit: 50, offset: 0 });
        const visible = selectEvidence(rows.map((row) => ({ ...row, evidenceStatus: row.status })), includeRejected).slice(0, 20);
        const hits: HistoricalHit[] = [];
        for (const row of visible) hits.push(await decorate(row, "product_name", null, null));
        return hits;
      });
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
