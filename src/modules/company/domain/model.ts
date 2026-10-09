import { z } from "zod";
import type { GstStateCode } from "@/core/india";
import { inspectLogo, type CompanyLogo, type LogoMediaType } from "./logo";

/**
 * Current company profile, and the snapshot a finalized document will freeze.
 *
 * `CompanyProfile` is whatever the tables hold today. Editing it changes the next document only.
 * `IssuerSnapshot` is a detached copy of the details that were printed. schemaVersion 2 adds the
 * address chosen for the document and the Marathi logo; version 1 snapshots still parse and render.
 * A document version will store that JSON and render from it, never from these tables.
 */

export const DOCUMENT_TYPES = ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/**
 * Declaration, notes and jurisdiction are shared by every document type; the screen edits them once
 * and they are written to each type's row. Quotation's row is the one they are read back from.
 */
export const DISPLAYED_DOCUMENT_TYPE: DocumentType = "QUOTATION";

/** Default terms and conditions, one set per document type. */
export type TermsByType<T> = Record<DocumentType, T>;

export function termsForEveryType<T>(value: T): TermsByType<T> {
  return { QUOTATION: value, PROFORMA_INVOICE: value, TAX_INVOICE: value };
}

/** Company addresses a document can print. Labels come from i18n, never from the template. */
export const ADDRESS_KINDS = ["REGISTERED", "PLANT"] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];

export interface AddressInput {
  line1: string;
  line2: string;
  line3: string;
  city: string;
  state: string;
  stateCode: string;
  pincode: string;
}

export interface BankInput {
  bankName: string;
  branch: string;
  accountName: string;
  accountNumber: string;
  ifsc: string;
}

export interface CompanyInput {
  legalName: string;
  tradeName: string;
  tagline: string;
  gstin: string;
  pan: string;
  udyamNumber: string;
  stateCode: string;
  /** Prints the legal name as a smaller second line when it differs from the display name. */
  showLegalName: boolean;
  /** Name printed after "For" above the signature. Blank: see `signatureCompanyName`. */
  signatureName: string;
  signatoryName: string;
  signatoryDesignation: string;
  logo: CompanyLogo | null;
  /** Optional logo for Marathi documents. Without it Marathi documents use `logo`. */
  logoMr: CompanyLogo | null;
  registeredAddress: AddressInput;
  plantAddress: AddressInput;
  /** Address new documents print unless the draft chooses another. */
  defaultAddressKind: AddressKind;
  phone: string;
  /** Optional second number, printed after the first. */
  phone2: string;
  email: string;
  bank: BankInput;
  termsByType: TermsByType<string>;
  declaration: string;
  notes: string;
  jurisdiction: string;
}

export interface PostalAddress {
  line1: string;
  line2: string | null;
  line3: string | null;
  city: string;
  state: string;
  stateCode: GstStateCode;
  pincode: string;
}

export interface BankAccount {
  bankName: string;
  branch: string | null;
  accountName: string;
  accountNumber: string;
  ifsc: string;
}

/** One row of `company_document_defaults`. */
export interface DocumentText {
  terms: string | null;
  declaration: string | null;
  notes: string | null;
  jurisdiction: string | null;
}

export type SharedDocumentText = Omit<DocumentText, "terms">;

export interface CompanyProfile {
  id: string;
  legalName: string;
  tradeName: string | null;
  gstin: string | null;
  pan: string | null;
  udyamNumber: string | null;
  stateCode: GstStateCode | null;
  tagline: string | null;
  showLegalName: boolean;
  signatureName: string | null;
  signatoryName: string | null;
  signatoryDesignation: string | null;
  logo: CompanyLogo | null;
  logoMr: CompanyLogo | null;
  registeredAddress: PostalAddress | null;
  plantAddress: PostalAddress | null;
  defaultAddressKind: AddressKind | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  bankAccount: BankAccount | null;
  documentText: SharedDocumentText;
  termsByType: TermsByType<string | null>;
  createdAt: string;
  updatedAt: string;
}

const addressSchema = z.object({
  line1: z.string(),
  line2: z.string().nullable(),
  line3: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  stateCode: z.string(),
  pincode: z.string(),
});

const bankSchema = z.object({
  bankName: z.string(),
  branch: z.string().nullable(),
  accountName: z.string(),
  accountNumber: z.string(),
  ifsc: z.string(),
});

const logoSchema = z.object({
  mediaType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  dataBase64: z.string(),
});

