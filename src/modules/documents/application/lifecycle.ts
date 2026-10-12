import type { SqlExecutor } from "@/core/database";
import { fiscalYearOf } from "@/core/india";
import { createCompanyRepository, toIssuerSnapshot } from "@/modules/company";
import { createCustomerRepository, toCustomerSnapshot } from "@/modules/customers";
import type { DocumentRepository } from "../data/document-repository";
import { calculateDraft, resolveDocumentTaxContext } from "../domain/calculation";
import { conversionInvalid, documentCannotBeCancelled, documentNotEditable, documentNotTrashable } from "../domain/errors";
import type { CommercialDocument } from "../domain/model";
import { formatDisplayNumber } from "../domain/numbering";
import { TERMS_QR_MAX_BYTES, termsQrText, utf8Length } from "../domain/terms-qr";
import { DocumentValidationError, type FieldError } from "../domain/validation";
import { auditRecord, requireDocument, type DocumentDeps } from "./context";
import { storedLines, totalsOf } from "./drafts";

/**
 * A converted document may not take more of a source line than is left.
 * Only finalized, non-cancelled documents count; drafts reserve nothing.
 */
export async function assertWithinSource(
  repository: DocumentRepository,
  document: CommercialDocument,
  fields: FieldError[],
): Promise<void> {
  for (const related of document.sources) {
    const source = await requireDocument(repository, related.id);
    if (source.status !== "FINALIZED") throw conversionInvalid(`Source ${source.id} is ${source.status}.`);
    const converted = await repository.convertedQuantities(source.version.id, document.id);
    const requested = new Map<string, number>();
    document.version.lines.forEach((line, index) => {
      if (line.sourceLineId === null) return;
      const sourceLine = source.version.lines.find((item) => item.id === line.sourceLineId);
      if (!sourceLine) return;
      const total = (requested.get(line.sourceLineId) ?? 0) + line.quantityMilli;
      requested.set(line.sourceLineId, total);
      if ((converted.get(line.sourceLineId) ?? 0) + total > sourceLine.quantityMilli) {
        fields.push({ path: `lines.${String(index)}.quantity`, code: "overConverted" });
      }
    });
  }
}

/**
 * validate → capture issuer and customer snapshots → calculate → allocate number → seal the version
 * → audit, all in one transaction. Nothing slow happens here: no PDF, no files, no network.
 */
export async function finalizeDocument(deps: DocumentDeps, id: string): Promise<CommercialDocument> {
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const document = await requireDocument(repository, id);
      if (document.status !== "DRAFT") throw documentNotEditable(id, document.status);
      const version = document.version;

      const fields: FieldError[] = [];
      const company = await createCompanyRepository(tx).loadCurrent();
      if (!company) fields.push({ path: "issuer", code: "issuerRequired" });
      else if (company.stateCode === null) fields.push({ path: "issuer", code: "issuerState" });
      if (company && document.type === "TAX_INVOICE" && company.gstin === null) fields.push({ path: "issuer", code: "issuerGstin" });

      const customer = document.customerId ? await createCustomerRepository(tx).load(document.customerId) : null;
      if (!customer) fields.push({ path: "customer", code: "customerRequired" });
      else if (customer.stateCode === null && version.placeOfSupplyStateCode === null) {
        fields.push({ path: "customer", code: "customerState" });
      }
      if (version.lines.length === 0) fields.push({ path: "lines", code: "noLines" });
      await assertWithinSource(repository, document, fields);
      if (fields.length > 0 || !company || !customer) throw new DocumentValidationError(fields);

      const taxContext = resolveDocumentTaxContext(company.stateCode, version.placeOfSupplyStateCode, customer.stateCode);
      if (!taxContext) throw new DocumentValidationError([{ path: "placeOfSupply", code: "placeOfSupply" }]);
      const result = calculateDraft(
        { lines: version.lines, advances: version.advances, roundingAdjustmentPaise: version.roundingAdjustmentPaise },
        taxContext,
      );

      const finalizedAt = deps.clock.now();
      const issuer = toIssuerSnapshot(
        company,
        finalizedAt,
        version.issuerAddressKind,
        document.type,
        version.showBankDetails,
        version.termsPresentation,
      );
      const buyer = toCustomerSnapshot(customer, finalizedAt);
      const fiscalYear = fiscalYearOf(version.documentDate);
      const series = await repository.series(document.type);
      const sequence = await repository.allocateSequence(document.type, fiscalYear);
      const displayNumber = formatDisplayNumber(series, fiscalYear, sequence);

      // QR mode seals the version's own terms with its number. Terms that do not fit are refused
      // (the transaction rolls back, the number included), never shortened.
      const termsQr = issuer.termsPresentation === "QR" && version.terms?.trim() ? termsQrText(displayNumber, version.terms) : null;
      if (termsQr !== null && utf8Length(termsQr) > TERMS_QR_MAX_BYTES) {
        throw new DocumentValidationError([{ path: "terms", code: "termsTooLongForQr" }]);
      }

      await repository.replaceLines(
        version.id,
        storedLines(version.lines, result, (index) => version.lines[index]?.id ?? deps.clock.ulid()),
      );
      await repository.sealVersion(version.id, {
        issuerSnapshot: JSON.stringify(issuer),
        customerSnapshot: JSON.stringify(buyer),
        customerName: customer.name,
        customerGstin: customer.gstin,
        companyStateCode: taxContext.companyStateCode,
        placeOfSupplyStateCode: taxContext.customerStateCode,
        taxType: taxContext.taxType,
        totals: totalsOf(result),
        finalizedAt,
        termsQr,
      });
      await repository.markFinalized(id, fiscalYear, sequence, displayNumber);

      await deps.audit(
        tx,
        auditRecord(deps, "document.number_allocated", id, "Allocated document number", null, {
          type: document.type,
          fiscalYear,
          sequence,
          displayNumber,
        }),
      );
      await deps.audit(
        tx,
        auditRecord(deps, "document.finalized", id, "Finalized document", { status: "DRAFT" }, {
          status: "FINALIZED",
          displayNumber,
          customerId: customer.id,
          taxType: taxContext.taxType,
          taxablePaise: result.taxablePaise,
          totalTaxPaise: result.totalTaxPaise,
          grandTotalPaise: result.grandTotalPaise,
          totalAdvancePaise: result.totalAdvancePaise,
        }),
      );
      return requireDocument(repository, id);
    },
    { label: "document.finalize" },
  );
}

