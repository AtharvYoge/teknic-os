import type { SqlExecutor } from "@/core/database";
import { AppError } from "@/core/errors";
import { businessDateOf } from "@/core/india";
import type { DocumentCalculationResult, TaxContext } from "@/core/money";
import { createCompanyRepository, type CompanyProfile } from "@/modules/company";
import { createCustomerRepository, type Customer } from "@/modules/customers";
import { createProductRepository, toProductSnapshot } from "@/modules/products";
import type { DraftVersionWrite, StoredAdvance, StoredLine } from "../data/document-repository";
import { calculateDraft, resolveDocumentTaxContext } from "../domain/calculation";
import { documentNotEditable } from "../domain/errors";
import {
  emptyDraftInput,
  type CommercialDocument,
  type DocumentDraftInput,
  type DocumentTotals,
  type DocumentType,
  type DraftLineInput,
  type NormalizedDraft,
  type NormalizedLine,
} from "../domain/model";
import { normalizeNumberPart } from "../domain/numbering";
import { paiseToInput } from "../domain/text";
import { DocumentValidationError, parseDraftInput, type FieldError } from "../domain/validation";
import { auditRecord, requireDocument, type DocumentDeps } from "./context";

/** What the editor shows under the lines. Calculated by the engine; null until it can be. */
export interface DraftPreview {
  taxContext: TaxContext | null;
  calculation: DocumentCalculationResult | null;
}

export function totalsOf(result: DocumentCalculationResult): DocumentTotals {
  return {
    subtotalPaise: result.subtotalPaise,
    discountPaise: result.discountPaise,
    taxablePaise: result.taxablePaise,
    cgstPaise: result.cgstPaise,
    sgstPaise: result.sgstPaise,
    igstPaise: result.igstPaise,
    totalTaxPaise: result.totalTaxPaise,
    roundingAdjustmentPaise: result.roundingAdjustmentPaise,
    grandTotalPaise: result.grandTotalPaise,
    totalAdvancePaise: result.totalAdvancePaise,
    balanceDuePaise: result.balanceDuePaise,
  };
}

export function storedLines(
  lines: readonly NormalizedLine[],
  result: DocumentCalculationResult | null,
  idFor: (index: number) => string,
): StoredLine[] {
  return lines.map((line, index) => {
    const calculated = result?.lines[index];
    return {
      id: idFor(index),
      lineNo: index + 1,
      line,
      amounts: calculated
        ? {
            grossPaise: calculated.grossPaise,
            discountPaise: calculated.discountPaise,
            taxablePaise: calculated.taxablePaise,
            cgstPaise: calculated.cgstPaise,
            sgstPaise: calculated.sgstPaise,
            igstPaise: calculated.igstPaise,
            taxPaise: calculated.taxPaise,
            lineTotalPaise: calculated.lineTotalPaise,
          }
        : null,
    };
  });
}

export interface DraftContext {
  company: CompanyProfile | null;
  customer: Customer | null;
  taxContext: TaxContext | null;
}

/** Live company and customer for a draft. Finalization captures them again. */
export async function draftContext(tx: SqlExecutor, draft: NormalizedDraft, fields: FieldError[]): Promise<DraftContext> {
  const company = await createCompanyRepository(tx).loadCurrent();
  let customer: Customer | null = null;
  if (draft.customerId !== null) {
    customer = await createCustomerRepository(tx).load(draft.customerId);
    if (!customer) fields.push({ path: "customer", code: "customerRequired" });
  }
  const taxContext = resolveDocumentTaxContext(company?.stateCode ?? null, draft.placeOfSupplyStateCode, customer?.stateCode ?? null);
  return { company, customer, taxContext };
}

/** Engine result when the draft has lines and a tax context; otherwise null. Engine errors become field errors. */
export function calculateIfPossible(draft: NormalizedDraft, taxContext: TaxContext | null): DocumentCalculationResult | null {
  if (taxContext === null || draft.lines.length === 0) return null;
  return calculateDraft(draft, taxContext);
}

export function draftWrite(draft: NormalizedDraft, context: DraftContext, result: DocumentCalculationResult | null): DraftVersionWrite {
  return {
    documentDate: draft.documentDate,
    validUntil: draft.validUntil,
    dueDate: draft.dueDate,
    paymentTerms: draft.paymentTerms,
    customerReference: draft.customerReference,
    customerReferenceDate: draft.customerReferenceDate,
    internalReference: draft.internalReference,
    placeOfSupplyStateCode: draft.placeOfSupplyStateCode,
    companyStateCode: context.company?.stateCode ?? null,
    taxType: context.taxContext?.taxType ?? null,
    customerName: context.customer?.name ?? null,
    customerGstin: context.customer?.gstin ?? null,
    terms: draft.terms,
    declaration: draft.declaration,
    notes: draft.notes,
    jurisdiction: draft.jurisdiction,
    issuerAddressKind: draft.issuerAddressKind,
    showBankDetails: draft.showBankDetails,
    termsPresentation: draft.termsPresentation,
    roundingAdjustmentPaise: draft.roundingAdjustmentPaise,
    spiral: draft.spiral,
    totals: result ? totalsOf(result) : null,
  };
}

