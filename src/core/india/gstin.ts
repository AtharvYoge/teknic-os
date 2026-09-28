import { isGstStateCode, type GstStateCode } from "./states";

/**
 * GSTIN check digit, per the GSTN algorithm.
 *
 * Character set `0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ`. From the left, weights alternate 1, 2, 1, 2…
 * (the same result as scanning from the right starting at weight 2). Each weighted code point is
 * reduced modulo 36 and the two parts are summed. The check character makes the total a multiple of 36.
 */
const CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function gstinChecksum(first14: string): string {
  if (first14.length !== 14) throw new Error("GSTIN checksum expects 14 characters.");
  let factor = 1;
  let sum = 0;
  for (const char of first14) {
    const code = CHARSET.indexOf(char);
    if (code < 0) throw new Error("GSTIN checksum expects digits and uppercase letters.");
    const product = code * factor;
    sum += Math.floor(product / 36) + (product % 36);
    factor = factor === 1 ? 2 : 1;
  }
  return CHARSET[(36 - (sum % 36)) % 36] ?? "";
}

/** Strips spaces and uppercases. Empty becomes null. Does not check the checksum. */
export function compactGstin(value: string): string | null {
  const compact = value.replace(/\s+/g, "").toUpperCase();
  return compact === "" ? null : compact;
}

export type GstinVerdict = "ok" | "gstin";

/** Format, official state code, and checksum. `ok` only when all three hold. */
export function inspectGstin(value: string): GstinVerdict {
  const compact = compactGstin(value);
  if (compact === null) return "gstin";
  if (!PATTERN.test(compact)) return "gstin";
  if (!isGstStateCode(compact.slice(0, 2))) return "gstin";
  if (gstinChecksum(compact.slice(0, 14)) !== compact[14]) return "gstin";
  return "ok";
}

export function gstinStateCode(gstin: string): GstStateCode {
  const code = gstin.slice(0, 2);
  if (!isGstStateCode(code)) throw new Error("GSTIN has no known state code.");
  return code;
}

/** The PAN embedded in a GSTIN (characters 3–12). */
export function gstinPan(gstin: string): string {
  return gstin.slice(2, 12);
}
