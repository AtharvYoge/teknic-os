import { calculationError } from "./errors";
import { nonNegativePaise } from "./rounding";

/**
 * Quantity precision: 3 decimal places, stored as milli-units.
 *
 * 1 → 1000, 0.5 → 500, 1.25 → 1250.
 *
 * Three places cover machine quotations (whole numbers, halves, and quarters) without a second
 * floating-point type. Callers pass milli-units or a decimal string. A float quantity is never accepted.
 */
const QUANTITY_TEXT = /^(?:0|[1-9]\d*)(?:\.(\d{1,3}))?$/;

export function parseQuantityMilli(text: string): number {
  const match = QUANTITY_TEXT.exec(text.trim());
  if (!match) {
    throw calculationError(
      "INVALID_QUANTITY",
      "errors.invalidQuantity",
      "Quantity must be zero or more, with at most 3 decimal places.",
    );
  }
  const [whole = "", fraction = ""] = text.trim().split(".");
  const milli = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0") || "0");
  return nonNegativePaise(milli, "Quantity is too large to store exactly.");
}