export async function cancelDocument(deps: DocumentDeps, id: string, reason: string): Promise<CommercialDocument> {
  const text = reason.trim();
  if (text === "") throw new DocumentValidationError([{ path: "cancellationReason", code: "required" }]);
  if (text.length > 500) throw new DocumentValidationError([{ path: "cancellationReason", code: "tooLong" }]);
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const document = await requireDocument(repository, id);
      if (document.status !== "FINALIZED") throw documentCannotBeCancelled(id, document.status);
      await repository.markCancelled(id, text, deps.clock.now());
      await deps.audit(
        tx,
        auditRecord(deps, "document.cancelled", id, "Cancelled document", { status: "FINALIZED" }, {
          status: "CANCELLED",
          displayNumber: document.displayNumber,
          reason: text,
        }),
      );
      return requireDocument(repository, id);
    },
    { label: "document.cancel" },
  );
}

/** Only a draft, which never had a number, may be deleted. The audit row keeps the fact. */
export async function deleteDraft(deps: DocumentDeps, id: string): Promise<void> {
  await deps.db.transaction(
    async (tx: SqlExecutor) => {
      const repository = deps.repositoryFor(tx);
      const document = await requireDocument(repository, id);
      if (document.status !== "DRAFT") throw documentNotEditable(id, document.status);
      await repository.deleteDraft(id);
      await deps.audit(
        tx,
        auditRecord(deps, "document.draft_deleted", id, "Deleted draft document", {
          type: document.type,
          customerId: document.customerId,
          lineCount: document.version.lines.length,
        }, null),
      );
    },
    { label: "document.delete_draft" },
  );
}

/**
 * Hides an issued document from ordinary lists. The document, its number, versions, conversions and
 * audit history are untouched; only a document_trash row is added. Drafts are deleted instead.
 */
export async function moveToTrash(deps: DocumentDeps, id: string): Promise<CommercialDocument> {
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const document = await requireDocument(repository, id);
      if (document.status === "DRAFT" || document.trashedAt !== null) {
        throw documentNotTrashable(id, document.trashedAt === null ? document.status : "TRASHED");
      }
      const at = deps.clock.now();
      await repository.trash(id, at, deps.actor?.id ?? null);
      await deps.audit(
        tx,
        auditRecord(deps, "document.trashed", id, "Moved document to Trash", null, {
          status: document.status,
          displayNumber: document.displayNumber,
        }),
      );
      return requireDocument(repository, id);
    },
    { label: "document.trash" },
  );
}

export async function restoreFromTrash(deps: DocumentDeps, id: string): Promise<CommercialDocument> {
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const document = await requireDocument(repository, id);
      if (document.trashedAt === null) return document;
      await repository.restore(id);
      await deps.audit(
        tx,
        auditRecord(deps, "document.restored", id, "Restored document from Trash", { trashedAt: document.trashedAt }, {
          status: document.status,
          displayNumber: document.displayNumber,
        }),
      );
      return requireDocument(repository, id);
    },
    { label: "document.restore" },
  );
}
