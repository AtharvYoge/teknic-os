import { AppError } from "@/core/errors";
import { isGstRateBp, isProductUnit, type GstRateBp, type ProductUnit } from "./catalog";
import type { NormalizedProduct, ProductAlias, ProductInput } from "./model";
import { normalizeLabel } from "./normalize";

export const MAX_ALIASES = 20;

export const PRODUCT_VALIDATION_CODES = [
  "required",
  "tooLong",
  "tooMany",
  "price",
  "gstRate",
  "unit",
  "hsn",
  "duplicateAlias",
  "aliasIsName",
  "unknownAlias",
] as const;

export type ProductValidationCode = (typeof PRODUCT_VALIDATION_CODES)[number];

export interface FieldError {
  path: string;
  code: ProductValidationCode;
}

/** Field-level failure. `fields` is what the form highlights; the message key is the summary. */
export class ProductValidationError extends AppError {
  readonly fields: readonly FieldError[];

  constructor(fields: readonly FieldError[]) {
    super("VALIDATION_FAILED", "errors.validation", {
      detail: fields.map((field) => `${field.path}: ${field.code}`).join("; "),
    });
    this.name = "ProductValidationError";
    this.fields = fields;
  }
}

function text(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function optionalText(value: string, path: string, max: number, fields: FieldError[]): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > max) fields.push({ path, code: "tooLong" });
  return trimmed;
}

/**
 * Rupees as typed ("8,50,000" or "850000.50") to integer paise.
 * Empty is "no approved price". A negative amount, a fraction past paise, or a non-number is invalid.
 */
export function parsePricePaise(raw: string): { ok: true; paise: number | null } | { ok: false } {
  const compact = raw.trim().replace(/[₹,\s]/g, "");
  if (compact === "") return { ok: true, paise: null };
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(compact);
  if (!match) return { ok: false };
  const whole = match[1] ?? "";
  const fraction = (match[2] ?? "").padEnd(2, "0");
  if (whole.length > 15) return { ok: false };
  const paise = BigInt(whole) * 100n + BigInt(fraction);
  if (paise > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false };
  return { ok: true, paise: Number(paise) };
}

/** One alias, checked against the canonical name. A repeat on this product is rejected later. */
export function parseAlias(productName: string, alias: string): ProductAlias {
  const aliasText = text(alias);
  const fields: FieldError[] = [];
  if (aliasText === "") fields.push({ path: "aliases", code: "required" });
  else if (aliasText.length > 200) fields.push({ path: "aliases", code: "tooLong" });
  else if (normalizeLabel(aliasText) === normalizeLabel(productName)) fields.push({ path: "aliases", code: "aliasIsName" });
  if (fields.length > 0) throw new ProductValidationError(fields);
  return { text: aliasText, normalized: normalizeLabel(aliasText) };
}

/**
 * Turns the form into the normalized product, or throws `ProductValidationError` listing every problem.
 * Does not touch the database. Only the canonical name is required.
 */
export function parseProductInput(input: ProductInput): NormalizedProduct {
  const fields: FieldError[] = [];
  const name = text(input.name);
  if (name === "") fields.push({ path: "name", code: "required" });
  else if (name.length > 200) fields.push({ path: "name", code: "tooLong" });

  const description = optionalText(input.description, "description", 2000, fields);
  const technicalNotes = optionalText(input.technicalNotes, "technicalNotes", 8000, fields);
  const priceReason = optionalText(input.priceReason, "priceReason", 200, fields);

  const hsnCompact = input.hsnSac.replace(/\s+/g, "");
  let hsnSac: string | null = null;
  if (hsnCompact !== "") {
    if (!/^[0-9]{4}$|^[0-9]{6}$|^[0-9]{8}$/.test(hsnCompact)) fields.push({ path: "hsnSac", code: "hsn" });
    else hsnSac = hsnCompact;
  }

  let gstRateBp: GstRateBp | null = null;
  const gstText = input.gstRate.trim();
  if (gstText !== "") {
    const parsed = Number(gstText);
    if (!Number.isInteger(parsed) || !isGstRateBp(parsed)) fields.push({ path: "gstRate", code: "gstRate" });
    else gstRateBp = parsed;
  }

  let unit: ProductUnit | null = null;
  const unitText = input.unit.trim();
  if (unitText !== "") {
    if (!isProductUnit(unitText)) fields.push({ path: "unit", code: "unit" });
    else unit = unitText;
  }

  const price = parsePricePaise(input.price);
  if (!price.ok) fields.push({ path: "price", code: "price" });

  const aliases: ProductAlias[] = [];
  const seen = new Set<string>();
  const nameKey = normalizeLabel(name);
  for (const alias of input.aliases) {
    const aliasText = text(alias);
    if (aliasText === "") continue;
    if (aliasText.length > 200) {
      fields.push({ path: "aliases", code: "tooLong" });
      continue;
    }
    const normalized = normalizeLabel(aliasText);
    if (normalized === nameKey) {
      fields.push({ path: "aliases", code: "aliasIsName" });
      continue;
    }
    if (seen.has(normalized)) {
      fields.push({ path: "aliases", code: "duplicateAlias" });
      continue;
    }
    seen.add(normalized);
    aliases.push({ text: aliasText, normalized });
  }
  if (aliases.length > MAX_ALIASES) fields.push({ path: "aliases", code: "tooMany" });

  if (fields.length > 0 || !price.ok) throw new ProductValidationError(fields);

  return {
    name,
    nameNormalized: nameKey,
    description,
    hsnSac,
    gstRateBp,
    unit,
    pricePaise: price.paise,
    priceReason,
    aliases,
    technicalNotes,
  };
}
