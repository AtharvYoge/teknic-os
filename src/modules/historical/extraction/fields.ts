import { compactGstin, inspectGstin, isCalendarDate } from "@/core/india";
import { parseRupeesToPaise } from "@/core/money";
import type { ExtractedField, HistoricalFieldKey } from "../domain/model";
import { collapseSpacing, normalizeHistoricalText } from "./normalize";

interface LabelSpec {
  label: string;
  key: HistoricalFieldKey;
  /** The original short labels. Aliases score a step lower. */
  primary: boolean;
}

const LABELS: readonly LabelSpec[] = [
  { label: "type", key: "document_type", primary: true },
  { label: "document type", key: "document_type", primary: false },
  { label: "प्रकार", key: "document_type", primary: true },
  { label: "number", key: "document_number", primary: true },
  { label: "invoice no", key: "document_number", primary: false },
  { label: "invoice number", key: "document_number", primary: false },
  { label: "quotation no", key: "document_number", primary: false },
  { label: "proforma no", key: "document_number", primary: false },
  { label: "bill no", key: "document_number", primary: false },
  { label: "document no", key: "document_number", primary: false },
  { label: "date", key: "document_date", primary: true },
  { label: "dated", key: "document_date", primary: false },
  { label: "invoice date", key: "document_date", primary: false },
  { label: "document date", key: "document_date", primary: false },
  { label: "customer", key: "customer_name", primary: true },
  { label: "customer name", key: "customer_name", primary: false },
  { label: "buyer", key: "customer_name", primary: false },
  { label: "buyer name", key: "customer_name", primary: false },
  { label: "bill to", key: "customer_name", primary: false },
  { label: "party name", key: "customer_name", primary: false },
  { label: "ग्राहक", key: "customer_name", primary: true },
  { label: "gstin", key: "customer_gstin", primary: true },
  { label: "gst no", key: "customer_gstin", primary: false },
  { label: "gstin no", key: "customer_gstin", primary: false },
  { label: "address", key: "customer_address", primary: true },
  { label: "customer address", key: "customer_address", primary: false },
  { label: "machine", key: "product_name", primary: true },
  { label: "machine name", key: "product_name", primary: false },
  { label: "product", key: "product_name", primary: true },
  { label: "product name", key: "product_name", primary: false },
  { label: "item", key: "product_name", primary: false },
  { label: "मशीन", key: "product_name", primary: true },
  { label: "hsn", key: "hsn_sac", primary: true },
  { label: "hsn sac", key: "hsn_sac", primary: false },
  { label: "hsn/sac", key: "hsn_sac", primary: false },
  { label: "quantity", key: "quantity", primary: true },
  { label: "qty", key: "quantity", primary: false },
  { label: "unit", key: "unit", primary: true },
  { label: "uom", key: "unit", primary: false },
  { label: "unit price", key: "unit_price", primary: true },
  { label: "price", key: "unit_price", primary: true },
  { label: "rate", key: "unit_price", primary: false },
  { label: "unit rate", key: "unit_price", primary: false },
  { label: "discount", key: "discount", primary: true },
  { label: "gst", key: "tax_rate", primary: true },
  { label: "gst rate", key: "tax_rate", primary: false },
  { label: "tax rate", key: "tax_rate", primary: false },
  { label: "cgst", key: "cgst", primary: true },
  { label: "sgst", key: "sgst", primary: true },
  { label: "igst", key: "igst", primary: true },
  { label: "taxable", key: "taxable_amount", primary: true },
  { label: "taxable amount", key: "taxable_amount", primary: false },
  { label: "taxable value", key: "taxable_amount", primary: false },
  { label: "grand total", key: "grand_total", primary: true },
  { label: "total", key: "grand_total", primary: true },
  { label: "invoice total", key: "grand_total", primary: false },
  { label: "advance", key: "advance", primary: true },
  { label: "advance received", key: "advance", primary: false },
  { label: "balance", key: "balance", primary: true },
  { label: "balance due", key: "balance", primary: false },
  { label: "po number", key: "po_number", primary: true },
  { label: "po no", key: "po_number", primary: false },
  { label: "payment terms", key: "payment_terms", primary: true },
];

const BY_LENGTH = [...LABELS].sort((left, right) => right.label.length - left.label.length);
const BY_NORMAL = new Map(LABELS.map((spec) => [spec.label, spec]));

const MONEY: ReadonlySet<HistoricalFieldKey> = new Set([
  "unit_price",
  "discount",
  "cgst",
  "sgst",
  "igst",
  "taxable_amount",
  "grand_total",
  "advance",
  "balance",
]);

const TEXT_KEYS: ReadonlySet<HistoricalFieldKey> = new Set([
  "document_type",
  "customer_name",
  "customer_address",
  "product_name",
  "payment_terms",
]);

const SAME_LINE = 9800;
const ALIAS_LINE = 9200;
const SPACED = 9000;
const SPACED_ALIAS = 8600;
const NEXT_LINE = 7800;
const CONTINUED = 7200;
const CONFLICT = 4500;

