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

/**
 * Which logo client documents print. AUTO: the Marathi logo on Marathi documents when there is
 * one, else the main logo. EN / MR: only that logo. BOTH: Marathi below English. A chosen logo that was
 * never uploaded is simply left out.
 */
export const LOGO_DISPLAYS = ["AUTO", "EN", "MR", "BOTH"] as const;
export type LogoDisplay = (typeof LOGO_DISPLAYS)[number];

/** How client documents carry their terms: a page after the signature, or a QR code of them. */
export const TERMS_PRESENTATIONS = ["PAGE", "QR"] as const;
export type TermsPresentation = (typeof TERMS_PRESENTATIONS)[number];

/** Printed logo height (mm). The stored image is never resized. Limits match the database CHECK. */
export const LOGO_HEIGHT_MM = { min: 10, default: 18, max: 30 } as const;
/** Overall document text size, percent of the original 8.5 pt. Limits match the database CHECK. */
export const FONT_SCALE_PERCENT = { min: 85, default: 100, max: 125 } as const;
/** Item description text size, percent of the standard size. Limits match the database CHECK. */
export const DESCRIPTION_SCALE_PERCENT = { min: 70, default: 100, max: 130 } as const;
/** Gap between the logos and the company information in the header, in mm. */
export const INFO_GAP_MM = { min: 0, default: 4, max: 40 } as const;
/** The header area logos may be placed in (mm). Placements are clamped to it. */
export const LOGO_AREA_MM = { width: 70, height: 40 } as const;

/** Where a logo sits inside the logo area, in whole millimetres from its top-left corner. */
export interface LogoPlacement {
  xMm: number;
  yMm: number;
  heightMm: number;
}

/** Trims applied to the uploaded original, in percent of its width/height (left + right < 100). */
export interface LogoCrop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const logoPlacementSchema = z.object({
  xMm: z.int().min(0).max(LOGO_AREA_MM.width),
  yMm: z.int().min(0).max(LOGO_AREA_MM.height),
  heightMm: z.int().min(LOGO_HEIGHT_MM.min).max(LOGO_HEIGHT_MM.max),
});

export const logoCropSchema = z.object({
  left: z.number().min(0).max(95),
  top: z.number().min(0).max(95),
  right: z.number().min(0).max(95),
  bottom: z.number().min(0).max(95),
});

/** The standard position of the n-th printed logo: stacked, left-aligned, 3 mm apart. */
export function defaultLogoPlacement(index: number, heightMm: number): LogoPlacement {
  return { xMm: 0, yMm: index * (heightMm + 3), heightMm };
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
  logoDisplay: LogoDisplay;
  logoHeightMm: number;
  fontScalePercent: number;
  logoPlacementEn: LogoPlacement | null;
  logoPlacementMr: LogoPlacement | null;
  descriptionScalePercent: number;
  infoGapMm: number;
  /** The uploaded original of the logo, kept for re-cropping. Null: the logo itself is the original. */
  logoSource: CompanyLogo | null;
  logoMrSource: CompanyLogo | null;
  logoCrop: LogoCrop | null;
  logoMrCrop: LogoCrop | null;
  /** Company default; a draft may choose otherwise. */
  showBankDetails: boolean;
  /** Company default for new documents; a draft may choose otherwise. */
  termsPresentation: TermsPresentation;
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
  /** https link to each type's terms page; the QR prints it. Empty: no link. */
  termsUrlByType: TermsByType<string>;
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
  /** Optional since schema 27. */
  stateCode: GstStateCode | null;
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
  termsUrl: string | null;
  declaration: string | null;
  notes: string | null;
  jurisdiction: string | null;
}

export type SharedDocumentText = Omit<DocumentText, "terms" | "termsUrl">;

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
  logoDisplay: LogoDisplay;
  logoHeightMm: number;
  fontScalePercent: number;
  logoPlacementEn: LogoPlacement | null;
  logoPlacementMr: LogoPlacement | null;
  descriptionScalePercent: number;
  infoGapMm: number;
  /** The uploaded original of the logo, kept for re-cropping. Null: the logo itself is the original. */
  logoSource: CompanyLogo | null;
  logoMrSource: CompanyLogo | null;
  logoCrop: LogoCrop | null;
  logoMrCrop: LogoCrop | null;
  showBankDetails: boolean;
  termsPresentation: TermsPresentation;
  registeredAddress: PostalAddress | null;
  plantAddress: PostalAddress | null;
  defaultAddressKind: AddressKind | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  bankAccount: BankAccount | null;
  documentText: SharedDocumentText;
  termsByType: TermsByType<string | null>;
  termsUrlByType: TermsByType<string | null>;
  createdAt: string;
  updatedAt: string;
}

