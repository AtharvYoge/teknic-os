import { businessDateOf, fiscalYearOf } from "@/core/india";
import { DOCUMENT_TYPES } from "@/modules/company";
import type { DocumentType } from "../domain/model";
import { MAX_SEQUENCE, PREFIX_PATTERN, formatDisplayNumber, type NumberSeries, type SequenceStatus } from "../domain/numbering";
import { DocumentValidationError, type FieldError } from "../domain/validation";
import type { DocumentDeps } from "./context";

export interface NumberingRow {
  series: NumberSeries;
  fiscalYear: string;
  nextSequence: number;
  /** What the next finalized document of this type will be called. */
  nextDisplayNumber: string;
  /**
   * The lowest value the counter may be set to: one more than the highest number any document of this type
   * holds in this fiscal year (1 when none). Documents in Trash hold no number and do not count.
   */
  lowestAllowed: number;
}

export interface NumberingUpdate {
  documentType: DocumentType;
  prefix: string;
  sequenceDigits: number;
  /** Next number in the current fiscal year. May be lowered, but not to or below a number a document holds. */
  nextSequence: number;
}

function row(series: NumberSeries, fiscalYear: string, sequences: readonly SequenceStatus[], highest: number): NumberingRow {
  const nextSequence = sequences.find((item) => item.documentType === series.documentType)?.nextSequence ?? 1;
  return {
    series,
    fiscalYear,
    nextSequence,
    nextDisplayNumber: formatDisplayNumber(series, fiscalYear, nextSequence),
    lowestAllowed: highest + 1,
  };
}

/** Numbering for the current Indian fiscal year. */
export async function numbering(deps: DocumentDeps): Promise<NumberingRow[]> {
  const fiscalYear = fiscalYearOf(businessDateOf(new Date(deps.clock.now())));
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const series = await repository.allSeries();
      const sequences = await repository.sequences(fiscalYear);
      const rows: NumberingRow[] = [];
      for (const type of DOCUMENT_TYPES) {
        const item = series.find((candidate) => candidate.documentType === type);
        if (item) rows.push(row(item, fiscalYear, sequences, await repository.highestNumber(type, fiscalYear)));
      }
      return rows;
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
  if (!Number.isSafeInteger(update.nextSequence) || update.nextSequence < 1 || update.nextSequence > MAX_SEQUENCE) fields.push({ path: "nextSequence", code: "sequence" });
  if (fields.length > 0) throw new DocumentValidationError(fields);

  const fiscalYear = fiscalYearOf(businessDateOf(new Date(deps.clock.now())));
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const before = await repository.series(update.documentType);
      const current = (await repository.sequences(fiscalYear)).find((item) => item.documentType === update.documentType);
      const currentNext = current?.nextSequence ?? 1;
      const highest = await repository.highestNumber(update.documentType, fiscalYear);
      // Lowering is allowed only when no document of this type holds a number at or above the new value
      // (a document in Trash holds none). The database trigger enforces the same rule.
      if (update.nextSequence < currentNext && update.nextSequence <= highest) {
        throw new DocumentValidationError([{ path: "nextSequence", code: "sequenceInUse" }]);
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
      return row(series, fiscalYear, [{ documentType: update.documentType, fiscalYear, nextSequence: update.nextSequence }], highest);
    },
    { label: "document.numbering_update" },
  );
}
