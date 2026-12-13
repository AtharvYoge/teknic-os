import { AppError, isAppError } from "@/core/errors";
import { isCalendarDate, isGstStateCode } from "@/core/india";
import {
  isSupportedGstRate,
  parsePercentBasisPoints,
  parseQuantityMilli,
  parseRupeesToPaise,
  type Discount,
} from "@/core/money";
import {
  MAX_ADVANCES,
  MAX_LINES,
  MAX_SPIRAL_ROWS,
  type DocumentDraftInput,
  type SpiralDetails,
  type SpiralInput,
  type SpiralRow,
  type SpiralHighlight,
  HIGHLIGHT_STYLES,
  MAX_SPIRAL_HIGHLIGHTS,
  type DraftLineInput,
  type NormalizedAdvance,
  type NormalizedDraft,
  type NormalizedLine,
} from "./model";
import { NUMBER_PART_PATTERN } from "./numbering";

export const DOCUMENT_VALIDATION_CODES = [
  "required",
  "tooLong",
  "tooMany",
  "date",
  "quantity",
  "price",
  "discount",
  "gstRate",
  "advance",
  "rounding",
  "placeOfSupply",
  "customerRequired",
  "customerInactive",
  "productInactive",
  "customerState",
  "issuerRequired",
  "issuerState",
  "issuerGstin",
  "noLines",
  "overConverted",
  "total",
  "prefix",
  "digits",
  "sequence",
  "sequenceInUse",
  "numberRequired",
  "renumberTaken",
  "termsTooLongForQr",
  "revisionFiscalYear",
  "number",
] as const;

export type DocumentValidationCode = (typeof DOCUMENT_VALIDATION_CODES)[number];

export interface FieldError {
  /** "customer", "documentDate", "lines.2.quantity", "advances.0.amount", … */
  path: string;
  code: DocumentValidationCode;
}

/** Field-level failure. Nothing was written. `fields` is what the editor highlights. */
export class DocumentValidationError extends AppError {
  readonly fields: readonly FieldError[];

  constructor(fields: readonly FieldError[]) {
    super("VALIDATION_FAILED", "errors.validation", {
      detail: fields.map((field) => `${field.path}: ${field.code}`).join("; "),
    });
    this.name = "DocumentValidationError";
    this.fields = fields;
  }
}

function optional(value: string, path: string, max: number, fields: FieldError[]): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > max) fields.push({ path, code: "tooLong" });
  return trimmed;
}

function optionalDate(value: string, path: string, fields: FieldError[]): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (!isCalendarDate(trimmed)) {
    fields.push({ path, code: "date" });
    return null;
  }
  return trimmed;
}

/** Runs a parser from the money module and records its failure as a field error. */
function attempt<T>(parse: () => T, path: string, code: DocumentValidationCode, fields: FieldError[]): T | null {
  try {
    return parse();
  } catch (error) {
    if (!isAppError(error)) throw error;
    fields.push({ path, code });
    return null;
  }
}

function parseLine(line: DraftLineInput, index: number, fields: FieldError[]): NormalizedLine | null {
  const at = (field: string) => `lines.${String(index)}.${field}`;
  const before = fields.length;
  const name = line.productName.trim();
  if (name === "") fields.push({ path: at("productName"), code: "required" });
  else if (name.length > 200) fields.push({ path: at("productName"), code: "tooLong" });

  const quantityMilli = attempt(() => parseQuantityMilli(line.quantity), at("quantity"), "quantity", fields);
  if (quantityMilli === 0) fields.push({ path: at("quantity"), code: "quantity" });
  const unitPricePaise = attempt(() => parseRupeesToPaise(line.unitPrice), at("unitPrice"), "price", fields);
  if (line.gstRateBp === null || !isSupportedGstRate(line.gstRateBp)) fields.push({ path: at("gstRate"), code: "gstRate" });

  let discount: Discount | null = { kind: "none" };
  if (line.discountKind === "PERCENT") {
    const basisPoints = attempt(() => parsePercentBasisPoints(line.discountValue), at("discount"), "discount", fields);
    discount = basisPoints === null ? null : { kind: "percent", basisPoints };
  } else if (line.discountKind === "FIXED") {
    const paise = attempt(() => parseRupeesToPaise(line.discountValue), at("discount"), "discount", fields);
    discount = paise === null ? null : { kind: "fixed", paise };
  }

  if (fields.length > before || quantityMilli === null || unitPricePaise === null || discount === null || line.gstRateBp === null) {
    return null;
  }
  return {
    productId: line.productId,
    sourceLineId: line.sourceLineId,
    productName: name,
    description: line.description?.trim() ? line.description.trim() : null,
    hsnSac: line.hsnSac?.trim() ? line.hsnSac.trim() : null,
    unit: line.unit?.trim() ? line.unit.trim() : null,
    approvedPricePaise: line.approvedPricePaise,
    gstRateBp: line.gstRateBp,
    quantityMilli,
    unitPricePaise,
    discount,
  };
}

