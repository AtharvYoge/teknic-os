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
