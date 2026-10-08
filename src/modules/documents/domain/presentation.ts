import type { AddressKind, IssuerSnapshot } from "@/modules/company";
import type { DocumentType } from "./model";
import type { Language } from "@/i18n/languages";

/**
 * Presentation settings for client-facing documents: what the template shows, never what it
 * calculates. Every amount in a PDF comes from the finalized version; a presentation can only
 * choose which stored text appears and where.
 *
 * This is the connection point for a future document designer. A designer would produce a
 * `DocumentPresentation` (validated data, no code), store it, and pass it to `buildPdfPayload`.
 * The Typst template reads only the resulting payload, so output stays deterministic for the same
 * finalized version and presentation. `DEFAULT_PRESENTATION` is the fallback and is what every
 * document uses today.
 */
export interface DocumentPresentation {
  id: string;
  version: 1;
  header: {
    /** "display": trade name, falling back to the legal name. "legal": always the legal name. */
    name: "display" | "legal";
    /** When the legal name is printed as a smaller line under a different display name. */
    legalNameLine: "always" | "taxInvoice" | "never";
  };
  /** "byLanguage": the Marathi logo on Marathi documents when there is one, else the main logo. */
  logo: "byLanguage" | "primary" | "none";
}

export const DEFAULT_PRESENTATION: DocumentPresentation = {
  id: "default",
  version: 1,
  header: { name: "display", legalNameLine: "taxInvoice" },
  logo: "byLanguage",
};

export interface IssuerHeader {
  name: string;
  /** Second line under the name. Only on version 1 snapshots, which keep their original layout. */
  tradeName: string | null;
  legalName: string | null;
}

/**
 * Version 1 snapshots (finalized before display names and address choice existed) keep the
 * header they were issued with: legal name, then trade name.
 */
export function issuerHeader(issuer: IssuerSnapshot, type: DocumentType, presentation: DocumentPresentation = DEFAULT_PRESENTATION): IssuerHeader {
  if (issuer.schemaVersion === 1) return { name: issuer.legalName, tradeName: issuer.tradeName, legalName: null };
  const display = issuer.tradeName?.trim() ? issuer.tradeName.trim() : null;
  const name = presentation.header.name === "display" && display ? display : issuer.legalName;
  const rule = presentation.header.legalNameLine;
  const showLegal = name !== issuer.legalName && (rule === "always" || (rule === "taxInvoice" && type === "TAX_INVOICE"));
  return { name, tradeName: null, legalName: showLegal ? issuer.legalName : null };
}

export function issuerLogo(issuer: IssuerSnapshot, language: Language, presentation: DocumentPresentation = DEFAULT_PRESENTATION) {
  if (presentation.logo === "none") return null;
  if (presentation.logo === "byLanguage" && language === "mr" && issuer.logoMr) return issuer.logoMr;
  return issuer.logo;
}

/** The address a finalized document prints, or null for a version 1 snapshot (old layout). */
export function issuerAddressKind(issuer: IssuerSnapshot): AddressKind | null {
  if (issuer.schemaVersion === 1) return null;
  return issuer.addressKind ?? null;
}