/**
 * Turns the editor form into a normalized draft, or throws `DocumentValidationError` listing every
 * problem. Does not touch the database and does not calculate totals (the engine does that).
 */
/** "" or a missing value means the company default, resolved at finalization. */
function addressKindOf(value: string | undefined, fields: FieldError[]): NormalizedDraft["issuerAddressKind"] {
  const text = (value ?? "").trim();
  if (text === "") return null;
  if (text === "REGISTERED" || text === "PLANT") return text;
  fields.push({ path: "issuerAddressKind", code: "required" });
  return null;
}

/** "" or a missing value means the company setting, resolved at finalization. */
function bankChoiceOf(value: string | undefined, fields: FieldError[]): boolean | null {
  const text = (value ?? "").trim();
  if (text === "") return null;
  if (text === "SHOW" || text === "HIDE") return text === "SHOW";
  fields.push({ path: "showBankDetails", code: "required" });
  return null;
}

/** "" or a missing value means the company setting, resolved at finalization. */
function termsChoiceOf(value: string | undefined, fields: FieldError[]): NormalizedDraft["termsPresentation"] {
  const text = (value ?? "").trim();
  if (text === "") return null;
  if (text === "QR" || text === "PAGE") return text;
  fields.push({ path: "termsPresentation", code: "required" });
  return null;
}

function spiralOf(input: SpiralInput | null | undefined, fields: FieldError[]): SpiralDetails | null {
  if (!input) return null;
  const rows: SpiralRow[] = [];
  input.rows.forEach((row, index) => {
    const description = row.description.trim();
    const type = row.type.trim();
    if (description === "" && type === "") return;
    if (description.length > 2000) fields.push({ path: `spiral.rows.${String(index)}.description`, code: "tooLong" });
    if (type.length > 2000) fields.push({ path: `spiral.rows.${String(index)}.type`, code: "tooLong" });
    rows.push({ description, type });
  });
  if (rows.length > MAX_SPIRAL_ROWS) fields.push({ path: "spiral.rows", code: "tooLong" });
  const machineName = optional(input.machineName ?? "", "spiral.machineName", 200, fields);
  const highlights: SpiralHighlight[] = [];
  (input.highlights ?? []).forEach((item, index) => {
    const text = item.text.trim();
    if (text === "") return;
    if (text.length > 200) fields.push({ path: `spiral.highlights.${String(index)}`, code: "tooLong" });
    if (!HIGHLIGHT_STYLES.includes(item.style)) fields.push({ path: `spiral.highlights.${String(index)}`, code: "required" });
    highlights.push({ text, style: item.style });
  });
  if (highlights.length > MAX_SPIRAL_HIGHLIGHTS) fields.push({ path: "spiral.highlights", code: "tooLong" });
  return {
    rows,
    note: optional(input.note, "spiral.note", 8000, fields),
    kindAttn: optional(input.kindAttn, "spiral.kindAttn", 200, fields),
    discussionDate: optionalDate(input.discussionDate, "spiral.discussionDate", fields),
    basicOnly: input.basicOnly,
    ...(input.machine === "SLICER" ? { machine: "SLICER" as const } : {}),
    ...(machineName ? { machineName } : {}),
    ...(highlights.length > 0 ? { highlights } : {}),
  };
}

