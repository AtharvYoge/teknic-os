import { isTermsUrl } from "./terms-url";
import { AppError } from "@/core/errors";
import {
  compactGstin,
  gstinPan,
  gstinStateCode,
  inspectGstin,
  isAccountNumber,
  isEmail,
  isGstStateCode,
  isIfsc,
  isPan,
  isPhone,
  isPincode,
  isUdyam,
  type GstStateCode,
} from "@/core/india";
import { inspectLogo } from "./logo";
import { DESCRIPTION_SCALE_PERCENT, INFO_GAP_MM, DOCUMENT_TYPES, FONT_SCALE_PERCENT, LOGO_AREA_MM, logoCropSchema, logoPlacementSchema, LOGO_DISPLAYS, LOGO_HEIGHT_MM, TERMS_PRESENTATIONS, type AddressInput, type BankInput, type CompanyInput, type NormalizedCompany, type PostalAddress, type SharedDocumentText, type TermsByType } from "./model";

export const COMPANY_VALIDATION_CODES = [
  "required",
  "tooLong",
  "gstin",
  "gstinState",
  "pan",
  "panMismatch",
  "udyam",
  "stateCode",
  "pincode",
  "email",
  "phone",
  "ifsc",
  "accountNumber",
  "logoType",
  "logoSize",
  "logoContent",
  "range",
  "termsUrl",
] as const;

export type CompanyValidationCode = (typeof COMPANY_VALIDATION_CODES)[number];

export interface FieldError {
  path: string;
  code: CompanyValidationCode;
}

/** Field-level failure. `fields` is what the form highlights; the message key is the summary. */
export class CompanyValidationError extends AppError {
  readonly fields: readonly FieldError[];

  constructor(fields: readonly FieldError[]) {
    super("VALIDATION_FAILED", "errors.validation", {
      detail: fields.map((field) => `${field.path}: ${field.code}`).join("; "),
    });
    this.name = "CompanyValidationError";
    this.fields = fields;
  }
}

function blank(value: string): string {
  return value.trim();
}

/**
 * Turns the form into the normalized profile, or throws `CompanyValidationError` listing every problem.
 * Does not touch the database. An empty optional group (address, bank, logo) is stored as null.
 */
