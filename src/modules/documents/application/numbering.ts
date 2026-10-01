import { businessDateOf, fiscalYearOf } from "@/core/india";
import { DOCUMENT_TYPES } from "@/modules/company";
import type { DocumentType } from "../domain/model";
import { PREFIX_PATTERN, formatDisplayNumber, type NumberSeries, type SequenceStatus } from "../domain/numbering";
import { DocumentValidationError, type FieldError } from "../domain/validation";
import type { DocumentDeps } from "./context";

export interface NumberingRow {
  series: NumberSeries;
  fiscalYear: string;
  nextSequence: number;
  /** What the next finalized document of this type will be called. */
  nextDisplayNumber: string;
}

export interface NumberingUpdate {
  documentType: DocumentType;
  prefix: string;
  sequenceDigits: number;
  /** Next number in the current fiscal year, to continue a manual series. Must not go backwards. */
  nextSequence: number;
}

function row(series: NumberSeries, fiscalYear: string, sequences: readonly SequenceStatus[]): NumberingRow {
  const nextSequence = sequences.find((item) => item.documentType === series.documentType)?.nextSequence ?? 1;
  return { series, fiscalYear, nextSequence, nextDisplayNumber: formatDisplayNumber(series, fiscalYear, nextSequence) };
}

/** Numbering for the current Indian fiscal year. */
export async function numbering(deps: DocumentDeps): Promise<NumberingRow[]> {
  const fiscalYear = fiscalYearOf(businessDateOf(new Date(deps.clock.now())));
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const series = await repository.allSeries();
      const sequences = await repository.sequences(fiscalYear);
      return DOCUMENT_TYPES.map((type) => series.find((item) => item.documentType === type))
        .filter((item): item is NumberSeries => item !== undefined)
        .map((item) => row(item, fiscalYear, sequences));
    },
    { label: "document.numbering" },
  );
}

export async function updateNumbering(deps: DocumentDeps, update: NumberingUpdate): Promise<NumberingRow> {
  const fields: FieldError[] = [];
  const prefix = update.prefix.trim().toUpperCase();
  if (!PREFIX_PATTERN.test(prefix)) fields.push({ path: "prefix", code: "prefix" });
  if (!Number.isInteger(update.sequenceDigits) || update.sequenceDigits < 1 || update.sequenceDigits > 6) {
    fields.push({ path: "sequenceDigits", code: "digits" });
  }
  if (!Number.isSafeInteger(update.nextSequence) || update.nextSequence < 1) fields.push({ path: "nextSequence", code: "sequence" });
  if (fields.length > 0) throw new DocumentValidationError(fields);

  const fiscalYear = fiscalYearOf(businessDateOf(new Date(deps.clock.now())));
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const before = await repository.series(update.documentType);
      const current = (await repository.sequences(fiscalYear)).find((item) => item.documentType === update.documentType);
      const currentNext = current?.nextSequence ?? 1;
      if (update.nextSequence < currentNext) {
        throw new DocumentValidationError([{ path: "nextSequence", code: "sequenceBackwards" }]);
      }
      const series: NumberSeries = { documentType: update.documentType, prefix, sequenceDigits: update.sequenceDigits };
      await repository.updateSeries(series);
      if (update.nextSequence !== currentNext) await repository.setNextSequence(update.documentType, fiscalYear, update.nextSequence);
      await deps.audit(tx, {
        id: deps.clock.ulid(),
        userId: null,
        action: "document_numbering.updated",
        entityType: "document_numbering",
        entityId: update.documentType,
        summary: "Changed document numbering",
        oldValue: JSON.stringify({ prefix: before.prefix, sequenceDigits: before.sequenceDigits, fiscalYear, nextSequence: currentNext }),
        newValue: JSON.stringify({ prefix, sequenceDigits: update.sequenceDigits, fiscalYear, nextSequence: update.nextSequence }),
      });
      return row(series, fiscalYear, [{ documentType: update.documentType, fiscalYear, nextSequence: update.nextSequence }]);
    },
    { label: "document.numbering_update" },
  );
}