interface OpenLabel {
  spec: LabelSpec;
  page: number;
}

interface PageExtraction {
  fields: readonly ExtractedField[];
  pending: OpenLabel | null;
}

function clip(value: string): string {
  const compact = collapseSpacing(value);
  return compact.length <= 80 ? compact : compact.slice(0, 80);
}

function normalizeLabel(raw: string): string {
  return raw.normalize("NFC").toLowerCase().replace(/[.#]+$/g, "").replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Day-month-year or ISO. The printed text is kept; this only checks the calendar. */
export function calendarDateFromEvidence(value: string): string | null {
  const text = value.trim();
  if (isCalendarDate(text)) return text;
  const match = /^(\d{2})[./-](\d{2})[./-](\d{4})$/.exec(text);
  if (!match) return null;
  const iso = `${match[3] ?? ""}-${match[2] ?? ""}-${match[1] ?? ""}`;
  return isCalendarDate(iso) ? iso : null;
}

/** Rupee text as printed, without treating it as a calculation. */
export function observedPaise(value: string): number | null {
  const stripped = value.trim().replace(/^(?:rs\.?|inr|₹)\s*/i, "");
  try {
    return parseRupeesToPaise(stripped);
  } catch {
    return null;
  }
}

function validRate(value: string): boolean {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?\s*%?$/.exec(value.trim());
  if (!match) return false;
  const whole = Number(match[1] ?? "0");
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  return whole * 100 + fraction <= 10_000;
}

function validQuantity(value: string): boolean {
  return /^[\d,]+(?:\.\d+)?$/.test(value.trim());
}

function strictValue(key: HistoricalFieldKey, value: string): boolean {
  if (key === "customer_gstin") return inspectGstin(value) === "ok";
  if (key === "document_date") return calendarDateFromEvidence(value) !== null;
  if (MONEY.has(key)) return observedPaise(value) !== null;
  if (key === "tax_rate") return validRate(value);
  if (key === "quantity") return validQuantity(value);
  if (key === "document_number") {
    const words = value.trim().split(/\s+/);
    return value.trim().length > 0 && value.trim().length <= 40 && words.length <= 4 && /\d/.test(value);
  }
  if (key === "hsn_sac") return /^\d{4,8}$/.test(value.trim());
  if (key === "unit") return /^[A-Za-z]{1,8}$/.test(value.trim());
  return false;
}

function patternCap(key: HistoricalFieldKey, value: string, base: number): number {
  if (key === "customer_gstin" && inspectGstin(value) !== "ok") return Math.min(base, 3000);
  if (key === "document_date" && calendarDateFromEvidence(value) === null) return Math.min(base, 6000);
  if (MONEY.has(key) && observedPaise(value) === null) return Math.min(base, 4000);
  if (key === "tax_rate" && !validRate(value)) return Math.min(base, 4000);
  if (key === "quantity" && !validQuantity(value)) return Math.min(base, 5000);
  if (key === "document_number") {
    const words = value.trim().split(/\s+/);
    if (value.length > 40 || words.length > 6) return Math.min(base, 4000);
  }
  return base;
}

function present(key: HistoricalFieldKey, value: string): string {
  const collapsed = collapseSpacing(value);
  if (key === "customer_gstin" && inspectGstin(collapsed) === "ok") return compactGstin(collapsed) ?? collapsed;
  return collapsed;
}

function sameValue(key: HistoricalFieldKey, left: string, right: string): boolean {
  if (key === "customer_gstin") {
    const a = compactGstin(left);
    const b = compactGstin(right);
    return a !== null && a === b;
  }
  if (MONEY.has(key)) {
    const a = observedPaise(left);
    const b = observedPaise(right);
    if (a !== null && b !== null) return a === b;
  }
  if (key === "document_date") {
    const a = calendarDateFromEvidence(left);
    const b = calendarDateFromEvidence(right);
    if (a !== null && b !== null) return a === b;
  }
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function findColon(line: string): { spec: LabelSpec; value: string } | null {
  const index = line.indexOf(":");
  if (index <= 0) return null;
  const spec = BY_NORMAL.get(normalizeLabel(line.slice(0, index)));
  if (!spec) return null;
  const value = collapseSpacing(line.slice(index + 1));
  if (value === "" || value.length > 500) return null;
  return { spec, value };
}

function findSpaced(line: string): { spec: LabelSpec; value: string } | null {
  const trimmed = line.trim();
  for (const spec of BY_LENGTH) {
    const head = new RegExp(`^${escapeRegExp(spec.label)}\\.?`, "i").exec(trimmed);
    if (!head) continue;
    const rest = trimmed.slice(head[0].length);
    const gap = /^[ \t]+/.exec(rest);
    if (!gap) continue;
    const value = collapseSpacing(rest.slice(gap[0].length));
    if (value === "" || value.length > 500) continue;
    const wide = gap[0].length >= 2 || gap[0].includes("\t");
    if (wide || strictValue(spec.key, value)) return { spec, value };
  }
  return null;
}

function labelOnly(line: string): LabelSpec | null {
  return BY_NORMAL.get(normalizeLabel(line.replace(/:\s*$/, ""))) ?? null;
}

function isFieldLine(line: string): boolean {
  return findColon(line) !== null || findSpaced(line) !== null || labelOnly(line) !== null;
}

function looksLikeForeignValue(line: string): boolean {
  return strictValue("customer_gstin", line) || calendarDateFromEvidence(line) !== null || observedPaise(line) !== null;
}

function continuationLine(line: string): boolean {
  const value = collapseSpacing(line);
  if (value === "" || value.length > 60 || value.includes(":")) return false;
  if (isFieldLine(value)) return false;
  if (looksLikeForeignValue(value)) return false;
  return value.split(/\s+/).length <= 8;
}

function baseFor(spec: LabelSpec, how: "colon" | "spaced" | "next"): number {
  if (how === "next") return NEXT_LINE;
  if (how === "spaced") return spec.primary ? SPACED : SPACED_ALIAS;
  return spec.primary ? SAME_LINE : ALIAS_LINE;
}

function accept(spec: LabelSpec, raw: string, page: number, how: "colon" | "spaced" | "next"): ExtractedField {
  const value = present(spec.key, raw);
  return {
    key: spec.key,
    value,
    confidence: patternCap(spec.key, raw, baseFor(spec, how)),
    page,
    sourceSpan: clip(raw),
  };
}

function remember(found: Map<HistoricalFieldKey, ExtractedField>, field: ExtractedField): void {
  const previous = found.get(field.key);
  if (!previous) {
    found.set(field.key, field);
    return;
  }
  if (sameValue(field.key, previous.value, field.value)) return;
  found.set(field.key, {
    ...previous,
    confidence: Math.min(previous.confidence, field.confidence, CONFLICT),
    sourceSpan: clip(`${previous.sourceSpan ?? previous.value} | ${field.value}`),
  });
}

function extractPage(text: string, page: number, incoming: OpenLabel | null): PageExtraction {
  const found = new Map<HistoricalFieldKey, ExtractedField>();
  const lines = normalizeHistoricalText(text).split("\n");
  let pending = incoming;
  let blanks = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      blanks += 1;
      if (blanks >= 2) pending = null;
      continue;
    }
    blanks = 0;
    if (pending && !isFieldLine(line)) {
      const spec = pending.spec;
      pending = null;
      remember(found, withContinuation(accept(spec, line, page, "next"), lines[index + 1]));
      if (continued(lines[index + 1], spec.key)) index += 1;
      continue;
    }
    if (pending) pending = null;
    const colon = findColon(line);
    const spaced = colon ? null : findSpaced(line);
    const hit = colon ?? spaced;
    if (hit) {
      remember(found, withContinuation(accept(hit.spec, hit.value, page, colon ? "colon" : "spaced"), lines[index + 1]));
      if (continued(lines[index + 1], hit.spec.key)) index += 1;
      continue;
    }
    const alone = labelOnly(line);
    if (alone) pending = { spec: alone, page };
  }
  return { fields: [...found.values()], pending };
}

function continued(next: string | undefined, key: HistoricalFieldKey): boolean {
  return next !== undefined && TEXT_KEYS.has(key) && continuationLine(next);
}

function withContinuation(field: ExtractedField, next: string | undefined): ExtractedField {
  if (!continued(next, field.key) || next === undefined) return field;
  const extra = collapseSpacing(next);
  return {
    ...field,
    value: present(field.key, `${field.value} ${extra}`),
    confidence: Math.min(field.confidence, CONTINUED),
    sourceSpan: clip(`${field.sourceSpan ?? field.value} ${extra}`),
  };
}

/**
 * Labeled lines, the next line, and a single continuation when the layout says so.
 * A missing label is a missing field. Nothing here calls a tool or a master service.
 */
export function extractFields(text: string, page = 1): readonly ExtractedField[] {
  return extractPage(text, page, null).fields;
}

/**
 * One page at a time. A label at the end of a page can take its value from the next page.
 * A repeated different value lowers confidence and keeps the first one. OCR scores are ignored.
 */
export function extractDocumentFields(pages: readonly { page: number; text: string }[]): readonly ExtractedField[] {
  const found = new Map<HistoricalFieldKey, ExtractedField>();
  let pending: OpenLabel | null = null;
  for (const part of pages) {
    const extracted = extractPage(part.text, part.page, pending);
    pending = extracted.pending;
    for (const field of extracted.fields) remember(found, field);
  }
  return [...found.values()];
}

export function pricePaise(field: ExtractedField | undefined): number | null {
  if (!field || field.key !== "unit_price") return null;
  return observedPaise(field.value);
}
