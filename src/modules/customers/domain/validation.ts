import { AppError } from "@/core/errors";
import {
  compactGstin,
  gstinPan,
  gstinStateCode,
  gstStateNameEn,
  inspectGstin,
  isEmail,
  isGstStateCode,
  isPan,
  isPhone,
  isPincode,
  isUdyam,
  type GstStateCode,
} from "@/core/india";
import type { CustomerAddress, CustomerAddressInput, CustomerAlias, CustomerInput, NormalizedCustomer } from "./model";
import { normalizeLabel } from "./normalize";

export const MAX_ALIASES = 20;

/** True for the United Arab Emirates however it is typed. */
export function isUaeCountry(country: string): boolean {
  const c = country.trim().toLowerCase().replace(/\./g, "");
  return c === "uae" || c === "united arab emirates" || c === "ae";
}

export const CUSTOMER_VALIDATION_CODES = [
  "required",
  "tooLong",
  "tooMany",
  "gstin",
  "gstinState",
  "pan",
  "panMismatch",
  "udyam",
  "stateCode",
  "pincode",
  "email",
  "phone",
  "duplicateAlias",
  "aliasIsName",
  "unknownAlias",
  "trn",
] as const;

export type CustomerValidationCode = (typeof CUSTOMER_VALIDATION_CODES)[number];

export interface FieldError {
  path: string;
  code: CustomerValidationCode;
}

/** Field-level failure. `fields` is what the form highlights; the message key is the summary. */
export class CustomerValidationError extends AppError {
  readonly fields: readonly FieldError[];

  constructor(fields: readonly FieldError[]) {
    super("VALIDATION_FAILED", "errors.validation", {
      detail: fields.map((field) => `${field.path}: ${field.code}`).join("; "),
    });
    this.name = "CustomerValidationError";
    this.fields = fields;
  }
}

function blank(value: string): string {
  return value.trim();
}

/** One alias, checked against the canonical name. Duplicate-of-existing is a database check. */
export function parseAlias(customerName: string, alias: string): CustomerAlias {
  const text = alias.trim().replace(/\s+/g, " ");
  const fields: FieldError[] = [];
  if (text === "") fields.push({ path: "aliases", code: "required" });
  else if (text.length > 200) fields.push({ path: "aliases", code: "tooLong" });
  else if (normalizeLabel(text) === normalizeLabel(customerName)) fields.push({ path: "aliases", code: "aliasIsName" });
  if (fields.length > 0) throw new CustomerValidationError(fields);
  return { text, normalized: normalizeLabel(text) };
}

/**
 * Turns the form into the normalized customer, or throws `CustomerValidationError` listing every problem.
 * Does not touch the database. An empty optional group (address, contact) is stored as null.
 * A GSTIN with a blank state fills the state. A supplied state must match the GSTIN.
 */
