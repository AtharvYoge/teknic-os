import type { SqlExecutor } from "@/core/database";
import { fiscalYearOf } from "@/core/india";
import { createCompanyRepository, toIssuerSnapshot } from "@/modules/company";
import { createCustomerRepository, toCustomerSnapshot } from "@/modules/customers";
import { captureDesignSnapshot } from "@/modules/designer";
import type { DocumentRepository } from "../data/document-repository";
import { calculateDraft, resolveDocumentTaxContext } from "../domain/calculation";
import { conversionInvalid, documentCannotBeCancelled, documentNotEditable, documentNotTrashable } from "../domain/errors";
import type { CommercialDocument } from "../domain/model";
import { MAX_SEQUENCE, formatDisplayNumber } from "../domain/numbering";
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
  return deps.db.transaction((tx) => finalizeWithin(deps, tx, id), { label: "document.finalize" });
}

/**
 * The finalize steps on an open transaction. Draft preview runs exactly these steps and then
 * rolls the transaction back, so a preview is laid out from the same snapshots, totals and next
 * number a real finalize would produce, while nothing (number, status, audit) is kept.
 */
export async function finalizeWithin(deps: DocumentDeps, tx: SqlExecutor, id: string): Promise<CommercialDocument> {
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
    designSnapshot: await captureDesignSnapshot(tx, document.type, version.spiral ? "SPIRAL" : "STANDARD"),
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
 * Puts an issued document in Trash: adds a document_trash row and records the move with the number it
 * held. The number itself is released by `releaseDocumentNumber`, after the document's PDFs (named by
 * that number) have been removed. Drafts are deleted instead.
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
        auditRecord(
          deps,
          "document.trashed",
          id,
          "Moved document to Trash",
          { displayNumber: document.displayNumber, sequence: document.sequenceNumber },
          { status: document.status, numberReleased: false },
        ),
      );
      return requireDocument(repository, id);
    },
    { label: "document.trash" },
  );
}

/** Writes the audit row for a released number and swaps the number for its placeholder (inside `tx`). */
async function releaseInTransaction(
  deps: DocumentDeps,
  tx: SqlExecutor,
  repository: DocumentRepository,
  document: CommercialDocument,
): Promise<void> {
  await deps.audit(
    tx,
    auditRecord(
      deps,
      "document.number_released",
      document.id,
      "Released the document's number while it is in Trash",
      { displayNumber: document.displayNumber, sequence: document.sequenceNumber, fiscalYear: document.fiscalYear, type: document.type },
      { displayNumber: null },
    ),
  );
  await repository.releaseNumber(document.id);
}

/**
 * A document in Trash holds no number: its number goes back to the pool and the document shows "XXX".
 * The number it held is kept in the audit row. Does nothing for a document that already lacks one.
 */
export async function releaseDocumentNumber(deps: DocumentDeps, id: string): Promise<CommercialDocument> {
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const document = await requireDocument(repository, id);
      if (document.trashedAt === null) throw documentNotTrashable(id, document.status);
      if (document.sequenceNumber !== null) await releaseInTransaction(deps, tx, repository, document);
      return requireDocument(repository, id);
    },
    { label: "document.release_number" },
  );
}

/** The number the owner chose for a document leaving Trash. */
export interface RenumberRequest {
  sequence: number;
}

/** Largest number an owner may enter; real numbers stay below the range reserved for placeholders. */
export const MAX_RENUMBER = MAX_SEQUENCE;

/**
 * The checks for the number chosen on restore, with nothing written: a whole number of 1 or more that no
 * other document of this type and fiscal year holds. Documents in Trash hold no number, so only live
 * documents (and a document whose number was never released) can hold it.
 */
async function checkNumber(
  repository: DocumentRepository,
  document: CommercialDocument,
  request: RenumberRequest | undefined,
): Promise<{ sequence: number; displayNumber: string; fiscalYear: string }> {
  if (document.trashedAt === null || document.status === "DRAFT" || document.fiscalYear === null) {
    throw documentNotTrashable(document.id, document.trashedAt === null ? document.status : "TRASHED");
  }
  if (request === undefined) throw new DocumentValidationError([{ path: "newSequence", code: "numberRequired" }]);
  if (!Number.isSafeInteger(request.sequence) || request.sequence < 1 || request.sequence > MAX_RENUMBER) {
    throw new DocumentValidationError([{ path: "newSequence", code: "sequence" }]);
  }
  const series = await repository.series(document.type);
  const displayNumber = formatDisplayNumber(series, document.fiscalYear, request.sequence);
  const holder = await repository.numberHolder(document.type, document.fiscalYear, request.sequence, displayNumber, document.id);
  if (holder) throw new DocumentValidationError([{ path: "newSequence", code: "renumberTaken" }]);
  return { sequence: request.sequence, displayNumber, fiscalYear: document.fiscalYear };
}

/**
 * Takes a document out of Trash under a number the owner chooses (required). One transaction: check the
 * number, write the `document.number_assigned` audit row (who, when, the new number), give the document
 * the number (the database trigger allows it only for a document in Trash with that audit row), raise the
 * counter past the number if it is at or above it, remove the Trash row, audit the restore. Any failure
 * rolls all of it back. The version, lines and snapshots are never touched; the number lives only on the
 * document row.
 */
export async function restoreFromTrash(deps: DocumentDeps, id: string, number?: RenumberRequest): Promise<CommercialDocument> {
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const document = await requireDocument(repository, id);
      if (document.trashedAt === null) throw documentNotTrashable(id, document.status);
      const chosen = await checkNumber(repository, document, number);
      // A document whose files could not be removed still holds its number: release it first.
      if (document.sequenceNumber !== null) await releaseInTransaction(deps, tx, repository, document);
      const counter = (await repository.sequences(chosen.fiscalYear)).find((item) => item.documentType === document.type);
      const next = counter?.nextSequence ?? 1;
      // A number at or above the counter would be issued again later: move the counter past it.
      // The counter never rises past a gap by itself; numbers skipped by such a jump are never issued.
      const raisedTo = chosen.sequence >= next ? chosen.sequence + 1 : null;
      await deps.audit(
        tx,
        auditRecord(
          deps,
          "document.number_assigned",
          id,
          "Gave the document a number while restoring it from Trash",
          { displayNumber: null },
          {
            displayNumber: chosen.displayNumber,
            sequence: chosen.sequence,
            fiscalYear: chosen.fiscalYear,
            type: document.type,
            nextSequenceRaisedTo: raisedTo,
          },
        ),
      );
      await repository.assignNumber(id, chosen.sequence, chosen.displayNumber);
      if (raisedTo !== null) await repository.setNextSequence(document.type, chosen.fiscalYear, raisedTo);
      await repository.restore(id);
      await deps.audit(
        tx,
        auditRecord(deps, "document.restored", id, "Restored document from Trash", { trashedAt: document.trashedAt }, {
          status: document.status,
          displayNumber: chosen.displayNumber,
        }),
      );
      return requireDocument(repository, id);
    },
    { label: "document.restore" },
  );
}
