import { inspectGstin } from "@/core/india";
import { parseRupeesToPaise } from "@/core/money";
import type { ExtractedField, HistoricalFieldKey } from "../domain/model";

const LABELS: Readonly<Record<string, HistoricalFieldKey>> = {
  type: "document_type",
  number: "document_number",
  date: "document_date",
  customer: "customer_name",
  gstin: "customer_gstin",
  address: "customer_address",
  machine: "product_name",
  product: "product_name",
  hsn: "hsn_sac",
  quantity: "quantity",
  unit: "unit",
  "unit price": "unit_price",
  price: "unit_price",
  discount: "discount",
  gst: "tax_rate",
  cgst: "cgst",
  sgst: "sgst",
  igst: "igst",
  taxable: "taxable_amount",
  "grand total": "grand_total",
  total: "grand_total",
  advance: "advance",
  balance: "balance",
  "po number": "po_number",
  "payment terms": "payment_terms",
  ग्राहक: "customer_name",
  मशीन: "product_name",
  प्रकार: "document_type",
};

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

function span(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length <= 80 ? compact : compact.slice(0, 80);
}

/**
 * Labeled lines only. A missing label is a missing field, not a guess.
 * OCR text is parsed as data; nothing here calls a tool or a master service.
 */
export function extractFields(text: string, page = 1): readonly ExtractedField[] {
  const found = new Map<HistoricalFieldKey, ExtractedField>();
  const ambiguous = new Set<HistoricalFieldKey>();
  for (const line of text.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const label = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    const key = LABELS[label];
    if (!key || value === "" || value.length > 500) continue;
    if (found.has(key)) {
      ambiguous.add(key);
      continue;
    }
    let confidence = 9800;
    if (key === "customer_gstin" && inspectGstin(value) !== "ok") confidence = 3000;
    if (key === "document_date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) confidence = 6000;
    if (MONEY.has(key)) {
      try {
        parseRupeesToPaise(value);
      } catch {
        confidence = 4000;
      }
    }
    found.set(key, { key, value, confidence, page, sourceSpan: span(value) });
  }
  for (const key of ambiguous) {
    const field = found.get(key);
    if (field) found.set(key, { ...field, confidence: Math.min(field.confidence, 4500) });
  }
  return [...found.values()];
}

/**
 * Runs the labeled-line extractor once per page and keeps that page number.
 * A repeated label lowers confidence. It does not read OCR scores or masters.
 */
export function extractDocumentFields(pages: readonly { page: number; text: string }[]): readonly ExtractedField[] {
  const found = new Map<HistoricalFieldKey, ExtractedField>();
  for (const part of pages) {
    for (const field of extractFields(part.text, part.page)) {
      const previous = found.get(field.key);
      if (!previous) {
        found.set(field.key, field);
        continue;
      }
      found.set(field.key, {
        ...previous,
        confidence: Math.min(previous.confidence, field.confidence, 4500),
      });
    }
  }
  return [...found.values()];
}

export function pricePaise(field: ExtractedField | undefined): number | null {
  if (!field || field.key !== "unit_price") return null;
  try {
    return parseRupeesToPaise(field.value);
  } catch {
    return null;
  }
}
