import { businessDateOf, fiscalYearOf } from "@/core/india";
import { DOCUMENT_TYPES } from "@/modules/company";
import { isCalendarDate } from "@/core/india";
import type { DocumentType, DuplicateNumber } from "../domain/model";
import {
  PREFIX_PATTERN,
  formatDisplayNumber,
  formatNumberWithPart,
  isAlphanumericPart,
  normalizeNumberPart,
  type NumberSeries,
} from "../domain/numbering";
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
}

/**
 * The next number is never set by hand (schema 24): it is one more than the highest digits-only number
 * a document of this type has in the fiscal year (1 when none). Gaps stay gaps.
 */
function row(series: NumberSeries, fiscalYear: string, highest: number): NumberingRow {
  const nextSequence = highest + 1;
  return { series, fiscalYear, nextSequence, nextDisplayNumber: formatDisplayNumber(series, fiscalYear, nextSequence) };
}

/** Numbering for the current Indian fiscal year. */
export async function numbering(deps: DocumentDeps): Promise<NumberingRow[]> {
  const fiscalYear = fiscalYearOf(businessDateOf(new Date(deps.clock.now())));
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const series = await repository.allSeries();
      const rows: NumberingRow[] = [];
      for (const type of DOCUMENT_TYPES) {
        const item = series.find((candidate) => candidate.documentType === type);
        if (item) rows.push(row(item, fiscalYear, await repository.highestNumber(type, fiscalYear)));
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
  if (fields.length > 0) throw new DocumentValidationError(fields);

  const fiscalYear = fiscalYearOf(businessDateOf(new Date(deps.clock.now())));
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const before = await repository.series(update.documentType);
      const highest = await repository.highestNumber(update.documentType, fiscalYear);
      const series: NumberSeries = { documentType: update.documentType, prefix, sequenceDigits: update.sequenceDigits };
      await repository.updateSeries(series);
      await deps.audit(tx, {
        id: deps.clock.ulid(),
        userId: null,
        action: "document_numbering.updated",
        entityType: "document_numbering",
        entityId: update.documentType,
        summary: "Changed document numbering",
        oldValue: JSON.stringify({ prefix: before.prefix, sequenceDigits: before.sequenceDigits }),
        newValue: JSON.stringify({ prefix, sequenceDigits: update.sequenceDigits }),
      });
      return row(series, fiscalYear, highest);
    },
    { label: "document.numbering_update" },
  );
}

export interface NumberCheckRequest {
  type: DocumentType;
  /** The document being edited (left out of the duplicates); null for a new draft. */
  documentId: string | null;
  /** Picks the fiscal year; an invalid date uses today. */
  documentDate: string;
  /** The chosen part; blank: the next free number. */
  number: string;
}

export interface NumberCheck {
  /** The full number this document would get; null when the part is not valid. */
  displayNumber: string | null;
  /** True when no part was chosen and the number is the provisional next free one. */
  provisional: boolean;
  /** The part has letters ("012A"): a new, independent document, never a revision of "012". */
  alphanumeric: boolean;
  /** Other documents with the same number. Allowed; the editor warns and names them. */
  duplicates: DuplicateNumber[];
}

/** Read-only: what number a draft would get and which other documents already have it. */
export async function checkDocumentNumber(deps: DocumentDeps, request: NumberCheckRequest): Promise<NumberCheck> {
  const date = isCalendarDate(request.documentDate) ? request.documentDate : businessDateOf(new Date(deps.clock.now()));
  const fiscalYear = fiscalYearOf(date);
  return deps.db.transaction(
    async (tx) => {
      const repository = deps.repositoryFor(tx);
      const series = await repository.series(request.type);
      const text = request.number.trim();
      let displayNumber: string | null;
      let part: string | null = null;
      if (text === "") {
        displayNumber = formatDisplayNumber(series, fiscalYear, (await repository.highestNumber(request.type, fiscalYear)) + 1);
      } else {
        part = normalizeNumberPart(text, series.sequenceDigits);
        displayNumber = part === null ? null : formatNumberWithPart(series, fiscalYear, part);
      }
      const duplicates = displayNumber === null ? [] : await repository.duplicates(displayNumber, request.documentId);
      return { displayNumber, provisional: text === "", alphanumeric: part !== null && isAlphanumericPart(part), duplicates };
    },
    { label: "document.number_check" },
  );
}