function lineKey(line: NormalizedLine): string {
  return JSON.stringify([
    line.productId,
    line.sourceLineId,
    line.productName,
    line.description,
    line.hsnSac,
    line.unit,
    line.gstRateBp,
    line.quantityMilli,
    line.unitPricePaise,
    line.discount,
  ]);
}

function overridden(line: NormalizedLine): boolean {
  return line.approvedPricePaise !== null && line.approvedPricePaise !== line.unitPricePaise;
}

/**
 * Creates or updates a draft in the caller's transaction, with its audit rows.
 * The caller has already parsed the input; this re-reads the live customer and company.
 */
export async function writeDraft(
  tx: SqlExecutor,
  deps: DocumentDeps,
  type: DocumentType,
  documentId: string | null,
  draft: NormalizedDraft,
  origin: { sourceDocumentId: string } | null = null,
): Promise<CommercialDocument> {
  const repository = deps.repositoryFor(tx);
  const existing = documentId ? await requireDocument(repository, documentId) : null;
  // A finalized document is edited only through its pending revision; it may name another customer.
  const revision = existing?.status === "FINALIZED" && existing.trashedAt === null ? (existing.revision ?? null) : null;
  if (existing && existing.status !== "DRAFT" && !revision) throw documentNotEditable(existing.id, existing.status);
  const documentType = existing?.type ?? type;

  const fields: FieldError[] = [];
  const context = await draftContext(tx, draft, fields);
  if (context.customer && !context.customer.isActive && context.customer.id !== existing?.customerId) {
    fields.push({ path: "customer", code: "customerInactive" });
  }
  if (fields.length > 0) throw new DocumentValidationError(fields);
  const result = calculateIfPossible(draft, context.taxContext);
  const write = draftWrite(draft, context, result);

  const id = existing?.id ?? deps.clock.ulid();
  let versionId: string;
  if (revision) {
    versionId = revision.id;
    await repository.updateDraftVersion(versionId, write);
    // The document row changes customer only when the revision is finalized.
    await repository.setRevisionCustomer(versionId, draft.customerId === existing?.customerId ? null : draft.customerId);
  } else if (existing) {
    versionId = existing.version.id;
    await repository.updateDraftDocument(id, draft.customerId);
    await repository.updateDraftVersion(versionId, write);
  } else {
    versionId = deps.clock.ulid();
    await repository.insertDocument(id, documentType, draft.customerId);
    await repository.insertVersion(versionId, id, 1, write);
    await repository.setCurrentVersion(id, versionId);
  }
  if (!revision) {
    // A revision keeps its number. A draft remembers the chosen part, padded like an automatic number.
    const series = await repository.series(documentType);
    const requested = draft.requestedNumber ?? null;
    await repository.setRequestedNumber(id, requested === null ? null : normalizeNumberPart(requested, series.sequenceDigits));
  }
  await repository.replaceLines(versionId, storedLines(draft.lines, result, () => deps.clock.ulid()));
  const advances: StoredAdvance[] = draft.advances.map((advance, index) => ({
    id: deps.clock.ulid(),
    sortOrder: index + 1,
    advance,
  }));
  await repository.replaceAdvances(versionId, advances);

  const saved = await requireDocument(repository, id);
  if (revision) {
    await deps.audit(
      tx,
      auditRecord(deps, "document.revision_saved", id, "Saved document revision", null, {
        versionId,
        lineCount: draft.lines.length,
      }),
    );
    return saved;
  }
  await auditDraft(tx, deps, existing, saved, draft, origin);
  return saved;
}

