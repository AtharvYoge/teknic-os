import { isAppError } from "@/core/errors";
import { isGstStateCode, type GstStateCode } from "@/core/india";
import {
  calculateDocument,
  resolveTaxContext,
  type DocumentCalculationInput,
  type DocumentCalculationResult,
  type LineInput,
  type TaxContext,
} from "@/core/money";
import type { NormalizedAdvance, NormalizedLine } from "./model";
import { DocumentValidationError, type DocumentValidationCode, type FieldError } from "./validation";

/**
 * Glue between a document and the calculation engine. It maps fields; it does no arithmetic.
 * `calculateDocument` in core/money is the only calculator.
 */

export interface CalculableDraft {
  lines: readonly NormalizedLine[];
  advances: readonly NormalizedAdvance[];
  roundingAdjustmentPaise: number;
}

/** Place of supply: the explicit state on the document, else the customer's GST state. */
export function resolveDocumentTaxContext(
  companyStateCode: string | null,
  placeOfSupplyStateCode: string | null,
  customerStateCode: string | null,
): TaxContext | null {
  const place = placeOfSupplyStateCode ?? customerStateCode;
  if (companyStateCode === null || place === null) return null;
  if (!isGstStateCode(companyStateCode) || !isGstStateCode(place)) return null;
  return resolveTaxContext(companyStateCode, place);
}

export function placeOfSupply(explicit: GstStateCode | null, customerStateCode: GstStateCode | null): GstStateCode | null {
  return explicit ?? customerStateCode;
}

function lineInput(line: NormalizedLine): LineInput {
  return {
    quantityMilli: line.quantityMilli,
    unitPricePaise: line.unitPricePaise,
    discount: line.discount,
    gstRateBp: line.gstRateBp,
    productId: line.productId,
    description: line.productName,
    hsnSac: line.hsnSac,
    unit: line.unit,
  };
}

export function engineInput(draft: CalculableDraft, taxContext: TaxContext): DocumentCalculationInput {
  return {
    lines: draft.lines.map(lineInput),
    taxContext,
    roundingAdjustmentPaise: draft.roundingAdjustmentPaise,
    advancesPaise: draft.advances.map((advance) => advance.amountPaise),
  };
}

const LINE_FIELD: Partial<Record<string, [string, DocumentValidationCode]>> = {
  INVALID_QUANTITY: ["quantity", "quantity"],
  INVALID_UNIT_PRICE: ["unitPrice", "price"],
  INVALID_DISCOUNT: ["discount", "discount"],
  INVALID_TAX_RATE: ["gstRate", "gstRate"],
};

const DOCUMENT_FIELD: Partial<Record<string, FieldError>> = {
  INVALID_ADVANCE: { path: "advances", code: "advance" },
  NEGATIVE_AMOUNT: { path: "roundingAdjustment", code: "rounding" },
  ROUNDING_ERROR: { path: "totals", code: "total" },
};

/**
 * Runs the engine and turns its errors into field errors the editor can show next to the line.
 * Each line is also run on its own first, only to find which line the engine rejected.
 */
export function calculateDraft(draft: CalculableDraft, taxContext: TaxContext): DocumentCalculationResult {
  const fields: FieldError[] = [];
  draft.lines.forEach((line, index) => {
    try {
      calculateDocument({ lines: [lineInput(line)], taxContext });
    } catch (error) {
      if (!isAppError(error)) throw error;
      const mapped = LINE_FIELD[error.code];
      fields.push(
        mapped ? { path: `lines.${String(index)}.${mapped[0]}`, code: mapped[1] } : { path: `lines.${String(index)}`, code: "total" },
      );
    }
  });
  if (fields.length > 0) throw new DocumentValidationError(fields);
  try {
    return calculateDocument(engineInput(draft, taxContext));
  } catch (error) {
    if (!isAppError(error)) throw error;
    throw new DocumentValidationError([DOCUMENT_FIELD[error.code] ?? { path: "totals", code: "total" }]);
  }
}
