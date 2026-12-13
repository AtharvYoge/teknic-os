export const ITEM_KINDS = [
  "RAW_MATERIAL",
  "COMPONENT",
  "SUBASSEMBLY",
  "FINISHED_MACHINE",
  "CONSUMABLE",
  "TOOL",
  "PACKAGING",
  "OTHER",
] as const;

export type ItemKind = (typeof ITEM_KINDS)[number];

export const SKU_PREFIX: Record<ItemKind, string> = {
  RAW_MATERIAL: "RAW",
  COMPONENT: "COMP",
  SUBASSEMBLY: "SUB",
  FINISHED_MACHINE: "FG",
  CONSUMABLE: "CONS",
  TOOL: "TOOL",
  PACKAGING: "PACK",
  OTHER: "MISC",
};

export const SKU_COUNTER: Record<ItemKind, string> = {
  RAW_MATERIAL: "SKU_RAW",
  COMPONENT: "SKU_COMP",
  SUBASSEMBLY: "SKU_SUB",
  FINISHED_MACHINE: "SKU_FG",
  CONSUMABLE: "SKU_CONS",
  TOOL: "SKU_TOOL",
  PACKAGING: "SKU_PACK",
  OTHER: "SKU_MISC",
};

export type MovementType =
  | "OPENING_BALANCE"
  | "PURCHASE_RECEIPT"
  | "MANUFACTURING_ISSUE"
  | "MANUFACTURING_RETURN"
  | "PRODUCTION_RECEIPT"
  | "SALES_DISPATCH"
  | "ADJUSTMENT_IN"
  | "ADJUSTMENT_OUT"
  | "SUPPLIER_RETURN"
  | "REVERSAL";

export interface ItemInput {
  sku: string | null;
  name: string;
  description: string | null;
  categoryId: string;
  subcategory: string | null;
  unitId: string;
  manufacturer: string | null;
  manufacturerPartNumber: string | null;
  modelNumber: string | null;
  specification: string | null;
  brand: string | null;
  barcode: string | null;
  hsnSac: string | null;
  notes: string | null;
  isActive: boolean;
  trackStock: boolean;
  allowNegative: boolean;
  isManufactured: boolean;
  preferredSupplierId: string | null;
  estimatedCostPaise: number | null;
  gstRateBp: number | null;
  leadTimeDays: number | null;
  moqMilli: number;
  orderMultipleMilli: number;
  minStockMilli: number;
  reorderPointMilli: number;
  targetStockMilli: number;
  reorderQtyMilli: number;
  locationId: string | null;
  bin: string | null;
  productId: string | null;
  purchaseUnitId: string | null;
  purchaseFactorMilli: number;
}

export interface OpeningInput {
  quantityMilli: number;
  unitCostPaise: number;
  note: string;
  idempotencyKey: string;
}

export interface BomLineInput {
  itemId: string;
  quantityMilli: number;
  wastageBp: number;
  consumeMode: "CONSUME" | "EXPLODE";
  groupName: string | null;
  notes: string | null;
}

export interface PoLineInput {
  itemId: string;
  quantityMilli: number;
  unitPricePaise: number;
  gstRateBp: number;
  notes: string | null;
}
