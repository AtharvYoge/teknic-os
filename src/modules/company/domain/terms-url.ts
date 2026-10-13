/**
 * Terms & Conditions link printed as a QR. Only short https links: the printed QR then stays a
 * low version (28 mm wide with modules of at least 0.68 mm) that phones read from paper and from a screen.
 * The Rust host enforces the same rules before drawing.
 */
export const TERMS_URL_MAX_LENGTH = 60;

export function isTermsUrl(url: string): boolean {
  if (url.length > TERMS_URL_MAX_LENGTH || !/^https:\/\/[\x21-\x7e]+$/.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.includes(".") && parsed.username === "" && parsed.password === "";
  } catch {
    return false;
  }
}