async function auditDraft(
  tx: SqlExecutor,
  deps: DocumentDeps,
  existing: CommercialDocument | null,
  saved: CommercialDocument,
  draft: NormalizedDraft,
  origin: { sourceDocumentId: string } | null,
): Promise<void> {
  const summary = {
    type: saved.type,
    customerId: saved.customerId,
    documentDate: saved.version.documentDate,
    lineCount: saved.version.lines.length,
    grandTotalPaise: saved.version.totals?.grandTotalPaise ?? null,
  };
  if (!existing) {
    await deps.audit(
      tx,
      auditRecord(deps, "document.created", saved.id, "Created draft document", null, { ...summary, sourceDocumentId: origin?.sourceDocumentId ?? null }),
    );
  } else {
    const before = existing.version;
    const changed: string[] = [];
    if (existing.customerId !== saved.customerId) {
      changed.push("customer");
      await deps.audit(
        tx,
        auditRecord(deps, "document.customer_changed", saved.id, "Changed document customer", { customerId: existing.customerId }, { customerId: saved.customerId }),
      );
    }
    const beforeLines = before.lines.map(lineKey);
    const afterLines = draft.lines.map(lineKey);
    if (JSON.stringify(beforeLines) !== JSON.stringify(afterLines)) {
      changed.push("lines");
      await deps.audit(
        tx,
        auditRecord(deps, "document.lines_changed", saved.id, "Changed document lines", { lineCount: before.lines.length }, { lineCount: draft.lines.length }),
      );
    }
    const termsBefore = [before.terms, before.declaration, before.notes, before.jurisdiction, before.paymentTerms];
    const termsAfter = [draft.terms, draft.declaration, draft.notes, draft.jurisdiction, draft.paymentTerms];
    if (JSON.stringify(termsBefore) !== JSON.stringify(termsAfter)) {
      changed.push("terms");
      await deps.audit(tx, auditRecord(deps, "document.terms_changed", saved.id, "Changed document terms", null, null));
    }
    const advancesBefore = before.advances.map((advance) => [advance.receivedOn, advance.amountPaise, advance.reference]);
    const advancesAfter = draft.advances.map((advance) => [advance.receivedOn, advance.amountPaise, advance.reference]);
    if (JSON.stringify(advancesBefore) !== JSON.stringify(advancesAfter)) {
      changed.push("advances");
      await deps.audit(
        tx,
        auditRecord(
          deps,
          "document.advances_changed",
          saved.id,
          "Changed document advances",
          { totalAdvancePaise: before.totals?.totalAdvancePaise ?? null, count: before.advances.length },
          { totalAdvancePaise: saved.version.totals?.totalAdvancePaise ?? null, count: draft.advances.length },
        ),
      );
    }
    if (before.placeOfSupplyStateCode !== draft.placeOfSupplyStateCode) {
      changed.push("tax");
      await deps.audit(
        tx,
        auditRecord(
          deps,
          "document.tax_changed",
          saved.id,
          "Changed place of supply",
          { placeOfSupplyStateCode: before.placeOfSupplyStateCode },
          { placeOfSupplyStateCode: draft.placeOfSupplyStateCode },
        ),
      );
    }
    await deps.audit(tx, auditRecord(deps, "document.updated", saved.id, "Edited draft document", null, { ...summary, changed }));
  }

  const previous = new Set((existing?.version.lines ?? []).filter(overridden).map(lineKey));
  for (const line of saved.version.lines) {
    if (!overridden(line) || previous.has(lineKey(line))) continue;
    await deps.audit(
      tx,
      auditRecord(
        deps,
        "document.price_changed",
        saved.id,
        "Document price differs from the approved price",
        { approvedPricePaise: line.approvedPricePaise },
        { lineNo: line.lineNo, productId: line.productId, unitPricePaise: line.unitPricePaise },
      ),
    );
  }
}

/**
 * New-document defaults: today's business date in India and the company's text, copied (not
 * linked). Terms are the defaults for `type`. Later edits to the defaults never reach this draft.
 */
export async function draftDefaults(deps: DocumentDeps, type: DocumentType): Promise<DocumentDraftInput> {
  const company = await deps.db.transaction((tx) => createCompanyRepository(tx).loadCurrent(), { label: "document.defaults" });
  const input = emptyDraftInput(businessDateOf(new Date(deps.clock.now())));
  const text = company?.documentText;
  return {
    ...input,
    terms: company?.termsByType[type] ?? "",
    declaration: text?.declaration ?? "",
    notes: text?.notes ?? "",
    jurisdiction: text?.jurisdiction ?? "",
    issuerAddressKind: company?.defaultAddressKind ?? "",
  };
}

/** A new line from the product master: the product snapshot is copied now, and not linked afterwards. */
export async function lineFromProduct(deps: DocumentDeps, productId: string): Promise<DraftLineInput> {
  const product = await deps.db.transaction((tx) => createProductRepository(tx).load(productId), { label: "document.line_from_product" });
  if (!product) throw new AppError("PRODUCT_NOT_FOUND", "errors.productNotFound", { detail: productId });
  if (!product.isActive) throw new DocumentValidationError([{ path: "product", code: "productInactive" }]);
  const snapshot = toProductSnapshot(product, deps.clock.now());
  return {
    productId: snapshot.productId,
    sourceLineId: null,
    productName: snapshot.name,
    description: snapshot.description,
    hsnSac: snapshot.hsnSac,
    unit: snapshot.unit,
    approvedPricePaise: snapshot.pricePaise,
    gstRateBp: snapshot.gstRateBp,
    quantity: "1",
    unitPrice: snapshot.pricePaise === null ? "" : paiseToInput(snapshot.pricePaise),
    discountKind: "NONE",
    discountValue: "",
  };
}

/** Parses and calculates without writing. The editor's summary comes from here, never from React arithmetic. */
export async function previewDraft(deps: DocumentDeps, input: DocumentDraftInput): Promise<DraftPreview> {
  const draft = parseDraftInput(input);
  return deps.db.transaction(
    async (tx) => {
      const fields: FieldError[] = [];
      const context = await draftContext(tx, draft, fields);
      if (fields.length > 0) throw new DocumentValidationError(fields);
      return { taxContext: context.taxContext, calculation: calculateIfPossible(draft, context.taxContext) };
    },
    { label: "document.preview" },
  );
}
