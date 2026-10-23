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

/** The chosen last part of a number: 1 to 8 uppercase letters or digits (schema 24). */
export const NUMBER_PART_PATTERN = /^[0-9A-Z]{1,8}$/;

/**
 * The number part as stored: trimmed and upper-cased; digits only are padded to the series width
 * ("12" → "012"), a part with letters is kept as typed ("12a" → "12A"). Null when it is not valid.
 */
export function normalizeNumberPart(text: string, sequenceDigits: number): string | null {
  const part = text.trim().toUpperCase();
  if (!NUMBER_PART_PATTERN.test(part)) return null;
  if (/^[0-9]+$/.test(part)) {
    const value = Number(part);
    if (value < 1 || value > MAX_SEQUENCE) return null;
    return String(value).padStart(sequenceDigits, "0");
  }
  return part;
}

/** True when the part has letters: such a number is never used to find the next free number. */
export function isAlphanumericPart(part: string): boolean {
  return /[A-Z]/.test(part);
}

/** The sequence stored for a part: its value, or for "012A" its leading digits (at least 1). */
export function sequenceOfPart(part: string): number {
  const digits = /^[0-9]*/.exec(part)?.[0] ?? "";
  return Math.max(1, Math.min(MAX_SEQUENCE, digits === "" ? 1 : Number(digits)));
}

/** PREFIX/FY/PART, the same shape as an automatic number. */
export function formatNumberWithPart(series: NumberSeries, fiscalYear: string, part: string): string {
  return `${series.prefix}/${fiscalYear}/${part}`;
}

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
