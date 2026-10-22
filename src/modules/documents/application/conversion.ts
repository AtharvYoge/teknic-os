import { businessDateOf } from "@/core/india";
import { createCompanyRepository } from "@/modules/company";
import { conversionInvalid } from "../domain/errors";
import { basicOnlyAllowed, type CommercialDocument, type ConversionSelection, type ConvertibleLine, type NormalizedDraft, type NormalizedLine } from "../domain/model";
import { CONVERSION_TARGET } from "../domain/numbering";
import { DocumentValidationError, type FieldError } from "../domain/validation";
import { auditRecord, requireDocument, type DocumentDeps } from "./context";
import { writeDraft } from "./drafts";

/** Lines of a finalized document with the quantity finalized documents already took from each. */
export async function convertibleLines(deps: DocumentDeps, id: string): Promise<ConvertibleLine[]> {
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const source = await requireDocument(repository, id);
      if (source.status !== "FINALIZED") return [];
      const converted = await repository.convertedQuantities(source.version.id, null);
      return source.version.lines.map((line) => {
        const convertedMilli = converted.get(line.id) ?? 0;
        return { line, convertedMilli, remainingMilli: Math.max(0, line.quantityMilli - convertedMilli) };
      });
    },
    { label: "document.convertible_lines" },
  );
}

/**
 * Creates a NEW draft of the next type from a finalized source. The source is not changed.
 * Lines are copied with their product snapshot, price, discount and a link to the source line.
 * A quantity above what is left on a source line is refused. Advances are copied only when every
 * source line is converted in full, so a partial conversion never inherits a larger advance.
 */
export async function convertDocument(
  deps: DocumentDeps,
  sourceId: string,
  selections: readonly ConversionSelection[],
): Promise<CommercialDocument> {
  const shape: FieldError[] = [];
  if (selections.length === 0) shape.push({ path: "conversion", code: "noLines" });
  selections.forEach((selection, index) => {
    if (!Number.isSafeInteger(selection.quantityMilli) || selection.quantityMilli <= 0) {
      shape.push({ path: `conversion.${String(index)}`, code: "quantity" });
    }
  });
  if (shape.length > 0) throw new DocumentValidationError(shape);

  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const source = await requireDocument(repository, sourceId);
      if (source.status !== "FINALIZED") throw conversionInvalid(`Source ${sourceId} is ${source.status}.`);
      const targetType = CONVERSION_TARGET[source.type];
      if (targetType === null) throw conversionInvalid(`${source.type} is not converted to another type.`);

      const converted = await repository.convertedQuantities(source.version.id, null);
      const taken = new Map<string, number>();
      const fields: FieldError[] = [];
      const lines: NormalizedLine[] = [];
      selections.forEach((selection, index) => {
        const line = source.version.lines.find((item) => item.id === selection.sourceLineId);
        if (!line) throw conversionInvalid(`Line ${selection.sourceLineId} is not on ${sourceId}.`);
        const already = (converted.get(line.id) ?? 0) + (taken.get(line.id) ?? 0);
        if (already + selection.quantityMilli > line.quantityMilli) {
          fields.push({ path: `conversion.${String(index)}`, code: "overConverted" });
          return;
        }
        taken.set(line.id, (taken.get(line.id) ?? 0) + selection.quantityMilli);
        lines.push({
          productId: line.productId,
          sourceLineId: line.id,
          productName: line.productName,
          description: line.description,
          hsnSac: line.hsnSac,
          unit: line.unit,
          approvedPricePaise: line.approvedPricePaise,
          gstRateBp: line.gstRateBp,
          quantityMilli: selection.quantityMilli,
          unitPricePaise: line.unitPricePaise,
          discount: line.discount,
        });
      });
      if (fields.length > 0) throw new DocumentValidationError(fields);

      const complete =
        converted.size === 0 &&
        source.version.lines.every((line) => taken.get(line.id) === line.quantityMilli);
      const version = source.version;
      // Terms are type-specific, so the new draft takes the target type's current defaults rather
      // than the source's terms. Declaration, notes and jurisdiction carry over from the source.
      // Bank details follow the company setting: a quotation that hid them says nothing about an invoice.
      const targetTerms = (await createCompanyRepository(tx).loadCurrent())?.termsByType[targetType] ?? null;
      const draft: NormalizedDraft = {
        customerId: source.customerId,
        documentDate: businessDateOf(new Date(deps.clock.now())),
        validUntil: null,
        dueDate: version.dueDate,
        paymentTerms: version.paymentTerms,
        customerReference: version.customerReference,
        customerReferenceDate: version.customerReferenceDate,
        internalReference: version.internalReference,
        placeOfSupplyStateCode: version.placeOfSupplyStateCode,
        terms: targetTerms,
        declaration: version.declaration,
        notes: version.notes,
        jurisdiction: version.jurisdiction,
        issuerAddressKind: version.issuerSnapshot?.addressKind ?? version.issuerAddressKind,
        showBankDetails: null,
        termsPresentation: null,
        roundingAdjustmentPaise: 0,
        // The layout carries over; a tax invoice always shows HSN/SAC and GST.
        spiral: version.spiral ? { ...version.spiral, basicOnly: version.spiral.basicOnly && basicOnlyAllowed(targetType) } : null,
        lines,
        advances: complete
          ? version.advances.map((advance) => ({
              receivedOn: advance.receivedOn,
              amountPaise: advance.amountPaise,
              reference: advance.reference,
            }))
          : [],
      };

      const target = await writeDraft(tx, deps, targetType, null, draft, { sourceDocumentId: source.id });
      await repository.insertRelation(deps.clock.ulid(), source.id, target.id);
      await deps.audit(
        tx,
        auditRecord(deps, "document.converted", source.id, "Converted document", null, {
          targetDocumentId: target.id,
          targetType,
          lines: selections.map((selection) => ({ sourceLineId: selection.sourceLineId, quantityMilli: selection.quantityMilli })),
        }),
      );
      return requireDocument(repository, target.id);
    },
    { label: "document.convert" },
  );
}
