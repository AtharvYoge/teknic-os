import { isGstStateCode, type GstStateCode } from "@/core/india";
import { calculationError } from "./errors";

/**
 * GST rates the product master already allows, in basis points (18% = 1800).
 * 100% = 10000. The same scale is used for a percentage discount.
 * Kept in step with `GST_RATES_BP` in the product catalog. A test fails if they diverge.
 */
export const SUPPORTED_GST_RATES_BP = [0, 500, 1200, 1800, 2800] as const;

export type SupportedGstRateBp = (typeof SUPPORTED_GST_RATES_BP)[number];

export function isSupportedGstRate(value: number): value is SupportedGstRateBp {
  return (SUPPORTED_GST_RATES_BP as readonly number[]).includes(value);
}

/** How a document splits GST. The caller resolves it from company and customer state codes. */
export type TaxType = "INTRA" | "INTER";

export interface TaxContext {
  companyStateCode: GstStateCode;
  customerStateCode: GstStateCode;
  taxType: TaxType;
}

function badContext(detail: string): never {
  throw calculationError("INVALID_TAX_CONTEXT", "errors.invalidTaxContext", detail);
}

/**
 * Same GST state code → CGST + SGST. Different codes → IGST.
 * State names are not accepted. A missing or unknown code is an error, not a guess.
 */
export function resolveTaxContext(companyStateCode: string, customerStateCode: string): TaxContext {
  if (!isGstStateCode(companyStateCode) || !isGstStateCode(customerStateCode)) {
    badContext("Company and customer state codes must be GST state codes.");
  }
  return {
    companyStateCode,
    customerStateCode,
    taxType: companyStateCode === customerStateCode ? "INTRA" : "INTER",
  };
}

/** Rejects a tax type that disagrees with the two state codes. */
export function assertTaxContext(context: TaxContext): TaxContext {
  const resolved = resolveTaxContext(context.companyStateCode, context.customerStateCode);
  if (resolved.taxType !== context.taxType) {
    badContext(`Tax type ${context.taxType} does not match states ${context.companyStateCode} and ${context.customerStateCode}.`);
  }
  return resolved;
}
