import { AppError } from "@/core/errors";

/** A calculation input cannot be computed. Nothing is clamped and nothing is written. */
export function calculationError(
  code:
    | "INVALID_QUANTITY"
    | "INVALID_UNIT_PRICE"
    | "INVALID_DISCOUNT"
    | "INVALID_TAX_RATE"
    | "INVALID_TAX_CONTEXT"
    | "INVALID_ADVANCE"
    | "NEGATIVE_AMOUNT"
    | "ROUNDING_ERROR",
  messageKey:
    | "errors.invalidQuantity"
    | "errors.invalidUnitPrice"
    | "errors.invalidDiscount"
    | "errors.invalidTaxRate"
    | "errors.invalidTaxContext"
    | "errors.invalidAdvance"
    | "errors.negativeAmount"
    | "errors.roundingError",
  detail: string,
): AppError {
  return new AppError(code, messageKey, { detail });
}