export function parseDraftInput(input: DocumentDraftInput): NormalizedDraft {
  const fields: FieldError[] = [];

  const documentDate = input.documentDate.trim();
  if (!isCalendarDate(documentDate)) fields.push({ path: "documentDate", code: "date" });

  const placeText = input.placeOfSupplyStateCode.trim();
  let placeOfSupplyStateCode: NormalizedDraft["placeOfSupplyStateCode"] = null;
  if (placeText !== "") {
    if (isGstStateCode(placeText)) placeOfSupplyStateCode = placeText;
    else fields.push({ path: "placeOfSupply", code: "placeOfSupply" });
  }

  const roundingText = input.roundingAdjustment.trim();
  const roundingAdjustmentPaise =
    roundingText === "" ? 0 : attempt(() => parseRupeesToPaise(roundingText, { signed: true }), "roundingAdjustment", "rounding", fields);

  if (input.lines.length > MAX_LINES) fields.push({ path: "lines", code: "tooMany" });
  const lines: NormalizedLine[] = [];
  input.lines.forEach((line, index) => {
    const parsed = parseLine(line, index, fields);
    if (parsed) lines.push(parsed);
  });

  if (input.advances.length > MAX_ADVANCES) fields.push({ path: "advances", code: "tooMany" });
  const advances: NormalizedAdvance[] = [];
  input.advances.forEach((advance, index) => {
    const at = (field: string) => `advances.${String(index)}.${field}`;
    const before = fields.length;
    const receivedOn = advance.receivedOn.trim();
    if (!isCalendarDate(receivedOn)) fields.push({ path: at("receivedOn"), code: "date" });
    const amountPaise = attempt(() => parseRupeesToPaise(advance.amount), at("amount"), "advance", fields);
    if (amountPaise === 0) fields.push({ path: at("amount"), code: "advance" });
    const reference = optional(advance.reference, at("reference"), 200, fields);
    if (fields.length === before && amountPaise !== null) advances.push({ receivedOn, amountPaise, reference });
  });

  const numberText = (input.number ?? "").trim().toUpperCase();
  if (numberText !== "" && (!NUMBER_PART_PATTERN.test(numberText) || /^0+$/.test(numberText))) {
    fields.push({ path: "number", code: "number" });
  }
  const normalized: NormalizedDraft = {
    customerId: input.customerId,
    requestedNumber: numberText === "" ? null : numberText,
    documentDate,
    validUntil: optionalDate(input.validUntil, "validUntil", fields),
    dueDate: optionalDate(input.dueDate, "dueDate", fields),
    paymentTerms: optional(input.paymentTerms, "paymentTerms", 500, fields),
    customerReference: optional(input.customerReference, "customerReference", 100, fields),
    customerReferenceDate: optionalDate(input.customerReferenceDate, "customerReferenceDate", fields),
    internalReference: optional(input.internalReference, "internalReference", 100, fields),
    placeOfSupplyStateCode,
    terms: optional(input.terms, "terms", 8000, fields),
    declaration: optional(input.declaration, "declaration", 8000, fields),
    notes: optional(input.notes, "notes", 8000, fields),
    jurisdiction: optional(input.jurisdiction, "jurisdiction", 200, fields),
    issuerAddressKind: addressKindOf(input.issuerAddressKind, fields),
    showBankDetails: bankChoiceOf(input.showBankDetails, fields),
    termsPresentation: termsChoiceOf(input.termsPresentation, fields),
    roundingAdjustmentPaise: roundingAdjustmentPaise ?? 0,
    spiral: spiralOf(input.spiral, fields),
    lines,
    advances,
  };
  if (fields.length > 0) throw new DocumentValidationError(fields);
  return normalized;
}
