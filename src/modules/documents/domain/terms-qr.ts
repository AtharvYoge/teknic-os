import { sha256Hex } from "@/core/hash";
export { TERMS_PRESENTATIONS, type TermsPresentation } from "@/modules/company";

/**
 * Terms & Conditions as a QR code instead of a printed page.
 *
 * At finalization the version's own terms are sealed as plain text, version 1:
 *
 *   TEKNIC OS T&C v1
 *   Document: QTN/2030-31/001
 *   SHA-256: <hex digest of the terms below, UTF-8>
 *   (blank line)
 *   <the terms, line breaks as \n>
 *
 * The QR holds that text itself, not a link, so it can never show newer terms. It is stored on
 * the finalized version and printed as stored; the Rust host checks the digest before drawing.
 */

export const TERMS_QR_FORMAT = "TEKNIC OS T&C v1";

/**
 * Largest QR text in UTF-8 bytes: QR version 25 (117 × 117 modules) at the lowest error correction,
 * so it prints at about 38 mm with modules over 0.3 mm. The host enforces the same number.
 * Devanagari takes three bytes a character.
 */
export const TERMS_QR_MAX_BYTES = 1272;

/** Printed exactly as specified, in English and Marathi documents alike. */
export const TERMS_QR_LABELS = { above: "Scan the QR", below: "For T&C*" } as const;

export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Line endings as \n; nothing else changes. */
export function canonicalTerms(terms: string): string {
  return terms.replace(/\r\n?/g, "\n");
}

export function termsQrText(displayNumber: string, terms: string): string {
  const canonical = canonicalTerms(terms);
  return `${TERMS_QR_FORMAT}\nDocument: ${displayNumber}\nSHA-256: ${sha256Hex(canonical)}\n\n${canonical}`;
}

export interface TermsQrSize {
  bytes: number;
  limit: number;
  fits: boolean;
}

/** The longest number a series can make: a 16-character prefix and six digits. */
const LONGEST_NUMBER = `${"X".repeat(16)}/2030-31/000000`;

/** Size of the QR text these terms would make; without a number, the longest possible one. */
export function termsQrSize(terms: string, displayNumber = LONGEST_NUMBER): TermsQrSize {
  const bytes = utf8Length(termsQrText(displayNumber, terms));
  return { bytes, limit: TERMS_QR_MAX_BYTES, fits: bytes <= TERMS_QR_MAX_BYTES };
}

/** The terms inside a sealed QR text, or null when the text is not a valid version 1 QR. */
export function termsFromQrText(text: string): { displayNumber: string; sha256: string; terms: string } | null {
  const split = text.indexOf("\n\n");
  if (split < 0) return null;
  const [format, document, digest, ...rest] = text.slice(0, split).split("\n");
  const terms = text.slice(split + 2);
  if (format !== TERMS_QR_FORMAT || rest.length > 0 || !document?.startsWith("Document: ") || !digest?.startsWith("SHA-256: ")) return null;
  const sha256 = digest.slice("SHA-256: ".length);
  if (sha256 !== sha256Hex(terms)) return null;
  return { displayNumber: document.slice("Document: ".length), sha256, terms };
}