export function parseCustomerInput(input: CustomerInput): NormalizedCustomer {
  const fields: FieldError[] = [];
  const add = (path: string, code: CustomerValidationCode) => fields.push({ path, code });

  const clipped = (value: string, max: number, path: string, required = false): string | null => {
    const trimmed = blank(value);
    if (trimmed === "") {
      if (required) add(path, "required");
      return null;
    }
    if (trimmed.length > max) add(path, "tooLong");
    return trimmed;
  };

  const name = clipped(input.name, 200, "name", true) ?? "";

  const gstinRaw = compactGstin(input.gstin);
  const gstinOk = gstinRaw !== null && inspectGstin(gstinRaw) === "ok";
  if (gstinRaw !== null && !gstinOk) add("gstin", "gstin");
  const gstState: GstStateCode | null = gstinOk && gstinRaw ? gstinStateCode(gstinRaw) : null;

  const panRaw = compactGstin(input.pan);
  const panOk = panRaw !== null && isPan(panRaw);
  if (panRaw !== null && !panOk) add("pan", "pan");
  else if (panOk && gstinOk && gstinRaw && panRaw && gstinPan(gstinRaw) !== panRaw) add("pan", "panMismatch");

  const udyam = compactGstin(input.udyamNumber);
  if (udyam !== null && !isUdyam(udyam)) add("udyamNumber", "udyam");

  const address = (
    value: CustomerAddressInput,
    prefix: string,
    fillFromGstin: boolean,
  ): CustomerAddress | null => {
    const countryText = blank(value.country);
    const countryIsDefault = countryText === "" || countryText.toLowerCase() === "india";
    const restEmpty = [value.line1, value.line2, value.line3, value.city, value.state, value.stateCode, value.pincode].every(
      (part) => blank(part) === "",
    );
    if (restEmpty && countryIsDefault) return null;

    const before = fields.length;
    const line1 = clipped(value.line1, 200, `${prefix}.line1`);
    const line2 = clipped(value.line2, 200, `${prefix}.line2`);
    const line3 = clipped(value.line3, 200, `${prefix}.line3`);
    const city = clipped(value.city, 100, `${prefix}.city`);

    let code = blank(value.stateCode);
    if (code === "" && fillFromGstin && gstState) code = gstState;
    let addressState: GstStateCode | null = null;
    // Optional since schema 27: a foreign address has none. A supplied code must be valid.
    if (code !== "" && !isGstStateCode(code)) add(`${prefix}.stateCode`, "stateCode");
    else if (code !== "" && isGstStateCode(code)) addressState = code;
    if (fillFromGstin && gstState && addressState && addressState !== gstState) add(`${prefix}.stateCode`, "gstinState");

    let state = blank(value.state);
    if (state === "" && addressState) state = gstStateNameEn(addressState);
    if (state === "") add(`${prefix}.state`, "required");
    else if (state.length > 100) add(`${prefix}.state`, "tooLong");

    const pincodeText = blank(value.pincode);
    const pincode = pincodeText === "" ? null : pincodeText;
    const country = countryText === "" ? "India" : countryText;
    const indian = country.toLowerCase() === "india";
    if (pincode !== null && indian && !isPincode(pincode)) add(`${prefix}.pincode`, "pincode");
    else if (pincode !== null && !indian && pincode.length > 20) add(`${prefix}.pincode`, "tooLong");

    if (country.length > 100) add(`${prefix}.country`, "tooLong");

    if (fields.length > before || state === "") return null;
    return { line1, line2, line3, city, state, stateCode: addressState, pincode, country };
  };

  const billingAddress = address(input.billingAddress, "billingAddress", true);
  const shippingSameAsBilling = input.shippingSameAsBilling;
  const shippingAddress = shippingSameAsBilling ? null : address(input.shippingAddress, "shippingAddress", false);

  const contactName = clipped(input.contactName, 200, "contactName");
  const phoneRaw = blank(input.phone);
  if (phoneRaw !== "" && !isPhone(phoneRaw)) add("phone", "phone");
  const emailRaw = blank(input.email);
  if (emailRaw !== "" && !isEmail(emailRaw)) add("email", "email");
  const contact =
    contactName === null && phoneRaw === "" && emailRaw === ""
      ? null
      : {
          contactName,
          phone: phoneRaw === "" || !isPhone(phoneRaw) ? null : phoneRaw,
          email: emailRaw === "" || !isEmail(emailRaw) ? null : emailRaw,
        };

  const aliases: CustomerAlias[] = [];
  const seen = new Set<string>();
  if (input.aliases.length > MAX_ALIASES) add("aliases", "tooMany");
  for (const raw of input.aliases) {
    const text = raw.trim().replace(/\s+/g, " ");
    if (text === "") continue;
    if (text.length > 200) {
      add("aliases", "tooLong");
      continue;
    }
    const normalized = normalizeLabel(text);
    if (name !== "" && normalized === normalizeLabel(name)) add("aliases", "aliasIsName");
    else if (seen.has(normalized)) add("aliases", "duplicateAlias");
    else {
      seen.add(normalized);
      aliases.push({ text, normalized });
    }
  }

  const notes = clipped(input.notes, 8000, "notes");

  // Foreign customers: printed details only. A UAE TRN is 15 digits.
  const taxLabel = clipped(input.foreignTaxLabel, 20, "foreignTaxLabel");
  const taxNumber = clipped(input.foreignTaxNumber.replace(/\s+/g, ""), 30, "foreignTaxNumber");
  const billingCountry = blank(input.billingAddress.country).toLowerCase();
  const uae = isUaeCountry(billingCountry) || taxLabel?.toUpperCase() === "TRN";
  if (taxNumber !== null && uae && !/^\d{15}$/.test(taxNumber)) add("foreignTaxNumber", "trn");
  const destination = clipped(input.exportDestination, 200, "exportDestination");
  const currencyNote = clipped(input.exportCurrencyNote, 200, "exportCurrencyNote");
  const foreign =
    taxLabel === null && taxNumber === null && destination === null && currencyNote === null
      ? null
      : { taxLabel: taxLabel ?? (taxNumber !== null && uae ? "TRN" : null), taxNumber, destination, currencyNote };
  const stateCode: GstStateCode | null = gstState ?? billingAddress?.stateCode ?? null;

  if (fields.length > 0 || name === "") throw new CustomerValidationError(fields);

  return {
    name,
    nameNormalized: normalizeLabel(name),
    gstin: gstinOk && gstinRaw ? gstinRaw : null,
    pan: panOk && panRaw ? panRaw : null,
    udyamNumber: udyam !== null && isUdyam(udyam) ? udyam : null,
    foreign,
    stateCode,
    billingAddress,
    shippingSameAsBilling,
    shippingAddress,
    contact: contact && (contact.contactName || contact.phone || contact.email) ? contact : null,
    aliases,
    notes,
  };
}
