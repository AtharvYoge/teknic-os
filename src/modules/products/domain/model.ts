import { z } from "zod";
import { formatMoney } from "@/core/format";
import type { GstRateBp, ProductUnit } from "./catalog";

/**
 * Current product, and the snapshot a finalized document will freeze.
 *
 * `Product` is whatever the tables hold today. Editing it, including the approved price, changes
 * the next document only. `ProductSnapshot` is a detached copy (schemaVersion 1) of the name,
 * classification and price that were current at capture. A document version will store that JSON
 * and will not read these tables after finalization. Nothing here writes a document version.
 *
 * Three prices stay separate: `currentPricePaise` is the approved price now, `ProductPrice` rows
 * are history, and `pricePaise` on a snapshot is the price a document used.
 */

export interface ProductInput {
  name: string;
  description: string;
  hsnSac: string;
  /** Basis points as text, or "" when the product has no default rate. */
  gstRate: string;
  /** Canonical unit code, or "" when unset. */
  unit: string;
  /** Rupees as typed, or "". Stored as integer paise. */
  price: string;
  /** Recorded only when the approved price actually changes. */
  priceReason: string;
  aliases: readonly string[];
  technicalNotes: string;
}

export interface ProductAlias {
  text: string;
  normalized: string;
}

export interface Product {
  id: string;
  name: string;
  description: string | null;
  hsnSac: string | null;
  gstRateBp: GstRateBp | null;
  unit: ProductUnit | null;
  currentPricePaise: number | null;
  aliases: readonly string[];
  technicalNotes: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductListItem {
  id: string;
  name: string;
  hsnSac: string | null;
  gstRateBp: GstRateBp | null;
  currentPricePaise: number | null;
  isActive: boolean;
}

export interface ProductNameMatch {
  id: string;
  name: string;
}

/** One append-only approved-price record. The newest is also the current price, when one is set. */
export interface ProductPrice {
  id: string;
  pricePaise: number;
  effectiveAt: string;
  reason: string | null;
}

/** What validation produces. The service adds ids and the repository writes it. */
export interface NormalizedProduct {
  name: string;
  nameNormalized: string;
  description: string | null;
  hsnSac: string | null;
  gstRateBp: GstRateBp | null;
  unit: ProductUnit | null;
  pricePaise: number | null;
  priceReason: string | null;
  aliases: readonly ProductAlias[];
  technicalNotes: string | null;
}

/** The JSON a finalized document line will store. Versioned so later fields can be added. */
export const productSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  capturedAt: z.string(),
  productId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  hsnSac: z.string().nullable(),
  unit: z.string().nullable(),
  gstRateBp: z.number().nullable(),
  pricePaise: z.number().nullable(),
});

export type ProductSnapshot = z.infer<typeof productSnapshotSchema>;

export function emptyProductInput(): ProductInput {
  return {
    name: "",
    description: "",
    hsnSac: "",
    gstRate: "",
    unit: "",
    price: "",
    priceReason: "",
    aliases: [],
    technicalNotes: "",
  };
}

/** Rupee text for the price field. Grouped the same way the screen displays money. */
export function priceToInput(paise: number | null): string {
  if (paise === null) return "";
  return formatMoney(paise, { symbol: false, paise: "whenNonZero" });
}

export function productToInput(product: Product): ProductInput {
  return {
    name: product.name,
    description: product.description ?? "",
    hsnSac: product.hsnSac ?? "",
    gstRate: product.gstRateBp === null ? "" : String(product.gstRateBp),
    unit: product.unit ?? "",
    price: priceToInput(product.currentPricePaise),
    priceReason: "",
    aliases: [...product.aliases],
    technicalNotes: product.technicalNotes ?? "",
  };
}

/** Detached copy. Later changes to the live product do not touch this object. */
export function toProductSnapshot(product: Product, capturedAt: string): ProductSnapshot {
  return productSnapshotSchema.parse({
    schemaVersion: 1,
    capturedAt,
    productId: product.id,
    name: product.name,
    description: product.description,
    hsnSac: product.hsnSac,
    unit: product.unit,
    gstRateBp: product.gstRateBp,
    pricePaise: product.currentPricePaise,
  });
}

/** Audit payload for create, edit, deactivation or reactivation. Price changes have their own action. */
export function productAuditValue(product: Product): {
  id: string;
  name: string;
  description: string | null;
  hsnSac: string | null;
  gstRateBp: number | null;
  unit: string | null;
  pricePaise: number | null;
  aliases: readonly string[];
  technicalNotes: string | null;
  isActive: boolean;
} {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    hsnSac: product.hsnSac,
    gstRateBp: product.gstRateBp,
    unit: product.unit,
    pricePaise: product.currentPricePaise,
    aliases: [...product.aliases],
    technicalNotes: product.technicalNotes,
    isActive: product.isActive,
  };
}