/** The JSON a finalized document version will store. Versioned so later fields can be added. */
export const issuerSnapshotSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  capturedAt: z.string(),
  companyId: z.string(),
  legalName: z.string(),
  tradeName: z.string().nullable(),
  gstin: z.string().nullable(),
  pan: z.string().nullable(),
  udyamNumber: z.string().nullable(),
  stateCode: z.string().nullable(),
  tagline: z.string().nullable(),
  /** Absent on older snapshots: the presentation's legal-name rule applies (tax invoices only). */
  showLegalName: z.boolean().optional(),
  /** Absent or null: "For" uses the legal name when it is shown, else the display name. */
  signatureName: z.string().nullable().optional(),
  signatoryName: z.string().nullable(),
  signatoryDesignation: z.string().nullable(),
  logo: logoSchema.nullable(),
  registeredAddress: addressSchema.nullable(),
  plantAddress: addressSchema.nullable(),
  /** v2: the address printed on this document. Absent (v1) means the old layout: registered + works. */
  addressKind: z.enum(ADDRESS_KINDS).nullable().optional(),
  /** v2: Marathi logo, only when one was configured. */
  logoMr: logoSchema.nullable().optional(),
  phone: z.string().nullable(),
  /** Second company phone. Absent on snapshots taken before it existed. */
  phone2: z.string().nullable().optional(),
  email: z.string().nullable(),
  bankAccount: bankSchema.nullable(),
  terms: z.string().nullable(),
  declaration: z.string().nullable(),
  notes: z.string().nullable(),
  jurisdiction: z.string().nullable(),
});

export type IssuerSnapshot = z.infer<typeof issuerSnapshotSchema>;

export const EMPTY_ADDRESS: AddressInput = {
  line1: "",
  line2: "",
  line3: "",
  city: "",
  state: "",
  stateCode: "",
  pincode: "",
};

export const EMPTY_BANK: BankInput = {
  bankName: "",
  branch: "",
  accountName: "",
  accountNumber: "",
  ifsc: "",
};

export function emptyCompanyInput(): CompanyInput {
  return {
    legalName: "",
    tradeName: "",
    tagline: "",
    gstin: "",
    pan: "",
    udyamNumber: "",
    stateCode: "",
    showLegalName: true,
    signatureName: "",
    signatoryName: "",
    signatoryDesignation: "",
    logo: null,
    logoMr: null,
    registeredAddress: { ...EMPTY_ADDRESS },
    plantAddress: { ...EMPTY_ADDRESS },
    defaultAddressKind: "REGISTERED",
    phone: "",
    phone2: "",
    email: "",
    bank: { ...EMPTY_BANK },
    termsByType: termsForEveryType(""),
    declaration: "",
    notes: "",
    jurisdiction: "",
  };
}

function addressToInput(address: PostalAddress | null): AddressInput {
  if (!address) return { ...EMPTY_ADDRESS };
  return {
    line1: address.line1,
    line2: address.line2 ?? "",
    line3: address.line3 ?? "",
    city: address.city,
    state: address.state,
    stateCode: address.stateCode,
    pincode: address.pincode,
  };
}

export function profileToInput(profile: CompanyProfile): CompanyInput {
  return {
    legalName: profile.legalName,
    tradeName: profile.tradeName ?? "",
    tagline: profile.tagline ?? "",
    gstin: profile.gstin ?? "",
    pan: profile.pan ?? "",
    udyamNumber: profile.udyamNumber ?? "",
    stateCode: profile.stateCode ?? "",
    showLegalName: profile.showLegalName,
    signatureName: profile.signatureName ?? "",
    signatoryName: profile.signatoryName ?? "",
    signatoryDesignation: profile.signatoryDesignation ?? "",
    logo: profile.logo,
    logoMr: profile.logoMr,
    registeredAddress: addressToInput(profile.registeredAddress),
    plantAddress: addressToInput(profile.plantAddress),
    defaultAddressKind: profile.defaultAddressKind ?? (profile.registeredAddress || !profile.plantAddress ? "REGISTERED" : "PLANT"),
    phone: profile.phone ?? "",
    phone2: profile.phone2 ?? "",
    email: profile.email ?? "",
    bank: profile.bankAccount
      ? {
          bankName: profile.bankAccount.bankName,
          branch: profile.bankAccount.branch ?? "",
          accountName: profile.bankAccount.accountName,
          accountNumber: profile.bankAccount.accountNumber,
          ifsc: profile.bankAccount.ifsc,
        }
      : { ...EMPTY_BANK },
    termsByType: {
      QUOTATION: profile.termsByType.QUOTATION ?? "",
      PROFORMA_INVOICE: profile.termsByType.PROFORMA_INVOICE ?? "",
      TAX_INVOICE: profile.termsByType.TAX_INVOICE ?? "",
    },
    declaration: profile.documentText.declaration ?? "",
    notes: profile.documentText.notes ?? "",
    jurisdiction: profile.documentText.jurisdiction ?? "",
  };
}

/**
 * The address a document prints: the draft's choice, else the company default, else the
 * registered office. A choice whose address is not filled in falls back to the one that is.
 */
export function resolveAddressKind(profile: Pick<CompanyProfile, "registeredAddress" | "plantAddress" | "defaultAddressKind">, requested: AddressKind | null): AddressKind | null {
  const wanted = requested ?? profile.defaultAddressKind ?? "REGISTERED";
  const has = (kind: AddressKind) => (kind === "REGISTERED" ? profile.registeredAddress : profile.plantAddress) !== null;
  if (has(wanted)) return wanted;
  const other: AddressKind = wanted === "REGISTERED" ? "PLANT" : "REGISTERED";
  return has(other) ? other : null;
}