export function parseCompanyInput(input: CompanyInput): NormalizedCompany {
  const fields: FieldError[] = [];
  const add = (path: string, code: CompanyValidationCode) => fields.push({ path, code });

  const clipped = (value: string, max: number, path: string, required = false): string | null => {
    const trimmed = blank(value);
    if (trimmed === "") {
      if (required) add(path, "required");
      return null;
    }
    if (trimmed.length > max) add(path, "tooLong");
    return trimmed;
  };

  const legalName = clipped(input.legalName, 200, "legalName", true) ?? "";
  const tradeName = clipped(input.tradeName, 200, "tradeName");
  const tagline = clipped(input.tagline, 200, "tagline");
  const signatureName = clipped(input.signatureName, 200, "signatureName");
  const signatoryName = clipped(input.signatoryName, 200, "signatoryName");
  const signatoryDesignation = clipped(input.signatoryDesignation, 200, "signatoryDesignation");

  let stateCode: GstStateCode | null = null;
  const rawState = blank(input.stateCode);
  if (rawState !== "") {
    if (!isGstStateCode(rawState)) add("stateCode", "stateCode");
    else stateCode = rawState;
  }

  const gstin = compactGstin(input.gstin);
  if (gstin !== null) {
    if (inspectGstin(gstin) !== "ok") add("gstin", "gstin");
    else if (stateCode === null) stateCode = gstinStateCode(gstin);
    else if (stateCode !== gstinStateCode(gstin)) add("stateCode", "gstinState");
  }

  const pan = compactGstin(input.pan);
  if (pan !== null) {
    if (!isPan(pan)) add("pan", "pan");
    else if (gstin !== null && inspectGstin(gstin) === "ok" && gstinPan(gstin) !== pan) add("pan", "panMismatch");
  }

  const udyam = compactGstin(input.udyamNumber);
  if (udyam !== null && !isUdyam(udyam)) add("udyamNumber", "udyam");

  const address = (value: AddressInput, prefix: string): PostalAddress | null => {
    const empty = [value.line1, value.line2, value.line3, value.city, value.state, value.stateCode, value.pincode].every(
      (part) => blank(part) === "",
    );
    if (empty) return null;
    const before = fields.length;
    const line1 = clipped(value.line1, 200, `${prefix}.line1`, true);
    const line2 = clipped(value.line2, 200, `${prefix}.line2`);
    const line3 = clipped(value.line3, 200, `${prefix}.line3`);
    const city = clipped(value.city, 100, `${prefix}.city`, true);
    const state = clipped(value.state, 100, `${prefix}.state`, true);
    const code = blank(value.stateCode);
    let addressState: GstStateCode | null = null;
    if (code !== "" && !isGstStateCode(code)) add(`${prefix}.stateCode`, "stateCode");
    else if (code !== "" && isGstStateCode(code)) addressState = code;
    const pincode = blank(value.pincode);
    if (!isPincode(pincode)) add(`${prefix}.pincode`, pincode === "" ? "required" : "pincode");
    if (fields.length > before || !line1 || !city || !state) return null;
    return { line1, line2, line3, city, state, stateCode: addressState, pincode };
  };

  const bankOf = (value: BankInput): NormalizedCompany["bankAccount"] => {
    const empty = [value.bankName, value.branch, value.accountName, value.accountNumber, value.ifsc].every(
      (part) => blank(part) === "",
    );
    if (empty) return null;
    const before = fields.length;
    const bankName = clipped(value.bankName, 200, "bank.bankName", true);
    const branch = clipped(value.branch, 200, "bank.branch");
    const accountName = clipped(value.accountName, 200, "bank.accountName", true);
    const accountNumber = blank(value.accountNumber);
    if (!isAccountNumber(accountNumber)) add("bank.accountNumber", accountNumber === "" ? "required" : "accountNumber");
    const ifsc = blank(value.ifsc).toUpperCase();
    if (ifsc === "") add("bank.ifsc", "required");
    else if (!isIfsc(ifsc)) add("bank.ifsc", "ifsc");
    if (fields.length > before || !bankName || !accountName || !isAccountNumber(accountNumber) || !isIfsc(ifsc)) return null;
    return { bankName, branch, accountName, accountNumber, ifsc };
  };

  const phoneRaw = blank(input.phone);
  if (phoneRaw !== "" && !isPhone(phoneRaw)) add("phone", "phone");
  const phone2Raw = blank(input.phone2);
  if (phone2Raw !== "" && !isPhone(phone2Raw)) add("phone2", "phone");
  const phones = [phoneRaw, phone2Raw].filter((value, index, all) => value !== "" && all.indexOf(value) === index);
  const emailRaw = blank(input.email);
  if (emailRaw !== "" && !isEmail(emailRaw)) add("email", "email");

  const logoOf = (value: NormalizedCompany["logo"] | undefined, path: string): NormalizedCompany["logo"] => {
    if (!value) return null;
    const inspected = inspectLogo(value);
    if (!inspected.ok) {
      add(path, inspected.problem);
      return null;
    }
    return { mediaType: value.mediaType, dataBase64: value.dataBase64 };
  };
  const logo = logoOf(input.logo, "logo");
  const logoMr = logoOf(input.logoMr, "logoMr");

  const whole = (value: number, limits: { min: number; max: number }, path: string): number => {
    if (!Number.isInteger(value) || value < limits.min || value > limits.max) add(path, "range");
    return value;
  };
  const logoHeightMm = whole(input.logoHeightMm, LOGO_HEIGHT_MM, "logoHeightMm");
  const fontScalePercent = whole(input.fontScalePercent, FONT_SCALE_PERCENT, "fontScalePercent");
  const descriptionScalePercent = whole(input.descriptionScalePercent, DESCRIPTION_SCALE_PERCENT, "descriptionScalePercent");
  const infoGapMm = whole(input.infoGapMm, INFO_GAP_MM, "infoGapMm");
  // A placement must keep the whole logo height inside the logo area.
  const placementOf = (value: NormalizedCompany["logoPlacementEn"] | undefined, path: string): NormalizedCompany["logoPlacementEn"] => {
    if (!value) return null;
    const parsed = logoPlacementSchema.safeParse(value);
    if (!parsed.success || parsed.data.yMm + parsed.data.heightMm > LOGO_AREA_MM.height) {
      add(path, "range");
      return null;
    }
    return parsed.data;
  };
  const logoPlacementEn = placementOf(input.logoPlacementEn, "logoPlacementEn");
  const logoPlacementMr = placementOf(input.logoPlacementMr, "logoPlacementMr");
  const cropOf = (value: NormalizedCompany["logoCrop"] | undefined, path: string): NormalizedCompany["logoCrop"] => {
    if (!value) return null;
    const parsed = logoCropSchema.safeParse(value);
    if (!parsed.success || parsed.data.left + parsed.data.right >= 100 || parsed.data.top + parsed.data.bottom >= 100) {
      add(path, "range");
      return null;
    }
    return parsed.data;
  };
  const logoSource = logo ? logoOf(input.logoSource, "logo") : null;
  const logoMrSource = logoMr ? logoOf(input.logoMrSource, "logoMr") : null;
  const logoCrop = logoSource ? cropOf(input.logoCrop, "logo") : null;
  const logoMrCrop = logoMrSource ? cropOf(input.logoMrCrop, "logoMr") : null;
  if (!LOGO_DISPLAYS.includes(input.logoDisplay)) add("logoDisplay", "required");
  if (!TERMS_PRESENTATIONS.includes(input.termsPresentation)) add("termsPresentation", "required");

  const termsByType = Object.fromEntries(
    DOCUMENT_TYPES.map((type) => [type, clipped(input.termsByType[type], 8000, `termsByType.${type}`)]),
  ) as TermsByType<string | null>;
  const termsUrlByType = Object.fromEntries(
    DOCUMENT_TYPES.map((type) => {
      const url = input.termsUrlByType[type].trim();
      if (url === "") return [type, null];
      if (!isTermsUrl(url)) add(`termsUrlByType.${type}`, "termsUrl");
      return [type, url];
    }),
  ) as TermsByType<string | null>;
  const documentText: SharedDocumentText = {
    declaration: clipped(input.declaration, 8000, "declaration"),
    notes: clipped(input.notes, 8000, "notes"),
    jurisdiction: clipped(input.jurisdiction, 200, "jurisdiction"),
  };

  const registeredAddress = address(input.registeredAddress, "registeredAddress");
  const plantAddress = address(input.plantAddress, "plantAddress");
  const bankAccount = bankOf(input.bank);

  if (fields.length > 0 || legalName === "") throw new CompanyValidationError(fields);

  return {
    legalName,
    tradeName,
    gstin: gstin !== null && inspectGstin(gstin) === "ok" ? gstin : null,
    pan: pan !== null && isPan(pan) ? pan : null,
    udyamNumber: udyam !== null && isUdyam(udyam) ? udyam : null,
    stateCode,
    tagline,
    showLegalName: input.showLegalName,
    signatureName,
    signatoryName,
    signatoryDesignation,
    logo,
    logoMr,
    logoDisplay: input.logoDisplay,
    logoHeightMm,
    fontScalePercent,
    logoPlacementEn,
    logoPlacementMr,
    descriptionScalePercent,
    infoGapMm,
    logoSource,
    logoMrSource,
    logoCrop,
    logoMrCrop,
    showBankDetails: input.showBankDetails,
    termsPresentation: input.termsPresentation,
    registeredAddress,
    plantAddress,
    defaultAddressKind: input.defaultAddressKind,
    phone: phones[0] ?? null,
    phone2: phones[1] ?? null,
    email: emailRaw === "" ? null : emailRaw,
    bankAccount,
    documentText,
    termsByType,
    termsUrlByType,
  };
}
