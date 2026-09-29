import { calculationError } from "./errors";
import { divideRoundHalfUp, nonNegativePaise, safeInteger } from "./rounding";
import { assertTaxContext, isSupportedGstRate, type SupportedGstRateBp, type TaxContext } from "./tax-context";

/**
 * Deterministic document arithmetic.
 *
 * Money is integer paise. Quantity is integer milli-units. Rates are integer basis points.
 * Intermediates are bigint. The same input always returns the same output: no clock, no random
 * value, no database, no network.
 *
 * Discount is taken from the gross line amount (quantity × unit price), never from another base.
 * GST is taken from the taxable amount after that discount, rounded half-up to the nearest paise
 * once per line. Intra-state tax is that one amount split into CGST and SGST (an odd paise goes
 * to SGST) so the parts always add back to the line tax. Inter-state tax is IGST for the whole rate.
 *
 * `roundingAdjustmentPaise` is never invented. It is added only when the caller passes it.
 * Grand total = taxable + tax + that adjustment. It must stay zero or positive.
 */

/** One discount. Percentage and fixed amount are not combined on a line. */
export type Discount =
  | { readonly kind: "none" }
  | { readonly kind: "percent"; readonly basisPoints: number }
  | { readonly kind: "fixed"; readonly paise: number };

/**
 * Commercial values for one line. Copied from a product snapshot by the caller.
 * Later changes to the live product do not affect an input that was already built.
 */
export interface LineInput {
  quantityMilli: number;
  unitPricePaise: number;
  discount: Discount;
  gstRateBp: number;
  productId?: string | null;
  description?: string | null;
  hsnSac?: string | null;
  unit?: string | null;
}

export interface LineCalculation {
  readonly quantityMilli: number;
  readonly unitPricePaise: number;
  readonly discountKind: Discount["kind"];
  readonly discountRateBp: number | null;
  readonly grossPaise: number;
  readonly discountPaise: number;
  readonly taxablePaise: number;
  readonly gstRateBp: SupportedGstRateBp;
  readonly cgstPaise: number;
  readonly sgstPaise: number;
  readonly igstPaise: number;
  readonly taxPaise: number;
  readonly lineTotalPaise: number;
  readonly productId: string | null;
  readonly description: string | null;
  readonly hsnSac: string | null;
  readonly unit: string | null;
}

export interface DocumentCalculationInput {
  lines: readonly LineInput[];
  taxContext: TaxContext;
  /** Explicit paise adjustment. Omitted means 0. Never computed by the engine. */
  roundingAdjustmentPaise?: number;
  /** Each advance in paise. Omitted means none. */
  advancesPaise?: readonly number[];
}

export interface DocumentCalculationResult {
  readonly lines: readonly LineCalculation[];
  readonly subtotalPaise: number;
  readonly discountPaise: number;
  readonly taxablePaise: number;
  readonly cgstPaise: number;
  readonly sgstPaise: number;
  readonly igstPaise: number;
  readonly totalTaxPaise: number;
  readonly roundingAdjustmentPaise: number;
  readonly grandTotalPaise: number;
  readonly totalAdvancePaise: number;
  readonly balanceDuePaise: number;
  readonly taxContext: TaxContext;
}

/** The price and GST rate a snapshot captured. Null means the line cannot be calculated. */
export interface CommercialSource {
  pricePaise: number | null;
  gstRateBp: number | null;
  productId?: string | null;
  description?: string | null;
  hsnSac?: string | null;
  unit?: string | null;
}

export function lineInputFromCommercial(source: CommercialSource, quantityMilli: number, discount: Discount): LineInput {
  if (source.pricePaise === null) {
    throw calculationError("INVALID_UNIT_PRICE", "errors.invalidUnitPrice", "The product snapshot has no approved price.");
  }
  if (source.gstRateBp === null) {
    throw calculationError("INVALID_TAX_RATE", "errors.invalidTaxRate", "The product snapshot has no GST rate.");
  }
  return {
    quantityMilli,
    unitPricePaise: source.pricePaise,
    discount,
    gstRateBp: source.gstRateBp,
    productId: source.productId ?? null,
    description: source.description ?? null,
    hsnSac: source.hsnSac ?? null,
    unit: source.unit ?? null,
  };
}

function requireQuantity(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw calculationError("INVALID_QUANTITY", "errors.invalidQuantity", "Quantity must be a non-negative milli-unit integer.");
  }
  return value;
}

function requireUnitPrice(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw calculationError("INVALID_UNIT_PRICE", "errors.invalidUnitPrice", "Unit price must be a non-negative paise integer.");
  }
  return value;
}

function requireRate(value: number): SupportedGstRateBp {
  if (!isSupportedGstRate(value)) {
    throw calculationError("INVALID_TAX_RATE", "errors.invalidTaxRate", "GST rate is not one of 0, 5, 12, 18 or 28 percent.");
  }
  return value;
}

