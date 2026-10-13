import { sha256Hex } from "@/core/hash";
export { TERMS_PRESENTATIONS, type TermsPresentation } from "@/modules/company";
export { TERMS_URL_MAX_LENGTH, isTermsUrl } from "@/modules/company";

/**
 * Terms & Conditions as a QR code: a link to the company's terms page for the document type.
 *
 * At finalization of a QR-mode document the version stores the link (`terms_qr`) and the issuer
 * snapshot records the same link plus the SHA-256 of the version's exact terms text. The QR holds
 * only that captured link, so it stays a small, low-version code; later Company Settings changes
 * never alter it. With no link the full terms page is printed instead (never a QR without a link).
 *
 * Documents finalized by the first release stored the terms text itself ("TEKNIC OS T&C v1 ...")
 * as the QR. Those dense codes are not reproduced: such documents print their own stored terms on
 * the full terms page.
 */

/** First line of the text-QR format of the first release, recognised only to fall back to the page. */
export const LEGACY_TERMS_QR_FORMAT = "TEKNIC OS T&C v1";

/** Printed exactly as specified, in English and Marathi documents alike. */
export const TERMS_QR_LABELS = { above: "Scan the QR", below: "For T&C*" } as const;

/** Line endings as \n; nothing else changes. */
export function canonicalTerms(terms: string): string {
  return terms.replace(/\r\n?/g, "\n");
}

/** SHA-256 (hex) of the canonical terms text, as captured in the snapshot. */
export function termsSha256(terms: string): string {
  return sha256Hex(canonicalTerms(terms));
}
