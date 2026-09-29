import { calculationError } from "./errors";

/**
 * Half-up division for non-negative amounts.
 *
 * `(numerator + denominator / 2) / denominator`, using integer arithmetic only.
 * A remainder of exactly half a unit rounds away from zero (up, for these amounts).
 * JavaScript `Math.round` is not used: it is a floating-point operation.
 *
 * Policy for the whole engine:
 * - Quantity is milli-units (3 decimal places). Gross paise = half-up(price × milli / 1000).
 * - A percentage (discount or GST) is basis points. Amount = half-up(base × bp / 10000).
 * - Rounding happens when the gross, the percentage discount, and the line GST are formed.
 * - Document totals are the exact sums of those already-rounded line amounts. They are not rounded again.
 * - CGST and SGST are a split of that one line tax, not two separately rounded taxes.
 */
export function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) {
    throw calculationError("ROUNDING_ERROR", "errors.roundingError", "Half-up division requires a non-negative amount.");
  }
  return (numerator + denominator / 2n) / denominator;
}

/** A non-negative paise amount that JavaScript can store exactly. */
export function nonNegativePaise(value: bigint, detail: string): number {
  if (value < 0n) {
    throw calculationError("NEGATIVE_AMOUNT", "errors.negativeAmount", detail);
  }
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw calculationError("ROUNDING_ERROR", "errors.roundingError", detail);
  }
  return Number(value);
}

/** Any safe integer, including a negative rounding adjustment. */
export function safeInteger(value: number, detail: string): number {
  if (!Number.isSafeInteger(value)) {
    throw calculationError("ROUNDING_ERROR", "errors.roundingError", detail);
  }
  return value;
}