function discountAmount(gross: bigint, discount: Discount): { kind: Discount["kind"]; rateBp: number | null; amount: bigint } {
  switch (discount.kind) {
    case "none":
      return { kind: "none", rateBp: null, amount: 0n };
    case "percent": {
      const rate = discount.basisPoints;
      if (!Number.isSafeInteger(rate) || rate < 0 || rate > 10_000) {
        throw calculationError("INVALID_DISCOUNT", "errors.invalidDiscount", "A percentage discount must be from 0 to 10000 basis points.");
      }
      return { kind: "percent", rateBp: rate, amount: divideRoundHalfUp(gross * BigInt(rate), 10_000n) };
    }
    case "fixed": {
      const fixed = discount.paise;
      if (!Number.isSafeInteger(fixed) || fixed < 0) {
        throw calculationError("INVALID_DISCOUNT", "errors.invalidDiscount", "A fixed discount must be a non-negative paise integer.");
      }
      if (BigInt(fixed) > gross) {
        throw calculationError("INVALID_DISCOUNT", "errors.invalidDiscount", "A fixed discount cannot exceed the gross line amount.");
      }
      return { kind: "fixed", rateBp: null, amount: BigInt(fixed) };
    }
    default: {
      const exhaustive: never = discount;
      return exhaustive;
    }
  }
}

function calculateLine(input: LineInput, taxType: TaxContext["taxType"]): LineCalculation {
  const quantity = requireQuantity(input.quantityMilli);
  const price = requireUnitPrice(input.unitPricePaise);
  const rate = requireRate(input.gstRateBp);
  const gross = divideRoundHalfUp(BigInt(price) * BigInt(quantity), 1_000n);
  const discount = discountAmount(gross, input.discount);
  const taxable = gross - discount.amount;
  const tax = divideRoundHalfUp(taxable * BigInt(rate), 10_000n);
  const cgst = taxType === "INTRA" ? tax / 2n : 0n;
  const sgst = taxType === "INTRA" ? tax - cgst : 0n;
  const igst = taxType === "INTER" ? tax : 0n;
  const detail = "A line amount is too large to store exactly.";
  return Object.freeze({
    quantityMilli: quantity,
    unitPricePaise: price,
    discountKind: discount.kind,
    discountRateBp: discount.rateBp,
    grossPaise: nonNegativePaise(gross, detail),
    discountPaise: nonNegativePaise(discount.amount, detail),
    taxablePaise: nonNegativePaise(taxable, detail),
    gstRateBp: rate,
    cgstPaise: nonNegativePaise(cgst, detail),
    sgstPaise: nonNegativePaise(sgst, detail),
    igstPaise: nonNegativePaise(igst, detail),
    taxPaise: nonNegativePaise(tax, detail),
    lineTotalPaise: nonNegativePaise(taxable + tax, detail),
    productId: input.productId ?? null,
    description: input.description ?? null,
    hsnSac: input.hsnSac ?? null,
    unit: input.unit ?? null,
  });
}

function sum(values: readonly number[]): number {
  let total = 0n;
  for (const value of values) total += BigInt(value);
  return nonNegativePaise(total, "A document total is too large to store exactly.");
}

/** Pure document calculation. Totals are sums of line results plus an explicit rounding adjustment. */
export function calculateDocument(input: DocumentCalculationInput): DocumentCalculationResult {
  const taxContext = assertTaxContext(input.taxContext);
  const lines = input.lines.map((line) => calculateLine(line, taxContext.taxType));
  const taxablePaise = sum(lines.map((line) => line.taxablePaise));
  const totalTaxPaise = sum(lines.map((line) => line.taxPaise));
  const rounding = input.roundingAdjustmentPaise ?? 0;
  safeInteger(rounding, "Rounding adjustment must be an integer number of paise.");
  const grand = BigInt(taxablePaise) + BigInt(totalTaxPaise) + BigInt(rounding);
  const grandTotalPaise = nonNegativePaise(grand, "Grand total must stay zero or positive.");

  const advances = input.advancesPaise ?? [];
  let advanceTotal = 0n;
  for (const advance of advances) {
    if (!Number.isSafeInteger(advance) || advance < 0) {
      throw calculationError("INVALID_ADVANCE", "errors.invalidAdvance", "Each advance must be a non-negative paise integer.");
    }
    advanceTotal += BigInt(advance);
  }
  if (advanceTotal > BigInt(grandTotalPaise)) {
    throw calculationError("INVALID_ADVANCE", "errors.invalidAdvance", "Advances cannot exceed the grand total.");
  }
  const totalAdvancePaise = nonNegativePaise(advanceTotal, "Advances are too large to store exactly.");

  return Object.freeze({
    lines: Object.freeze(lines),
    subtotalPaise: sum(lines.map((line) => line.grossPaise)),
    discountPaise: sum(lines.map((line) => line.discountPaise)),
    taxablePaise,
    cgstPaise: sum(lines.map((line) => line.cgstPaise)),
    sgstPaise: sum(lines.map((line) => line.sgstPaise)),
    igstPaise: sum(lines.map((line) => line.igstPaise)),
    totalTaxPaise,
    roundingAdjustmentPaise: rounding,
    grandTotalPaise,
    totalAdvancePaise,
    balanceDuePaise: grandTotalPaise - totalAdvancePaise,
    taxContext: Object.freeze({ ...taxContext }),
  });
}