const addressSchema = z.object({
  line1: z.string(),
  line2: z.string().nullable(),
  line3: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  stateCode: z.string().nullable(),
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
  /** Absent on older snapshots: AUTO. */
  logoDisplay: z.enum(LOGO_DISPLAYS).optional(),
  /** Absent on older snapshots: the original 18 mm. */
  logoHeightMm: z.int().min(LOGO_HEIGHT_MM.min).max(LOGO_HEIGHT_MM.max).optional(),
  /** Absent on older snapshots: 100 (the original sizes). */
  fontScalePercent: z.int().min(FONT_SCALE_PERCENT.min).max(FONT_SCALE_PERCENT.max).optional(),
  /** Absent on older snapshots, or null: the standard stacked position. */
  logoPlacementEn: logoPlacementSchema.nullable().optional(),
  logoPlacementMr: logoPlacementSchema.nullable().optional(),
  /** Absent on older snapshots: 100. */
  descriptionScalePercent: z.int().min(DESCRIPTION_SCALE_PERCENT.min).max(DESCRIPTION_SCALE_PERCENT.max).optional(),
  infoGapMm: z.int().min(INFO_GAP_MM.min).max(INFO_GAP_MM.max).optional(),
  /** The resolved choice for this document. Absent on older snapshots: shown when there is an account. */
  showBankDetails: z.boolean().optional(),
  /** The resolved choice for this document. Absent on older snapshots: the terms page. */
  termsPresentation: z.enum(TERMS_PRESENTATIONS).optional(),
  phone: z.string().nullable(),
  /** Second company phone. Absent on snapshots taken before it existed. */
  phone2: z.string().nullable().optional(),
  email: z.string().nullable(),
  bankAccount: bankSchema.nullable(),
  terms: z.string().nullable(),
  /** The terms link for this document type when it was finalized. Absent on older snapshots. */
  termsUrl: z.string().nullable().optional(),
  /** SHA-256 (hex) of the version's own terms as printed, set at finalization. Absent on older snapshots. */
  termsSha256: z.string().nullable().optional(),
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
    logoDisplay: "AUTO",
    logoHeightMm: LOGO_HEIGHT_MM.default,
    fontScalePercent: FONT_SCALE_PERCENT.default,
    logoPlacementEn: null,
    logoPlacementMr: null,
    descriptionScalePercent: DESCRIPTION_SCALE_PERCENT.default,
    infoGapMm: INFO_GAP_MM.default,
    logoSource: null,
    logoMrSource: null,
    logoCrop: null,
    logoMrCrop: null,
    showBankDetails: true,
    termsPresentation: "PAGE",
    registeredAddress: { ...EMPTY_ADDRESS },
    plantAddress: { ...EMPTY_ADDRESS },
    defaultAddressKind: "REGISTERED",
    phone: "",
    phone2: "",
    email: "",
    bank: { ...EMPTY_BANK },
    termsByType: termsForEveryType(""),
    termsUrlByType: termsForEveryType(""),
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
    stateCode: address.stateCode ?? "",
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
    logoDisplay: profile.logoDisplay,
    logoHeightMm: profile.logoHeightMm,
    fontScalePercent: profile.fontScalePercent,
    logoPlacementEn: profile.logoPlacementEn ? { ...profile.logoPlacementEn } : null,
    logoPlacementMr: profile.logoPlacementMr ? { ...profile.logoPlacementMr } : null,
    descriptionScalePercent: profile.descriptionScalePercent,
    infoGapMm: profile.infoGapMm,
    logoSource: profile.logoSource,
    logoMrSource: profile.logoMrSource,
    logoCrop: profile.logoCrop ? { ...profile.logoCrop } : null,
    logoMrCrop: profile.logoMrCrop ? { ...profile.logoMrCrop } : null,
    showBankDetails: profile.showBankDetails,
    termsPresentation: profile.termsPresentation,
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
    termsUrlByType: {
      QUOTATION: profile.termsUrlByType.QUOTATION ?? "",
      PROFORMA_INVOICE: profile.termsUrlByType.PROFORMA_INVOICE ?? "",
      TAX_INVOICE: profile.termsUrlByType.TAX_INVOICE ?? "",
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
 * `documentType`; the document version stores the terms actually printed. `showBankDetails` is the
 * draft's choice; null takes the company setting, and so does `termsPresentation`. Appearance
 * settings are frozen with it.
 */
export function toIssuerSnapshot(
  profile: CompanyProfile,
  capturedAt: string,
  addressKind: AddressKind | null = null,
  documentType: DocumentType = DISPLAYED_DOCUMENT_TYPE,
  showBankDetails: boolean | null = null,
  termsPresentation: TermsPresentation | null = null,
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
    logoDisplay: profile.logoDisplay,
    logoHeightMm: profile.logoHeightMm,
    fontScalePercent: profile.fontScalePercent,
    logoPlacementEn: profile.logoPlacementEn ? { ...profile.logoPlacementEn } : null,
    logoPlacementMr: profile.logoPlacementMr ? { ...profile.logoPlacementMr } : null,
    descriptionScalePercent: profile.descriptionScalePercent,
    infoGapMm: profile.infoGapMm,
    showBankDetails: showBankDetails ?? profile.showBankDetails,
    termsPresentation: termsPresentation ?? profile.termsPresentation,
    phone: profile.phone,
    phone2: profile.phone2,
    email: profile.email,
    bankAccount: profile.bankAccount ? { ...profile.bankAccount } : null,
    terms: profile.termsByType[documentType],
    termsUrl: profile.termsUrlByType[documentType],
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
  logoDisplay: LogoDisplay;
  logoHeightMm: number;
  fontScalePercent: number;
  logoPlacementEn: LogoPlacement | null;
  logoPlacementMr: LogoPlacement | null;
  descriptionScalePercent: number;
  infoGapMm: number;
  showBankDetails: boolean;
  termsPresentation: TermsPresentation;
  registeredAddress: PostalAddress | null;
  plantAddress: PostalAddress | null;
  defaultAddressKind: AddressKind | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  bankAccount: BankAccount | null;
  documentText: SharedDocumentText;
  termsByType: TermsByType<string | null>;
  termsUrlByType: TermsByType<string | null>;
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
    logoDisplay: profile.logoDisplay,
    logoHeightMm: profile.logoHeightMm,
    fontScalePercent: profile.fontScalePercent,
    logoPlacementEn: profile.logoPlacementEn ? { ...profile.logoPlacementEn } : null,
    logoPlacementMr: profile.logoPlacementMr ? { ...profile.logoPlacementMr } : null,
    descriptionScalePercent: profile.descriptionScalePercent,
    infoGapMm: profile.infoGapMm,
    showBankDetails: profile.showBankDetails,
    termsPresentation: profile.termsPresentation,
    registeredAddress: profile.registeredAddress ? { ...profile.registeredAddress } : null,
    plantAddress: profile.plantAddress ? { ...profile.plantAddress } : null,
    defaultAddressKind: profile.defaultAddressKind,
    phone: profile.phone,
    phone2: profile.phone2,
    email: profile.email,
    bankAccount: profile.bankAccount,
    documentText: profile.documentText,
    termsByType: { ...profile.termsByType },
    termsUrlByType: { ...profile.termsUrlByType },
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
  logoDisplay: LogoDisplay;
  logoHeightMm: number;
  fontScalePercent: number;
  logoPlacementEn: LogoPlacement | null;
  logoPlacementMr: LogoPlacement | null;
  descriptionScalePercent: number;
  infoGapMm: number;
  /** The uploaded original of the logo, kept for re-cropping. Null: the logo itself is the original. */
  logoSource: CompanyLogo | null;
  logoMrSource: CompanyLogo | null;
  logoCrop: LogoCrop | null;
  logoMrCrop: LogoCrop | null;
  showBankDetails: boolean;
  termsPresentation: TermsPresentation;
  registeredAddress: PostalAddress | null;
  plantAddress: PostalAddress | null;
  defaultAddressKind: AddressKind | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  bankAccount: BankAccount | null;
  documentText: SharedDocumentText;
  termsByType: TermsByType<string | null>;
  termsUrlByType: TermsByType<string | null>;
}
