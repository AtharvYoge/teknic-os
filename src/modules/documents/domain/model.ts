import type { GstStateCode } from "@/core/india";
import type { Discount, TaxType } from "@/core/money";
import type { AddressKind, DOCUMENT_TYPES, IssuerSnapshot, TermsPresentation } from "@/modules/company";
import type { CustomerSnapshot } from "@/modules/customers";

/**
 * One document model for Quotation, Proforma Invoice and Tax Invoice.
 *
 * A draft is editable. Finalizing seals its version: the issuer and customer snapshots are captured
 * again at that moment, the calculation engine's result is stored, and a number is allocated.
 * A finalized version never reads companies, customers or products again.
 *
 * Line product details (name, HSN/SAC, unit, GST rate, approved price) are copied from a
 * ProductSnapshot when the line is added. `unitPricePaise` is the price the document uses;
 * it may differ from `approvedPricePaise` (a document-level override). The product master is not
 * changed by a document.
 */

/** The same three types the company profile keeps default terms for. */
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const DOCUMENT_STATUSES = ["DRAFT", "FINALIZED", "CANCELLED"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const DISCOUNT_KINDS = ["NONE", "PERCENT", "FIXED"] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

export const MAX_LINES = 500;
export const MAX_ADVANCES = 50;

export interface DraftLineInput {
  productId: string | null;
  /** Set when the line was copied from a finalized source document during conversion. */
  sourceLineId: string | null;
  productName: string;
  description: string | null;
  hsnSac: string | null;
  unit: string | null;
  approvedPricePaise: number | null;
  gstRateBp: number | null;
  /** Decimal text, up to 3 places ("1", "0.5"). */
  quantity: string;
  /** Rupees as typed. */
  unitPrice: string;
  discountKind: DiscountKind;
  /** Percent for PERCENT, rupees for FIXED, ignored for NONE. */
  discountValue: string;
}

/**
 * Spiral Machinery layout: a specification table (Description | Type, no prices) above the price.
 * The machine itself is an ordinary priced line, so totals and tax come from the existing engine.
 */
export interface SpiralRow {
  description: string;
  type: string;
}

export const MAX_SPIRAL_ROWS = 100;
export const MAX_SPIRAL_HIGHLIGHTS = 20;

/** How a highlighted word or number prints: brand-yellow background, or bold. */
export const HIGHLIGHT_STYLES = ["HIGHLIGHT", "BOLD"] as const;
export type HighlightStyle = (typeof HIGHLIGHT_STYLES)[number];

/**
 * A word, number or phrase to showcase. Every occurrence in the specification text (machine name,
 * Kind Attn., rows and note) prints marked. Stored as data, never as HTML.
 */
export interface SpiralHighlight {
  text: string;
  style: HighlightStyle;
}
/**
 * The machine a specification-table document is for. Slicer mirrors Spiral in every respect except
 * the PDF heading and the machine's name. Absent in stored JSON means SPIRAL (every older document).
 */
export const MACHINES = ["SPIRAL", "SLICER"] as const;
export type MachineKind = (typeof MACHINES)[number];
/** STANDARD, or one of the machine layouts. */
export type DocumentLayout = "STANDARD" | MachineKind;
/** Product name of the priced line a Spiral or Slicer document starts with. */
export const MACHINE_NAMES: Readonly<Record<MachineKind, string>> = { SPIRAL: "Spiral Machine", SLICER: "Slicer Machine" };
export const SPIRAL_MACHINE_NAME = MACHINE_NAMES.SPIRAL;

export interface SpiralInput {
  rows: readonly SpiralRow[];
  note: string;
  kindAttn: string;
  /** "YYYY-MM-DD" or "". */
  discussionDate: string;
  /** Quotation and Proforma Invoice only: the PDF shows just the basic cost, without HSN/GST and totals. */
  basicOnly: boolean;
  /** Absent: SPIRAL. */
  machine?: MachineKind;
  /** Printed in a "Machine" box above the table. */
  machineName?: string;
  highlights?: readonly SpiralHighlight[];
}

export interface SpiralDetails {
  rows: readonly SpiralRow[];
  note: string | null;
  kindAttn: string | null;
  discussionDate: string | null;
  basicOnly: boolean;
  /** Absent: SPIRAL (stored only for SLICER, so Spiral documents keep their exact JSON). */
  machine?: MachineKind;
  /** Absent when blank, so older documents keep their exact JSON. */
  machineName?: string;
  /** Absent when none. */
  highlights?: readonly SpiralHighlight[];
}

/** The layout of a version from its specification details. */
export function layoutOf(spiral: { machine?: MachineKind } | null | undefined): DocumentLayout {
  if (!spiral) return "STANDARD";
  return spiral.machine ?? "SPIRAL";
}

/** A tax invoice always shows HSN/SAC, GST and the tax summary. */
export function basicOnlyAllowed(type: DocumentType): boolean {
  return type !== "TAX_INVOICE";
}

export interface DraftAdvanceInput {
  receivedOn: string;
  amount: string;
  reference: string;
}

export interface DocumentDraftInput {
  customerId: string | null;
  /** The chosen last part of the number ("12", "012A"); blank or absent: the next free number. */
  number?: string;
  documentDate: string;
  validUntil: string;
  dueDate: string;
  paymentTerms: string;
  customerReference: string;
  customerReferenceDate: string;
  internalReference: string;
  /** "" means the customer's GST state. */
  placeOfSupplyStateCode: string;
  terms: string;
  declaration: string;
  notes: string;
  jurisdiction: string;
  /** Company address printed on the document: "REGISTERED", "PLANT", or "" for the company default. */
  issuerAddressKind: string;
  /** Bank details on this document: "SHOW", "HIDE", or "" for the company setting. */
  showBankDetails: string;
  /** Terms on this document: "QR", "PAGE", or "" for the company setting. */
  termsPresentation: string;
  /** Explicit round-off in rupees, may be negative. "" is none. */
  roundingAdjustment: string;
  /** Null: the standard layout. */
  spiral?: SpiralInput | null;
  lines: readonly DraftLineInput[];
  advances: readonly DraftAdvanceInput[];
}

export interface NormalizedLine {
  productId: string | null;
  sourceLineId: string | null;
  productName: string;
  description: string | null;
  hsnSac: string | null;
  unit: string | null;
  approvedPricePaise: number | null;
  gstRateBp: number;
  quantityMilli: number;
  unitPricePaise: number;
  discount: Discount;
}

export interface NormalizedAdvance {
  receivedOn: string;
  amountPaise: number;
  reference: string | null;
}

export interface NormalizedDraft {
  customerId: string | null;
  /** Upper-cased, 1 to 8 letters or digits; null: the next free number. Padded when saved. */
  requestedNumber?: string | null;
  documentDate: string;
  validUntil: string | null;
  dueDate: string | null;
  paymentTerms: string | null;
  customerReference: string | null;
  customerReferenceDate: string | null;
  internalReference: string | null;
  placeOfSupplyStateCode: GstStateCode | null;
  terms: string | null;
  declaration: string | null;
  notes: string | null;
  jurisdiction: string | null;
  /** Null: the company default at finalization. */
  issuerAddressKind: AddressKind | null;
  /** Null: the company setting at finalization. */
  showBankDetails: boolean | null;
  /** Null: the company setting at finalization. */
  termsPresentation: TermsPresentation | null;
  roundingAdjustmentPaise: number;
  spiral: SpiralDetails | null;
  lines: readonly NormalizedLine[];
  advances: readonly NormalizedAdvance[];
}

export interface LineAmounts {
  grossPaise: number;
  discountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  lineTotalPaise: number;
}

export interface DocumentLine extends NormalizedLine {
  id: string;
  lineNo: number;
  /** Engine result for this line. Null on a draft that cannot be calculated yet. */
  amounts: LineAmounts | null;
}

export interface DocumentAdvance extends NormalizedAdvance {
  id: string;
  sortOrder: number;
}

export interface DocumentTotals {
  subtotalPaise: number;
  discountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalTaxPaise: number;
  roundingAdjustmentPaise: number;
  grandTotalPaise: number;
  totalAdvancePaise: number;
  balanceDuePaise: number;
}

export interface DocumentVersion {
  id: string;
  versionNo: number;
  isFinal: boolean;
  documentDate: string;
  validUntil: string | null;
  dueDate: string | null;
  paymentTerms: string | null;
  customerReference: string | null;
  customerReferenceDate: string | null;
  internalReference: string | null;
  placeOfSupplyStateCode: GstStateCode | null;
  companyStateCode: GstStateCode | null;
  taxType: TaxType | null;
  customerName: string | null;
  customerGstin: string | null;
  issuerSnapshot: IssuerSnapshot | null;
  customerSnapshot: CustomerSnapshot | null;
  terms: string | null;
  declaration: string | null;
  notes: string | null;
  jurisdiction: string | null;
  /** The draft's address choice. A finalized version prints `issuerSnapshot.addressKind` instead. */
  issuerAddressKind: AddressKind | null;
  /** The draft's bank-details choice. A finalized version prints `issuerSnapshot.showBankDetails` instead. */
  showBankDetails: boolean | null;
  /** The draft's terms choice. A finalized version prints `issuerSnapshot.termsPresentation` instead. */
  termsPresentation: TermsPresentation | null;
  /**
   * QR mode only: the sealed "TEKNIC OS T&C v1" text (number, SHA-256, terms) written when the
   * version was finalized. Null on drafts, in page mode, without terms, and on older documents.
   */
  termsQr: string | null;
  /**
   * The Document Designer design the version was finalized with (JSON, brand colours resolved),
   * validated again by the Rust host before printing. Null or absent: today's Classic template.
   */
  designSnapshot?: string | null;
  roundingAdjustmentPaise: number;
  totals: DocumentTotals | null;
  /** Null: the standard layout. Sealed with the version like every other field. */
  spiral: SpiralDetails | null;
  finalizedAt: string | null;
  lines: readonly DocumentLine[];
  advances: readonly DocumentAdvance[];
}

export interface RelatedDocument {
  id: string;
  type: DocumentType;
  status: DocumentStatus;
  displayNumber: string | null;
}

export interface CommercialDocument {
  id: string;
  type: DocumentType;
  status: DocumentStatus;
  customerId: string | null;
  fiscalYear: string | null;
  sequenceNumber: number | null;
  displayNumber: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  /** Set while an issued document is in Trash. The document itself is unchanged. */
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: DocumentVersion;
  /** Documents this one was converted from. */
  sources: readonly RelatedDocument[];
  /** Documents converted from this one. */
  targets: readonly RelatedDocument[];
  /**
   * A finalized document's pending revision: a newer, unsealed version edited like a draft. On
   * finalize it becomes the current version; the document keeps its number. Earlier versions stay
   * stored but are never shown.
   */
  revision?: DocumentVersion | null;
  /** When a tax invoice was marked as filed in a GST return. A filed invoice cannot be revised. */
  gstFiledAt?: string | null;
  /** A draft's chosen number part ("012", "012A"); null: the next free number at finalize. */
  requestedNumber?: string | null;
  /** The customer a pending revision will carry; null: the document's current customer. */
  revisionCustomerId?: string | null;
  /**
   * Added to the PDF file name when another document of the same type has the same number ("_" and
   * the last six characters of the id), so two documents never share a file. Empty otherwise.
   */
  fileSuffix?: string;
}

/** Another document that already has a number (compared without case). */
export interface DuplicateNumber {
  id: string;
  type: DocumentType;
  status: DocumentStatus;
  displayNumber: string | null;
  documentDate: string;
  customerId: string | null;
  customerName: string | null;
  trashed: boolean;
  /** The Spiral Machinery layout. */
  spiral: boolean;
  /** The Slicer layout. */
  slicer: boolean;
}

export interface DocumentListItem {
  id: string;
  type: DocumentType;
  status: DocumentStatus;
  displayNumber: string | null;
  documentDate: string;
  customerName: string | null;
  customerGstin: string | null;
  grandTotalPaise: number | null;
  trashedAt: string | null;
  /** The Spiral Machinery layout. */
  spiral: boolean;
  /** The Slicer layout. */
  slicer: boolean;
}

export interface DocumentSearch {
  query: string;
  type: DocumentType | null;
  status: DocumentStatus | null;
  /** Inclusive calendar dates, "" for no bound. */
  dateFrom: string;
  dateTo: string;
  /** false: ordinary lists (Trash left out). true: only documents in Trash. */
  trashed: boolean;
  /** Only this customer's documents (the customer document register). Null: every customer. */
  customerId?: string | null;
  /** true: only Spiral Machinery documents; false: only standard ones; null/absent: both. */
  spiral?: boolean | null;
  /** Only documents in this layout; takes precedence over `spiral`. Null/absent: no layout filter. */
  layout?: DocumentLayout | null;
}

/** A finalized source line and how much of it is still available to convert. */
export interface ConvertibleLine {
  line: DocumentLine;
  convertedMilli: number;
  remainingMilli: number;
}

export interface ConversionSelection {
  sourceLineId: string;
  quantityMilli: number;
}

export function emptySearch(): DocumentSearch {
  return { query: "", type: null, status: null, dateFrom: "", dateTo: "", trashed: false };
}

export function emptyDraftInput(documentDate: string): DocumentDraftInput {
  return {
    customerId: null,
    documentDate,
    validUntil: "",
    dueDate: "",
    paymentTerms: "",
    customerReference: "",
    customerReferenceDate: "",
    internalReference: "",
    placeOfSupplyStateCode: "",
    terms: "",
    declaration: "",
    notes: "",
    jurisdiction: "",
    issuerAddressKind: "",
    showBankDetails: "",
    termsPresentation: "",
    roundingAdjustment: "",
    spiral: null,
    lines: [],
    advances: [],
  };
}

export function emptySpiralInput(machine: MachineKind = "SPIRAL"): SpiralInput {
  return {
    rows: [{ description: "", type: "" }],
    note: "",
    kindAttn: "",
    discussionDate: "",
    basicOnly: false,
    ...(machine === "SLICER" ? { machine } : {}),
  };
}

export function spiralToInput(spiral: SpiralDetails | null): SpiralInput | null {
  if (!spiral) return null;
  return {
    rows: spiral.rows.map((row) => ({ ...row })),
    note: spiral.note ?? "",
    kindAttn: spiral.kindAttn ?? "",
    discussionDate: spiral.discussionDate ?? "",
    basicOnly: spiral.basicOnly,
    ...(spiral.machine === "SLICER" ? { machine: spiral.machine } : {}),
    machineName: spiral.machineName ?? "",
    highlights: (spiral.highlights ?? []).map((item) => ({ ...item })),
  };
}