function copyLogo(logo: CompanyLogo | null) {
  return logo ? { mediaType: logo.mediaType, dataBase64: logo.dataBase64 } : null;
}

/**
 * A new object. Mutating the profile afterwards does not change it. `terms` is the default for
 * `documentType`; the document version stores the terms actually printed.
 */
export function toIssuerSnapshot(
  profile: CompanyProfile,
  capturedAt: string,
  addressKind: AddressKind | null = null,
  documentType: DocumentType = DISPLAYED_DOCUMENT_TYPE,
): IssuerSnapshot {
  const snapshot: IssuerSnapshot = {
    schemaVersion: 2,
    capturedAt,
    companyId: profile.id,
    legalName: profile.legalName,
    tradeName: profile.tradeName,
    gstin: profile.gstin,
    pan: profile.pan,
    udyamNumber: profile.udyamNumber,
    stateCode: profile.stateCode,
    tagline: profile.tagline,
    showLegalName: profile.showLegalName,
    signatureName: profile.signatureName,
    signatoryName: profile.signatoryName,
    signatoryDesignation: profile.signatoryDesignation,
    logo: copyLogo(profile.logo),
    registeredAddress: profile.registeredAddress ? { ...profile.registeredAddress } : null,
    plantAddress: profile.plantAddress ? { ...profile.plantAddress } : null,
    addressKind: resolveAddressKind(profile, addressKind),
    logoMr: copyLogo(profile.logoMr),
    phone: profile.phone,
    phone2: profile.phone2,
    email: profile.email,
    bankAccount: profile.bankAccount ? { ...profile.bankAccount } : null,
    terms: profile.termsByType[documentType],
    declaration: profile.documentText.declaration,
    notes: profile.documentText.notes,
    jurisdiction: profile.documentText.jurisdiction,
  };
  return issuerSnapshotSchema.parse(snapshot);
}

export interface CompanyAuditValue {
  id: string;
  legalName: string;
  tradeName: string | null;
  gstin: string | null;
  pan: string | null;
  udyamNumber: string | null;
  stateCode: string | null;
  tagline: string | null;
  showLegalName: boolean;
  signatureName: string | null;
  signatoryName: string | null;
  signatoryDesignation: string | null;
  logo: { mediaType: LogoMediaType; byteLength: number } | null;
  logoMr: { mediaType: LogoMediaType; byteLength: number } | null;
  registeredAddress: PostalAddress | null;
  plantAddress: PostalAddress | null;
  defaultAddressKind: AddressKind | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  bankAccount: BankAccount | null;
  documentText: SharedDocumentText;
  termsByType: TermsByType<string | null>;
}

/** Audit payload. The logo bytes are not repeated; only the type and size are. */
export function companyAuditValue(profile: CompanyProfile): CompanyAuditValue {
  const logo = profile.logo ? inspectLogo(profile.logo) : null;
  const logoMr = profile.logoMr ? inspectLogo(profile.logoMr) : null;
  return {
    id: profile.id,
    legalName: profile.legalName,
    tradeName: profile.tradeName,
    gstin: profile.gstin,
    pan: profile.pan,
    udyamNumber: profile.udyamNumber,
    stateCode: profile.stateCode,
    tagline: profile.tagline,
    showLegalName: profile.showLegalName,
    signatureName: profile.signatureName,
    signatoryName: profile.signatoryName,
    signatoryDesignation: profile.signatoryDesignation,
    logo: profile.logo && logo?.ok ? { mediaType: profile.logo.mediaType, byteLength: logo.byteLength } : null,
    logoMr: profile.logoMr && logoMr?.ok ? { mediaType: profile.logoMr.mediaType, byteLength: logoMr.byteLength } : null,
    registeredAddress: profile.registeredAddress ? { ...profile.registeredAddress } : null,
    plantAddress: profile.plantAddress ? { ...profile.plantAddress } : null,
    defaultAddressKind: profile.defaultAddressKind,
    phone: profile.phone,
    phone2: profile.phone2,
    email: profile.email,
    bankAccount: profile.bankAccount,
    documentText: profile.documentText,
    termsByType: { ...profile.termsByType },
  };
}

/** What validation produces. The service adds ids and the repository writes it. */
export interface NormalizedCompany {
  legalName: string;
  tradeName: string | null;
  gstin: string | null;
  pan: string | null;
  udyamNumber: string | null;
  stateCode: GstStateCode | null;
  tagline: string | null;
  showLegalName: boolean;
  signatureName: string | null;
  signatoryName: string | null;
  signatoryDesignation: string | null;
  logo: CompanyLogo | null;
  logoMr: CompanyLogo | null;
  registeredAddress: PostalAddress | null;
  plantAddress: PostalAddress | null;
  defaultAddressKind: AddressKind | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  bankAccount: BankAccount | null;
  documentText: SharedDocumentText;
  termsByType: TermsByType<string | null>;
}
