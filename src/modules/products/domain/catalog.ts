/** Canonical unit codes stored on the product. Labels come from i18n. */
export const PRODUCT_UNITS = ["NOS", "SET", "UNIT", "KG", "MTR", "SQFT", "MONTH", "SERVICE"] as const;

export type ProductUnit = (typeof PRODUCT_UNITS)[number];

/**
 * Default GST rates in basis points (18% = 1800). Nil, 5%, 12%, 18% and 28%.
 * The quotation engine will decide the tax on a document. This is only the product default.
 */
export const GST_RATES_BP = [0, 500, 1200, 1800, 2800] as const;

export type GstRateBp = (typeof GST_RATES_BP)[number];

export function isProductUnit(value: string): value is ProductUnit {
  return (PRODUCT_UNITS as readonly string[]).includes(value);
}

export function isGstRateBp(value: number): value is GstRateBp {
  return (GST_RATES_BP as readonly number[]).includes(value);
}
