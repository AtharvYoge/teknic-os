import type { SqlExecutor } from "@/core/database";
import { fiscalYearOf } from "@/core/india";
import { createCompanyRepository, toIssuerSnapshot } from "@/modules/company";
import { createCustomerRepository, toCustomerSnapshot } from "@/modules/customers";
import type { DocumentRepository } from "../data/document-repository";
import { calculateDraft, resolveDocumentTaxContext } from "../domain/calculation";
import { conversionInvalid, documentCannotBeCancelled, documentNotEditable, documentNotTrashable } from "../domain/errors";
import type { CommercialDocument } from "../domain/model";
import { formatDisplayNumber } from "../domain/numbering";
import { isTermsUrl, termsSha256 } from "../domain/terms-qr";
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
      const captured = toIssuerSnapshot(
        company,
        finalizedAt,
        version.issuerAddressKind,
        document.type,
        version.showBankDetails,
        version.termsPresentation,
      );
      // QR mode prints the type's terms link, captured now with the exact terms text and its hash.
      // Without a usable link (or without terms) the document prints the full terms page instead.
      const hasTerms = Boolean(version.terms?.trim());
      const link = captured.termsUrl ?? null;
      const qrLink = captured.termsPresentation === "QR" && hasTerms && link !== null && isTermsUrl(link) ? link : null;
      const issuer = {
        ...captured,
        termsPresentation: captured.termsPresentation === "QR" && qrLink === null ? ("PAGE" as const) : captured.termsPresentation,
        termsSha256: hasTerms ? termsSha256(version.terms ?? "") : null,
      };
      const buyer = toCustomerSnapshot(customer, finalizedAt);
      const fiscalYear = fiscalYearOf(version.documentDate);
      const series = await repository.series(document.type);
      const sequence = await repository.allocateSequence(document.type, fiscalYear);
      const displayNumber = formatDisplayNumber(series, fiscalYear, sequence);

      const termsQr = qrLink;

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

/** What the owner asked for when restoring: give the document this sequence number first. */
export interface RenumberRequest {
  sequence: number;
}

/**
 * The checks for a renumber, with nothing written. The number must be a whole number of 1 or more
 * that no other document of this type and fiscal year holds. Documents in Trash still hold theirs
 * (the unique indexes count them), so they are reported separately. Returns null when the number
 * is the document's own, which is an ordinary restore.
 */
async function checkRenumber(
  repository: DocumentRepository,
  document: CommercialDocument,
  request: RenumberRequest,
): Promise<{ sequence: number; displayNumber: string; fiscalYear: string } | null> {
  if (document.trashedAt === null || document.status === "DRAFT" || document.fiscalYear === null || document.sequenceNumber === null) {
    throw documentNotTrashable(document.id, document.trashedAt === null ? document.status : "TRASHED");
  }
  if (!Number.isSafeInteger(request.sequence) || request.sequence < 1 || request.sequence > MAX_RENUMBER) {
    throw new DocumentValidationError([{ path: "newSequence", code: "sequence" }]);
  }
  if (request.sequence === document.sequenceNumber) return null;
  const series = await repository.series(document.type);
  const displayNumber = formatDisplayNumber(series, document.fiscalYear, request.sequence);
  const holder = await repository.numberHolder(document.type, document.fiscalYear, request.sequence, displayNumber, document.id);
  if (holder) {
    throw new DocumentValidationError([{ path: "newSequence", code: holder.trashed ? "renumberHeldByTrash" : "renumberTaken" }]);
  }
  return { sequence: request.sequence, displayNumber, fiscalYear: document.fiscalYear };
}

/** Largest number the owner may enter; keeps the printed number far inside its 60 characters. */
export const MAX_RENUMBER = 999_999_999;

/** Read-only check run before any file is touched. Throws `DocumentValidationError` when the number is not allowed. */
export async function validateRenumber(deps: DocumentDeps, id: string, request: RenumberRequest): Promise<void> {
  await deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      await checkRenumber(repository, await requireDocument(repository, id), request);
    },
    { label: "document.renumber_check" },
  );
}

/**
 * Takes a document out of Trash. With `renumber` it is given another number first, in the same
 * transaction: audit row (old → new, who, when), the number change (allowed by the database only for
 * a document in Trash that has that audit row), a raise of the counter past the new number, then the
 * restore. Any failure rolls all of it back. The version, lines and snapshots are never touched; the
 * number lives only on the document row.
 */
export async function restoreFromTrash(deps: DocumentDeps, id: string, renumber?: RenumberRequest): Promise<CommercialDocument> {
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const document = await requireDocument(repository, id);
      if (document.trashedAt === null) {
        if (renumber) throw documentNotTrashable(id, document.status);
        return document;
      }
      const change = renumber ? await checkRenumber(repository, document, renumber) : null;
      if (change) {
        const counter = (await repository.sequences(change.fiscalYear)).find((item) => item.documentType === document.type);
        const next = counter?.nextSequence ?? 1;
        // A number at or above the counter would be issued again later: move the counter past it.
        // The counter never goes down; numbers skipped by a jump are never issued.
        const raisedTo = change.sequence >= next ? change.sequence + 1 : null;
        await deps.audit(
          tx,
          auditRecord(
            deps,
            "document.renumbered",
            id,
            "Changed the document number while restoring it from Trash",
            { displayNumber: document.displayNumber, sequence: document.sequenceNumber },
            {
              displayNumber: change.displayNumber,
              sequence: change.sequence,
              fiscalYear: change.fiscalYear,
              type: document.type,
              nextSequenceRaisedTo: raisedTo,
            },
          ),
        );
        await repository.renumber(id, change.sequence, change.displayNumber);
        if (raisedTo !== null) await repository.setNextSequence(document.type, change.fiscalYear, raisedTo);
      }
      await repository.restore(id);
      await deps.audit(
        tx,
        auditRecord(deps, "document.restored", id, "Restored document from Trash", { trashedAt: document.trashedAt }, {
          status: document.status,
          displayNumber: change?.displayNumber ?? document.displayNumber,
        }),
      );
      return requireDocument(repository, id);
    },
    { label: "document.restore" },
  );
}
