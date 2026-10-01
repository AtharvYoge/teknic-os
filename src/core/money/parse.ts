import { calculationError } from "./errors";
import { nonNegativePaise } from "./rounding";

/**
 * Text typed by a user (or later sent by a copilot command) to the integers the engine uses.
 * No floating point: the digits are split and scaled as strings.
 */

const AMOUNT = /^(\d+)(?:\.(\d{1,2}))?$/;
const PERCENT = /^(\d{1,3})(?:\.(\d{1,2}))?$/;

/** "8,50,000" or "₹850000.50" → paise. Negative only when `signed` (a rounding adjustment). */
export function parseRupeesToPaise(text: string, options: { signed?: boolean } = {}): number {
  let compact = text.trim().replace(/[₹,\s]/g, "");
  let negative = false;
  if (options.signed === true && compact.startsWith("-")) {
    negative = true;
    compact = compact.slice(1);
  }
  const match = AMOUNT.exec(compact);
  if (!match) {
    throw calculationError("INVALID_UNIT_PRICE", "errors.invalidUnitPrice", "Amount must be rupees with at most 2 decimals.");
  }
  const whole = match[1] ?? "0";
  const fraction = (match[2] ?? "").padEnd(2, "0");
  if (whole.length > 15) {
    throw calculationError("ROUNDING_ERROR", "errors.roundingError", "Amount is too large to store exactly.");
  }
  const paise = nonNegativePaise(BigInt(whole) * 100n + BigInt(fraction), "Amount is too large to store exactly.");
  return negative ? -paise : paise;
}

/** "10" → 1000 basis points, "12.5" → 1250. From 0 to 100 percent, at most 2 decimals. */
export function parsePercentBasisPoints(text: string): number {
  const match = PERCENT.exec(text.trim().replace(/%$/, "").trim());
  if (!match) {
    throw calculationError("INVALID_DISCOUNT", "errors.invalidDiscount", "Percentage must be a number with at most 2 decimals.");
  }
  const bp = Number(match[1] ?? "0") * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (bp > 10_000) {
    throw calculationError("INVALID_DISCOUNT", "errors.invalidDiscount", "Percentage cannot exceed 100.");
  }
  return bp;
}
