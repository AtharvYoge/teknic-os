import type { DocumentType } from "./model";

/** Typed numbering format for one document type. Display = PREFIX/2026-27/001. */
export interface NumberSeries {
  documentType: DocumentType;
  prefix: string;
  sequenceDigits: number;
}

/** Numbering for one type in one fiscal year. `nextSequence` is the number the next finalization gets. */
export interface SequenceStatus {
  documentType: DocumentType;
  fiscalYear: string;
  nextSequence: number;
}

/**
 * A document in Trash holds no number. In the database it carries a placeholder that cannot equal a
 * real number: `display_number = "XXX~<document id>"` ("~" never occurs in a real number) and a
 * `sequence_number` in a reserved range above every real one. The app shows it as "XXX".
 */
export const NUMBER_PLACEHOLDER = "XXX";
export const PLACEHOLDER_PREFIX = `${NUMBER_PLACEHOLDER}~`;
/** Real numbers are below this; placeholders are at or above it. */
export const RESERVED_SEQUENCE_START = 900_000_000;
/** Largest number an owner may enter for a document or for the counter. */
export const MAX_SEQUENCE = RESERVED_SEQUENCE_START - 1;

export function placeholderDisplay(documentId: string): string {
  return `${PLACEHOLDER_PREFIX}${documentId}`;
}

export function isPlaceholderDisplay(displayNumber: string | null): boolean {
  return displayNumber !== null && displayNumber.startsWith(PLACEHOLDER_PREFIX);
}

/** What screens show for a stored display number: "XXX" while the document is in Trash without a number. */
export function shownNumber(displayNumber: string | null): string | null {
  return isPlaceholderDisplay(displayNumber) ? NUMBER_PLACEHOLDER : displayNumber;
}

export const PREFIX_PATTERN = /^[A-Z0-9-]{1,16}$/;

export function formatDisplayNumber(series: NumberSeries, fiscalYear: string, sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError(`Invalid sequence ${String(sequence)}`);
  return `${series.prefix}/${fiscalYear}/${String(sequence).padStart(series.sequenceDigits, "0")}`;
}

/** Quotation → Proforma Invoice → Tax Invoice. Other paths are not conversions. */
export const CONVERSION_TARGET: Readonly<Record<DocumentType, DocumentType | null>> = {
  QUOTATION: "PROFORMA_INVOICE",
  PROFORMA_INVOICE: "TAX_INVOICE",
  TAX_INVOICE: null,
};
