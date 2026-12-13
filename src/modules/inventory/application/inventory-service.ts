import { z } from "zod";
import { column, selectOptional, selectRows, type SqlDatabase, type SqlExecutor } from "@/core/database";
import type { Access, Actor } from "@/modules/identity/access";
import { openAccess, type Permission } from "@/modules/identity/access";
import { parseCsv } from "../domain/csv";
import { toCsv } from "../domain/csv";
import { assertMoTransition, assertPoTransition, type MoStatus, type PoStatus } from "../domain/lifecycle";
import {
  allocateCompletionCost,
  availableQuantity,
  averageUnitCost,
  consumeValue,
  extendedCost,
  manufacturingShortage,
  netPurchaseNeed,
  shareBasisPoints,
  suggestOrder,
} from "../domain/math";
import { ITEM_KINDS, SKU_COUNTER, SKU_PREFIX, type BomLineInput, type ItemInput, type ItemKind, type OpeningInput, type PoLineInput } from "../domain/model";
import { explodeRequirements, type BomComponent } from "../domain/planning";
import { systemClock, type InventoryClock } from "./clock";
import {
  assertFraction,
  audit,
  changeReserved,
  findOperation,
  nextCounter,
  postMovement,
  readBalance,
  reject,
  rememberOperation,
  wholeMilli,
  writeBalance,
} from "./ledger";

const GST = new Set([0, 500, 1200, 1800, 2800]);
const OPEN_MO = ["RELEASED", "IN_PROGRESS", "ON_HOLD"];

const text = (value: string | null | undefined, max: number): string | null => {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  if (trimmed.length > max) reject("errors.validation", "text is too long");
  return trimmed;
};

const requiredText = (value: string | null | undefined, max: number, label: string): string => {
  const trimmed = text(value, max);
  if (!trimmed) reject("errors.validation", `${label} is required`);
  return trimmed;
};

function showCost(actor: Actor | null): boolean {
  return actor === null || actor.role === "OWNER";
}

function money(actor: Actor | null, value: number | null): number | null {
  return showCost(actor) ? value : null;
}

async function gate(access: Access, permission: Permission): Promise<Actor | null> {
  return access.allow(permission);
}

const itemRow = z.object({
  id: column.text(),
  sku: column.text(),
  name: column.text(),
  description: column.text().nullable(),
  category_id: column.text(),
  category_name: column.text(),
  subcategory: column.text().nullable(),
  kind: column.text(),
  unit_id: column.text(),
  unit_code: column.text(),
  unit_name: column.text(),
  allows_fraction: column.boolean(),
  manufacturer: column.text().nullable(),
  manufacturer_part_number: column.text().nullable(),
  model_number: column.text().nullable(),
  specification: column.text().nullable(),
  brand: column.text().nullable(),
  barcode: column.text().nullable(),
  hsn_sac: column.text().nullable(),
  notes: column.text().nullable(),
  is_active: column.boolean(),
  track_stock: column.boolean(),
  allow_negative: column.boolean(),
  is_manufactured: column.boolean(),
  preferred_supplier_id: column.text().nullable(),
  supplier_name: column.text().nullable(),
  last_purchase_price_paise: column.integer().nullable(),
  estimated_cost_paise: column.integer().nullable(),
  gst_rate_bp: column.integer().nullable(),
  lead_time_days: column.integer().nullable(),
  moq_milli: column.milli(),
  order_multiple_milli: column.milli(),
  min_stock_milli: column.milli(),
  reorder_point_milli: column.milli(),
  target_stock_milli: column.milli(),
  reorder_qty_milli: column.milli(),
  location_id: column.text().nullable(),
  location_name: column.text().nullable(),
  bin: column.text().nullable(),
  product_id: column.text().nullable(),
  purchase_unit_id: column.text().nullable(),
  purchase_factor_milli: column.milli(),
  on_hand_milli: column.milli(),
  reserved_milli: column.milli(),
  value_paise: column.paise(),
  incoming_milli: column.milli(),
});

const ITEM_SELECT = `
  SELECT i.id, i.sku, i.name, i.description, i.category_id, c.name AS category_name, i.subcategory, i.kind,
         i.unit_id, u.code AS unit_code, u.name AS unit_name, u.allows_fraction,
         i.manufacturer, i.manufacturer_part_number, i.model_number, i.specification, i.brand, i.barcode, i.hsn_sac, i.notes,
         i.is_active, i.track_stock, i.allow_negative, i.is_manufactured, i.preferred_supplier_id, s.name AS supplier_name,
         i.last_purchase_price_paise, i.estimated_cost_paise, i.gst_rate_bp, i.lead_time_days,
         i.moq_milli, i.order_multiple_milli, i.min_stock_milli, i.reorder_point_milli, i.target_stock_milli, i.reorder_qty_milli,
         i.location_id, loc.name AS location_name, i.bin, i.product_id, i.purchase_unit_id, i.purchase_factor_milli,
         COALESCE(b.on_hand_milli, 0) AS on_hand_milli, COALESCE(b.reserved_milli, 0) AS reserved_milli,
         COALESCE(b.value_paise, 0) AS value_paise, COALESCE(inc.incoming_milli, 0) AS incoming_milli
  FROM inventory_items i
  JOIN inventory_categories c ON c.id = i.category_id
  JOIN inventory_units u ON u.id = i.unit_id
  LEFT JOIN suppliers s ON s.id = i.preferred_supplier_id
  LEFT JOIN inventory_locations loc ON loc.id = i.location_id
  LEFT JOIN inventory_balances b ON b.item_id = i.id
  LEFT JOIN inventory_incoming inc ON inc.item_id = i.id
`;

type ItemSql = z.output<typeof itemRow>;

function presentItem(row: ItemSql, actor: Actor | null) {
  const available = availableQuantity(row.on_hand_milli, row.reserved_milli);
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    description: row.description,
    categoryId: row.category_id,
    categoryName: row.category_name,
    subcategory: row.subcategory,
    kind: row.kind as ItemKind,
    unitId: row.unit_id,
    unitCode: row.unit_code,
    unitName: row.unit_name,
    allowsFraction: row.allows_fraction,
    manufacturer: row.manufacturer,
    manufacturerPartNumber: row.manufacturer_part_number,
    modelNumber: row.model_number,
    specification: row.specification,
    brand: row.brand,
    barcode: row.barcode,
    hsnSac: row.hsn_sac,
    notes: row.notes,
    isActive: row.is_active,
    trackStock: row.track_stock,
    allowNegative: row.allow_negative,
    isManufactured: row.is_manufactured,
    preferredSupplierId: row.preferred_supplier_id,
    supplierName: row.supplier_name,
    lastPurchasePricePaise: money(actor, row.last_purchase_price_paise),
    estimatedCostPaise: money(actor, row.estimated_cost_paise),
    gstRateBp: row.gst_rate_bp,
    leadTimeDays: row.lead_time_days,
    moqMilli: row.moq_milli,
    orderMultipleMilli: row.order_multiple_milli,
    minStockMilli: row.min_stock_milli,
    reorderPointMilli: row.reorder_point_milli,
    targetStockMilli: row.target_stock_milli,
    reorderQtyMilli: row.reorder_qty_milli,
    locationId: row.location_id,
    locationName: row.location_name,
    bin: row.bin,
    productId: row.product_id,
    purchaseUnitId: row.purchase_unit_id,
    purchaseFactorMilli: row.purchase_factor_milli,
    onHandMilli: row.on_hand_milli,
    reservedMilli: row.reserved_milli,
    availableMilli: available,
    incomingMilli: row.incoming_milli,
    projectedMilli: available + row.incoming_milli,
    valuePaise: money(actor, row.value_paise),
    unitCostPaise: money(actor, averageUnitCost(row.value_paise, row.on_hand_milli)),
  };
}

export type InventoryItem = ReturnType<typeof presentItem>;

function cleanItem(input: ItemInput): ItemInput {
  const hsn = text(input.hsnSac, 8);
  if (hsn && !/^\d{4}(\d{2}){0,2}$/.test(hsn)) reject("errors.validation", "hsn");
  if (input.gstRateBp !== null && !GST.has(input.gstRateBp)) reject("errors.invalidTaxRate", "gst");
  const sku = text(input.sku, 40);
  return {
    ...input,
    sku: sku ? sku.toUpperCase() : null,
    name: requiredText(input.name, 200, "name"),
    description: text(input.description, 2000),
    subcategory: text(input.subcategory, 80),
    manufacturer: text(input.manufacturer, 200),
    manufacturerPartNumber: text(input.manufacturerPartNumber, 80),
    modelNumber: text(input.modelNumber, 80),
    specification: text(input.specification, 2000),
    brand: text(input.brand, 80),
    barcode: text(input.barcode, 80),
    hsnSac: hsn,
    notes: text(input.notes, 4000),
    bin: text(input.bin, 40),
    moqMilli: wholeMilli(input.moqMilli, "moq"),
    orderMultipleMilli: wholeMilli(input.orderMultipleMilli, "multiple"),
    minStockMilli: wholeMilli(input.minStockMilli, "min"),
    reorderPointMilli: wholeMilli(input.reorderPointMilli, "reorder"),
    targetStockMilli: wholeMilli(input.targetStockMilli, "target"),
    reorderQtyMilli: wholeMilli(input.reorderQtyMilli, "reorder qty"),
    purchaseFactorMilli: Math.max(1, wholeMilli(input.purchaseFactorMilli, "factor")),
    estimatedCostPaise: input.estimatedCostPaise === null ? null : wholeMilli(input.estimatedCostPaise, "cost"),
    leadTimeDays: input.leadTimeDays,
  };
}

async function loadItem(tx: SqlExecutor, id: string, actor: Actor | null): Promise<InventoryItem> {
  const row = await selectOptional(tx, itemRow, `${ITEM_SELECT} WHERE i.id = ?`, [id]);
  if (!row) reject("errors.inventoryNotFound", "item");
  return presentItem(row, actor);
}

async function unitAllows(tx: SqlExecutor, unitId: string): Promise<boolean> {
  const row = await selectOptional(tx, z.object({ allows_fraction: column.boolean() }), "SELECT allows_fraction FROM inventory_units WHERE id = ?", [unitId]);
  if (!row) reject("errors.inventoryNotFound", "unit");
  return row.allows_fraction;
}

async function activeBomLines(tx: SqlExecutor, itemId: string): Promise<BomComponent[] | null> {
  const revision = await selectOptional(
    tx,
    z.object({ id: column.text() }),
    "SELECT id FROM bom_revisions WHERE finished_item_id = ? AND status = 'ACTIVE'",
    [itemId],
  );
  if (!revision) return null;
  const lines = await selectRows(
    tx,
    z.object({
      item_id: column.text(),
      quantity_milli: column.milli(),
      wastage_bp: column.integer(),
      consume_mode: column.text(),
    }),
    "SELECT item_id, quantity_milli, wastage_bp, consume_mode FROM bom_lines WHERE revision_id = ? ORDER BY line_no",
    [revision.id],
  );
  return lines.map((line) => ({
    itemId: line.item_id,
    quantityMilli: line.quantity_milli,
    wastageBp: line.wastage_bp,
    consumeMode: line.consume_mode === "EXPLODE" ? "EXPLODE" : "CONSUME",
  }));
}

async function requirementMap(tx: SqlExecutor, rootId: string, orderMilli: number): Promise<Map<string, number>> {
  const graph = new Map<string, BomComponent[]>();
  const pending = [rootId];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const id = pending.shift();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const lines = await activeBomLines(tx, id);
    if (!lines) continue;
    graph.set(id, lines);
    for (const line of lines) {
      if (line.consumeMode === "EXPLODE") pending.push(line.itemId);
    }
  }
  try {
    return explodeRequirements(rootId, orderMilli, (id) => graph.get(id) ?? null);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("cycle:")) reject("errors.inventoryCycle", message);
    reject("errors.inventoryNoBom", message || rootId);
  }
}

async function netIssued(tx: SqlExecutor, moId: string, itemId: string): Promise<{ qty: number; value: number }> {
  const row = await selectOptional(
    tx,
    z.object({ qty: column.integer(), value: column.integer() }),
    `SELECT COALESCE(SUM(-signed_milli), 0) AS qty, COALESCE(SUM(-value_paise), 0) AS value
     FROM stock_movements
     WHERE source_type = 'MANUFACTURING_ORDER' AND source_id = ? AND item_id = ?
       AND movement_type IN ('MANUFACTURING_ISSUE', 'MANUFACTURING_RETURN')`,
    [moId, itemId],
  );
  return { qty: row?.qty ?? 0, value: row?.value ?? 0 };
}

async function reservedFor(tx: SqlExecutor, moId: string, itemId: string): Promise<number> {
  const row = await selectOptional(
    tx,
    z.object({ qty: column.integer() }),
    "SELECT COALESCE(SUM(signed_milli), 0) AS qty FROM reservation_entries WHERE manufacturing_order_id = ? AND item_id = ?",
    [moId, itemId],
  );
  return row?.qty ?? 0;
}

export function createInventoryService(db: SqlDatabase, access: Access = openAccess(), clock: InventoryClock = systemClock()) {
  async function view(): Promise<Actor | null> {
    return gate(access, "inventory.view");
  }

  return {
    async listCategories() {
      await view();
      return db.transaction(
        (tx) =>
          selectRows(
            tx,
            z.object({
              id: column.text(),
              code: column.text(),
              name: column.text(),
              name_mr: column.text(),
              kind: column.text(),
              is_system: column.boolean(),
            }),
            "SELECT id, code, name, name_mr, kind, is_system FROM inventory_categories WHERE is_active = 1 ORDER BY sort_order, name",
          ),
        { label: "inventory.categories" },
      );
    },

    async listUnits() {
      await view();
      return db.transaction(
        (tx) =>
          selectRows(
            tx,
            z.object({
              id: column.text(),
              code: column.text(),
              name: column.text(),
              name_mr: column.text(),
              allows_fraction: column.boolean(),
            }),
            "SELECT id, code, name, name_mr, allows_fraction FROM inventory_units WHERE is_active = 1 ORDER BY code",
          ),
        { label: "inventory.units" },
      );
    },

    async listLocations() {
      await view();
      return db.transaction(
        (tx) =>
          selectRows(
            tx,
            z.object({ id: column.text(), code: column.text(), name: column.text() }),
            "SELECT id, code, name FROM inventory_locations WHERE is_active = 1 ORDER BY code",
          ),
        { label: "inventory.locations" },
      );
    },

    async listItems(query: { search?: string; kind?: string; active?: boolean | null; limit?: number; offset?: number } = {}) {
      const actor = await view();
      const where = ["1 = 1"];
      const params: (string | number)[] = [];
      const search = query.search?.trim();
      if (search) {
        where.push("(i.sku LIKE ? OR i.name LIKE ? OR IFNULL(i.specification, '') LIKE ? OR IFNULL(i.barcode, '') LIKE ?)");
        const like = `%${search.replaceAll("%", "").replaceAll("_", "")}%`;
        params.push(like, like, like, like);
      }
      if (query.kind) {
        where.push("i.kind = ?");
        params.push(query.kind);
      }
      if (query.active === true) where.push("i.is_active = 1");
      if (query.active === false) where.push("i.is_active = 0");
      const limit = query.limit ?? 50;
      const offset = query.offset ?? 0;
      return db.transaction(async (tx) => {
        const rows = await selectRows(tx, itemRow, `${ITEM_SELECT} WHERE ${where.join(" AND ")} ORDER BY i.sku LIMIT ? OFFSET ?`, [
          ...params,
          limit,
          offset,
        ]);
        return rows.map((row) => presentItem(row, actor));
      }, { label: "inventory.items" });
    },

    async getItem(id: string) {
      const actor = await view();
      return db.transaction((tx) => loadItem(tx, id, actor), { label: "inventory.item" });
    },

    async createItem(input: ItemInput, opening: OpeningInput | null = null) {
      const actor = await gate(access, "inventory.master");
      const clean = cleanItem(input);
      return db.transaction(async (tx) => {
        const category = await selectOptional(
          tx,
          z.object({ kind: column.text() }),
          "SELECT kind FROM inventory_categories WHERE id = ? AND is_active = 1",
          [clean.categoryId],
        );
        if (!category || !ITEM_KINDS.includes(category.kind as ItemKind)) reject("errors.inventoryNotFound", "category");
        const kind = category.kind as ItemKind;
        const allows = await unitAllows(tx, clean.unitId);
        for (const quantity of [clean.moqMilli, clean.orderMultipleMilli, clean.minStockMilli, clean.reorderPointMilli, clean.targetStockMilli]) {
          assertFraction(quantity, allows);
        }
        const sku = clean.sku ?? (await nextCounter(tx, SKU_COUNTER[kind], SKU_PREFIX[kind], 4));
        const duplicate = await selectOptional(tx, z.object({ id: column.text() }), "SELECT id FROM inventory_items WHERE sku = ?", [sku]);
        if (duplicate) reject("errors.inventoryDuplicateSku", sku);
        const id = clock.ulid();
        const now = clock.now();
        await tx.execute(
          `INSERT INTO inventory_items (
             id, sku, name, description, category_id, subcategory, kind, unit_id, manufacturer, manufacturer_part_number,
             model_number, specification, brand, barcode, hsn_sac, notes, is_active, track_stock, allow_negative, is_manufactured,
             preferred_supplier_id, estimated_cost_paise, gst_rate_bp, lead_time_days, moq_milli, order_multiple_milli,
             min_stock_milli, reorder_point_milli, target_stock_milli, reorder_qty_milli, location_id, bin, product_id,
             purchase_unit_id, purchase_factor_milli, created_at, updated_at, created_by, updated_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id, sku, clean.name, clean.description, clean.categoryId, clean.subcategory, kind, clean.unitId,
            clean.manufacturer, clean.manufacturerPartNumber, clean.modelNumber, clean.specification, clean.brand, clean.barcode,
            clean.hsnSac, clean.notes, clean.isActive ? 1 : 0, clean.trackStock ? 1 : 0, clean.allowNegative ? 1 : 0,
            clean.isManufactured ? 1 : 0, clean.preferredSupplierId, clean.estimatedCostPaise, clean.gstRateBp, clean.leadTimeDays,
            clean.moqMilli, clean.orderMultipleMilli, clean.minStockMilli, clean.reorderPointMilli, clean.targetStockMilli,
            clean.reorderQtyMilli, clean.locationId, clean.bin, clean.productId, clean.purchaseUnitId, clean.purchaseFactorMilli,
            now, now, actor?.id ?? null, actor?.id ?? null,
          ],
        );
        await writeBalance(tx, id, { onHandMilli: 0, reservedMilli: 0, valuePaise: 0 }, now);
        await audit(tx, clock, actor, "inventory.item_created", id, `Created ${sku}`, { sku, name: clean.name });
        if (opening && opening.quantityMilli > 0) {
          await postOpening(tx, actor, id, allows, opening);
        }
        return loadItem(tx, id, actor);
      }, { label: "inventory.item.create" });
    },

    async updateItem(id: string, input: ItemInput) {
      const actor = await gate(access, "inventory.master");
      const clean = cleanItem(input);
      return db.transaction(async (tx) => {
        const current = await loadItem(tx, id, actor);
        const allows = await unitAllows(tx, clean.unitId);
        assertFraction(clean.reorderPointMilli, allows);
        const moved = await selectOptional(
          tx,
          z.object({ n: column.integer() }),
          "SELECT COUNT(*) AS n FROM stock_movements WHERE item_id = ?",
          [id],
        );
        const sku = clean.sku ?? current.sku;
        if (sku !== current.sku && (moved?.n ?? 0) > 0) reject("errors.inventoryClosed", "sku is referenced by stock");
        const duplicate = await selectOptional(
          tx,
          z.object({ id: column.text() }),
          "SELECT id FROM inventory_items WHERE sku = ? AND id <> ?",
          [sku, id],
        );
        if (duplicate) reject("errors.inventoryDuplicateSku", sku);
        const now = clock.now();
        await tx.execute(
          `UPDATE inventory_items SET sku = ?, name = ?, description = ?, category_id = ?, subcategory = ?, unit_id = ?,
             manufacturer = ?, manufacturer_part_number = ?, model_number = ?, specification = ?, brand = ?, barcode = ?, hsn_sac = ?,
             notes = ?, is_active = ?, track_stock = ?, allow_negative = ?, is_manufactured = ?, preferred_supplier_id = ?,
             estimated_cost_paise = ?, gst_rate_bp = ?, lead_time_days = ?, moq_milli = ?, order_multiple_milli = ?,
             min_stock_milli = ?, reorder_point_milli = ?, target_stock_milli = ?, reorder_qty_milli = ?, location_id = ?, bin = ?,
             product_id = ?, purchase_unit_id = ?, purchase_factor_milli = ?, updated_at = ?, updated_by = ?
           WHERE id = ?`,
          [
            sku, clean.name, clean.description, clean.categoryId, clean.subcategory, clean.unitId, clean.manufacturer,
            clean.manufacturerPartNumber, clean.modelNumber, clean.specification, clean.brand, clean.barcode, clean.hsnSac,
            clean.notes, clean.isActive ? 1 : 0, clean.trackStock ? 1 : 0, clean.allowNegative ? 1 : 0, clean.isManufactured ? 1 : 0,
            clean.preferredSupplierId, clean.estimatedCostPaise, clean.gstRateBp, clean.leadTimeDays, clean.moqMilli,
            clean.orderMultipleMilli, clean.minStockMilli, clean.reorderPointMilli, clean.targetStockMilli, clean.reorderQtyMilli,
            clean.locationId, clean.bin, clean.productId, clean.purchaseUnitId, clean.purchaseFactorMilli, now, actor?.id ?? null, id,
          ],
        );
        await audit(tx, clock, actor, "inventory.item_updated", id, `Updated ${sku}`, { sku, name: clean.name });
        return loadItem(tx, id, actor);
      }, { label: "inventory.item.update" });
    },

    async openingBalance(itemId: string, opening: OpeningInput) {
      const actor = await gate(access, "inventory.master");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, opening.idempotencyKey);
        if (prior) return loadItem(tx, prior.entityId, actor);
        const item = await loadItem(tx, itemId, actor);
        await postOpening(tx, actor, itemId, item.allowsFraction, opening);
        return loadItem(tx, itemId, actor);
      }, { label: "inventory.opening" });
    },

    async adjust(itemId: string, direction: "IN" | "OUT", quantityMilli: number, unitCostPaise: number, reason: string, idempotencyKey: string) {
      const actor = await gate(access, "inventory.master");
      const note = requiredText(reason, 1000, "reason");
      const quantity = wholeMilli(quantityMilli, "adjust");
      if (quantity === 0) reject("errors.invalidQuantity", "zero adjustment");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return loadItem(tx, itemId, actor);
        const item = await loadItem(tx, itemId, actor);
        assertFraction(quantity, item.allowsFraction);
        const balance = await readBalance(tx, itemId);
        const signed = direction === "IN" ? quantity : -quantity;
        const cost = direction === "IN" ? wholeMilli(unitCostPaise, "cost") : averageUnitCost(balance.valuePaise, balance.onHandMilli);
        const value = direction === "IN" ? extendedCost(cost, quantity) : -consumeValue(balance.valuePaise, balance.onHandMilli, quantity);
        const movement = await postMovement(tx, clock, actor, {
          itemId,
          signedMilli: signed,
          movementType: direction === "IN" ? "ADJUSTMENT_IN" : "ADJUSTMENT_OUT",
          sourceType: "ADJUSTMENT",
          sourceId: itemId,
          notes: note,
          unitCostPaise: cost,
          valuePaise: value,
          idempotencyKey,
          allowNegative: false,
        });
        await rememberOperation(tx, idempotencyKey, "adjust", movement.id, clock.now());
        await audit(tx, clock, actor, "inventory.adjusted", itemId, note, { direction, quantityMilli: quantity });
        return loadItem(tx, itemId, actor);
      }, { label: "inventory.adjust" });
    },

    async reverseMovement(movementId: string, reason: string, idempotencyKey: string) {
      const actor = await gate(access, "inventory.master");
      const note = requiredText(reason, 1000, "reason");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return prior.entityId;
        const movement = await selectOptional(
          tx,
          z.object({
            id: column.text(),
            item_id: column.text(),
            signed_milli: column.integer(),
            movement_type: column.text(),
            unit_cost_paise: column.integer(),
            value_paise: column.integer(),
          }),
          "SELECT id, item_id, signed_milli, movement_type, unit_cost_paise, value_paise FROM stock_movements WHERE id = ?",
          [movementId],
        );
        if (!movement) reject("errors.inventoryNotFound", "movement");
        if (!["OPENING_BALANCE", "ADJUSTMENT_IN", "ADJUSTMENT_OUT"].includes(movement.movement_type)) {
          reject("errors.inventoryClosed", "use the original workflow to correct this movement");
        }
        const already = await selectOptional(
          tx,
          z.object({ id: column.text() }),
          "SELECT id FROM stock_movements WHERE reversal_of_id = ?",
          [movementId],
        );
        if (already) reject("errors.inventoryDuplicate", "already reversed");
        const posted = await postMovement(tx, clock, actor, {
          itemId: movement.item_id,
          signedMilli: -movement.signed_milli,
          movementType: "REVERSAL",
          sourceType: "REVERSAL",
          sourceId: movement.id,
          notes: note,
          unitCostPaise: movement.unit_cost_paise,
          valuePaise: -movement.value_paise,
          idempotencyKey,
          allowNegative: false,
          reversalOfId: movement.id,
        });
        await rememberOperation(tx, idempotencyKey, "reverse", posted.id, clock.now());
        await audit(tx, clock, actor, "inventory.reversed", movement.item_id, note, { movementId });
        return posted.id;
      }, { label: "inventory.reverse" });
    },

    async listSuppliers() {
      await view();
      return db.transaction(
        (tx) =>
          selectRows(
            tx,
            z.object({
              id: column.text(),
              code: column.text(),
              name: column.text(),
              contact_name: column.text().nullable(),
              phone: column.text().nullable(),
              email: column.text().nullable(),
              address: column.text().nullable(),
              gstin: column.text().nullable(),
              state_code: column.text().nullable(),
              payment_terms: column.text().nullable(),
              lead_time_days: column.integer().nullable(),
              notes: column.text().nullable(),
              is_active: column.boolean(),
            }),
            `SELECT id, code, name, contact_name, phone, email, address, gstin, state_code, payment_terms, lead_time_days, notes, is_active
             FROM suppliers ORDER BY name`,
          ),
        { label: "inventory.suppliers" },
      );
    },

    async saveSupplier(input: {
      id?: string | null;
      code: string | null;
      name: string;
      contactName: string | null;
      phone: string | null;
      email: string | null;
      address: string | null;
      gstin: string | null;
      stateCode: string | null;
      paymentTerms: string | null;
      leadTimeDays: number | null;
      notes: string | null;
      isActive: boolean;
    }) {
      const actor = await gate(access, "inventory.master");
      const name = requiredText(input.name, 200, "name");
      const code = (text(input.code, 20) ?? name.slice(0, 12)).toUpperCase().replaceAll(/[^A-Z0-9-]/g, "") || "SUP";
      return db.transaction(async (tx) => {
        const now = clock.now();
        const id = input.id ?? clock.ulid();
        if (input.id) {
          await tx.execute(
            `UPDATE suppliers SET code = ?, name = ?, contact_name = ?, phone = ?, email = ?, address = ?, gstin = ?, state_code = ?,
               payment_terms = ?, lead_time_days = ?, notes = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ?`,
            [code, name, text(input.contactName, 200), text(input.phone, 40), text(input.email, 200), text(input.address, 500),
              text(input.gstin, 15), text(input.stateCode, 2), text(input.paymentTerms, 200), input.leadTimeDays, text(input.notes, 2000),
              input.isActive ? 1 : 0, now, actor?.id ?? null, id],
          );
        } else {
          await tx.execute(
            `INSERT INTO suppliers (
               id, code, name, contact_name, phone, email, address, gstin, state_code, country, payment_terms, lead_time_days, notes,
               is_active, created_at, updated_at, created_by, updated_by
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'India', ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, code, name, text(input.contactName, 200), text(input.phone, 40), text(input.email, 200), text(input.address, 500),
              text(input.gstin, 15), text(input.stateCode, 2), text(input.paymentTerms, 200), input.leadTimeDays, text(input.notes, 2000),
              input.isActive ? 1 : 0, now, now, actor?.id ?? null, actor?.id ?? null],
          );
        }
        await audit(tx, clock, actor, "inventory.supplier_saved", id, name, { code });
        return id;
      }, { label: "inventory.supplier" });
    },

    async linkSupplier(itemId: string, supplierId: string, preferred: boolean, supplierSku: string | null, pricePaise: number | null, leadTimeDays: number | null, moqMilli: number) {
      const actor = await gate(access, "inventory.master");
      return db.transaction(async (tx) => {
        const now = clock.now();
        const existing = await selectOptional(
          tx,
          z.object({ id: column.text() }),
          "SELECT id FROM item_suppliers WHERE item_id = ? AND supplier_id = ?",
          [itemId, supplierId],
        );
        if (existing) {
          await tx.execute(
            `UPDATE item_suppliers SET supplier_sku = ?, last_quoted_paise = ?, lead_time_days = ?, moq_milli = ?, updated_at = ? WHERE id = ?`,
            [text(supplierSku, 80), pricePaise, leadTimeDays, wholeMilli(moqMilli, "moq"), now, existing.id],
          );
        } else {
          await tx.execute(
            `INSERT INTO item_suppliers (id, item_id, supplier_id, supplier_sku, last_quoted_paise, lead_time_days, moq_milli, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [clock.ulid(), itemId, supplierId, text(supplierSku, 80), pricePaise, leadTimeDays, wholeMilli(moqMilli, "moq"), now, now],
          );
        }
        if (preferred) {
          await tx.execute("UPDATE inventory_items SET preferred_supplier_id = ?, updated_at = ? WHERE id = ?", [supplierId, now, itemId]);
        }
        await audit(tx, clock, actor, "inventory.supplier_linked", itemId, "Linked a supplier", { supplierId, preferred });
        return loadItem(tx, itemId, actor);
      }, { label: "inventory.supplier.link" });
    },

    async saveBom(input: { id?: string | null; finishedItemId: string; productId: string | null; name: string; description: string | null; lines: BomLineInput[] }) {
      const actor = await gate(access, "inventory.operate");
      const name = requiredText(input.name, 200, "name");
      if (input.lines.length === 0) reject("errors.validation", "a bill of materials needs a component");
      return db.transaction(async (tx) => {
        const finished = await loadItem(tx, input.finishedItemId, actor);
        const seen = new Set<string>();
        for (const line of input.lines) {
          if (line.itemId === input.finishedItemId || seen.has(line.itemId)) reject("errors.inventoryCycle", "duplicate or self component");
          seen.add(line.itemId);
          const component = await loadItem(tx, line.itemId, actor);
          if (!component.isActive) reject("errors.inventoryClosed", component.sku);
          wholeMilli(line.quantityMilli, "bom qty");
          if (line.quantityMilli <= 0) reject("errors.invalidQuantity", "bom qty");
          assertFraction(line.quantityMilli, component.allowsFraction);
          if (line.wastageBp < 0 || line.wastageBp > 10000) reject("errors.validation", "wastage");
        }
        const now = clock.now();
        let id = input.id ?? null;
        if (id) {
          const current = await selectOptional(tx, z.object({ status: column.text() }), "SELECT status FROM bom_revisions WHERE id = ?", [id]);
          if (!current) reject("errors.inventoryNotFound", "bom");
          if (current.status !== "DRAFT") reject("errors.inventoryClosed", "only a draft can be edited");
          await tx.execute(
            "UPDATE bom_revisions SET name = ?, description = ?, product_id = ?, updated_at = ? WHERE id = ?",
            [name, text(input.description, 2000), input.productId, now, id],
          );
          await tx.execute("DELETE FROM bom_lines WHERE revision_id = ?", [id]);
        } else {
          const max = await selectOptional(
            tx,
            z.object({ n: column.integer() }),
            "SELECT COALESCE(MAX(revision_no), 0) AS n FROM bom_revisions WHERE finished_item_id = ?",
            [input.finishedItemId],
          );
          id = clock.ulid();
          await tx.execute(
            `INSERT INTO bom_revisions (id, finished_item_id, product_id, revision_no, name, description, status, created_at, updated_at, created_by)
             VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)`,
            [id, input.finishedItemId, input.productId ?? finished.productId, (max?.n ?? 0) + 1, name, text(input.description, 2000), now, now, actor?.id ?? null],
          );
        }
        let lineNo = 1;
        for (const line of input.lines) {
          await tx.execute(
            `INSERT INTO bom_lines (id, revision_id, line_no, item_id, quantity_milli, wastage_bp, consume_mode, group_name, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [clock.ulid(), id, lineNo, line.itemId, line.quantityMilli, line.wastageBp, line.consumeMode, text(line.groupName, 80), text(line.notes, 500)],
          );
          lineNo += 1;
        }
        await audit(tx, clock, actor, "inventory.bom_saved", id, name, { finishedItemId: input.finishedItemId, lines: input.lines.length });
        return id;
      }, { label: "inventory.bom.save" });
    },

    async approveBom(id: string) {
      const actor = await gate(access, "inventory.approve");
      return db.transaction(async (tx) => {
        const revision = await selectOptional(
          tx,
          z.object({ id: column.text(), finished_item_id: column.text(), status: column.text() }),
          "SELECT id, finished_item_id, status FROM bom_revisions WHERE id = ?",
          [id],
        );
        if (!revision) reject("errors.inventoryNotFound", "bom");
        if (revision.status !== "DRAFT") reject("errors.inventoryClosed", revision.status);
        const now = clock.now();
        await tx.execute(
          "UPDATE bom_revisions SET status = 'SUPERSEDED', updated_at = ? WHERE finished_item_id = ? AND status = 'ACTIVE'",
          [now, revision.finished_item_id],
        );
        await tx.execute(
          "UPDATE bom_revisions SET status = 'ACTIVE', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?",
          [actor?.id ?? null, now, now, id],
        );
        await audit(tx, clock, actor, "inventory.bom_approved", id, "Approved bill of materials", { finishedItemId: revision.finished_item_id });
        return id;
      }, { label: "inventory.bom.approve" });
    },

    async duplicateBom(id: string) {
      const actor = await gate(access, "inventory.operate");
      return db.transaction(async (tx) => {
        const revision = await selectOptional(
          tx,
          z.object({
            finished_item_id: column.text(),
            product_id: column.text().nullable(),
            name: column.text(),
            description: column.text().nullable(),
          }),
          "SELECT finished_item_id, product_id, name, description FROM bom_revisions WHERE id = ?",
          [id],
        );
        if (!revision) reject("errors.inventoryNotFound", "bom");
        const lines = await selectRows(
          tx,
          z.object({
            item_id: column.text(),
            quantity_milli: column.milli(),
            wastage_bp: column.integer(),
            consume_mode: column.text(),
            group_name: column.text().nullable(),
            notes: column.text().nullable(),
          }),
          "SELECT item_id, quantity_milli, wastage_bp, consume_mode, group_name, notes FROM bom_lines WHERE revision_id = ? ORDER BY line_no",
          [id],
        );
        const max = await selectOptional(
          tx,
          z.object({ n: column.integer() }),
          "SELECT COALESCE(MAX(revision_no), 0) AS n FROM bom_revisions WHERE finished_item_id = ?",
          [revision.finished_item_id],
        );
        const copy = clock.ulid();
        const now = clock.now();
        await tx.execute(
          `INSERT INTO bom_revisions (id, finished_item_id, product_id, revision_no, name, description, status, created_at, updated_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)`,
          [copy, revision.finished_item_id, revision.product_id, (max?.n ?? 0) + 1, `${revision.name} copy`, revision.description, now, now, actor?.id ?? null],
        );
        let lineNo = 1;
        for (const line of lines) {
          await tx.execute(
            `INSERT INTO bom_lines (id, revision_id, line_no, item_id, quantity_milli, wastage_bp, consume_mode, group_name, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [clock.ulid(), copy, lineNo, line.item_id, line.quantity_milli, line.wastage_bp, line.consume_mode, line.group_name, line.notes],
          );
          lineNo += 1;
        }
        return copy;
      }, { label: "inventory.bom.copy" });
    },

    async listBoms(finishedItemId?: string) {
      await view();
      return db.transaction(
        (tx) =>
          selectRows(
            tx,
            z.object({
              id: column.text(),
              finished_item_id: column.text(),
              sku: column.text(),
              item_name: column.text(),
              revision_no: column.integer(),
              name: column.text(),
              status: column.text(),
              updated_at: column.text(),
            }),
            `SELECT b.id, b.finished_item_id, i.sku, i.name AS item_name, b.revision_no, b.name, b.status, b.updated_at
             FROM bom_revisions b JOIN inventory_items i ON i.id = b.finished_item_id
             ${finishedItemId ? "WHERE b.finished_item_id = ?" : ""}
             ORDER BY i.sku, b.revision_no DESC`,
            finishedItemId ? [finishedItemId] : [],
          ),
        { label: "inventory.boms" },
      );
    },

    async getBom(id: string) {
      const actor = await view();
      return db.transaction(async (tx) => {
        const revision = await selectOptional(
          tx,
          z.object({
            id: column.text(),
            finished_item_id: column.text(),
            product_id: column.text().nullable(),
            revision_no: column.integer(),
            name: column.text(),
            description: column.text().nullable(),
            status: column.text(),
          }),
          "SELECT id, finished_item_id, product_id, revision_no, name, description, status FROM bom_revisions WHERE id = ?",
          [id],
        );
        if (!revision) reject("errors.inventoryNotFound", "bom");
        const lines = await selectRows(
          tx,
          z.object({
            id: column.text(),
            item_id: column.text(),
            sku: column.text(),
            name: column.text(),
            unit_code: column.text(),
            quantity_milli: column.milli(),
            wastage_bp: column.integer(),
            consume_mode: column.text(),
            group_name: column.text().nullable(),
            notes: column.text().nullable(),
            estimated_cost_paise: column.integer().nullable(),
            on_hand_milli: column.milli(),
            value_paise: column.paise(),
          }),
          `SELECT l.id, l.item_id, i.sku, i.name, u.code AS unit_code, l.quantity_milli, l.wastage_bp, l.consume_mode, l.group_name, l.notes,
                  i.estimated_cost_paise, COALESCE(b.on_hand_milli, 0) AS on_hand_milli, COALESCE(b.value_paise, 0) AS value_paise
           FROM bom_lines l
           JOIN inventory_items i ON i.id = l.item_id
           JOIN inventory_units u ON u.id = i.unit_id
           LEFT JOIN inventory_balances b ON b.item_id = i.id
           WHERE l.revision_id = ? ORDER BY l.line_no`,
          [id],
        );
        const planned = lines.reduce((sum, line) => {
          const unit = averageUnitCost(line.value_paise, line.on_hand_milli) || line.estimated_cost_paise || 0;
          return sum + extendedCost(unit, line.quantity_milli);
        }, 0);
        return {
          ...revision,
          finishedItemId: revision.finished_item_id,
          productId: revision.product_id,
          revisionNo: revision.revision_no,
          plannedMaterialCostPaise: money(actor, planned),
          lines: lines.map((line) => ({
            id: line.id,
            itemId: line.item_id,
            sku: line.sku,
            name: line.name,
            unitCode: line.unit_code,
            quantityMilli: line.quantity_milli,
            wastageBp: line.wastage_bp,
            consumeMode: line.consume_mode,
            groupName: line.group_name,
            notes: line.notes,
          })),
        };
      }, { label: "inventory.bom" });
    },

    async requirements(finishedItemId: string, quantityMilli: number) {
      const actor = await view();
      const quantity = wholeMilli(quantityMilli, "quantity");
      return db.transaction(async (tx) => compareRequirements(tx, actor, finishedItemId, quantity, null), { label: "inventory.requirements" });
    },

    async createManufacturingOrder(input: {
      finishedItemId: string;
      quantityMilli: number;
      plannedStart: string | null;
      expectedCompletion: string | null;
      priority: "LOW" | "NORMAL" | "HIGH" | "URGENT";
      customerId: string | null;
      documentId: string | null;
      notes: string | null;
    }) {
      const actor = await gate(access, "inventory.operate");
      const quantity = wholeMilli(input.quantityMilli, "quantity");
      if (quantity <= 0) reject("errors.invalidQuantity", "quantity");
      return db.transaction(async (tx) => {
        const item = await loadItem(tx, input.finishedItemId, actor);
        assertFraction(quantity, item.allowsFraction);
        const number = await nextCounter(tx, "MO", "MO", 6);
        const id = clock.ulid();
        const now = clock.now();
        await tx.execute(
          `INSERT INTO manufacturing_orders (
             id, order_number, product_id, finished_item_id, quantity_milli, completed_milli, planned_start, expected_completion,
             priority, status, customer_id, document_id, notes, created_at, updated_at, created_by, updated_by
           ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?)`,
          [id, number, item.productId, item.id, quantity, input.plannedStart, input.expectedCompletion, input.priority,
            input.customerId, input.documentId, text(input.notes, 2000), now, now, actor?.id ?? null, actor?.id ?? null],
        );
        await audit(tx, clock, actor, "inventory.mo_created", id, number, { quantityMilli: quantity });
        return id;
      }, { label: "inventory.mo.create" });
    },

    async updateManufacturingOrder(id: string, patch: { quantityMilli: number; plannedStart: string | null; expectedCompletion: string | null; priority: string; customerId: string | null; notes: string | null }) {
      const actor = await gate(access, "inventory.operate");
      return db.transaction(async (tx) => {
        const order = await moRow(tx, id);
        if (order.status !== "DRAFT" && order.status !== "PLANNED") reject("errors.inventoryClosed", order.status);
        const item = await loadItem(tx, order.finished_item_id, actor);
        const quantity = wholeMilli(patch.quantityMilli, "quantity");
        assertFraction(quantity, item.allowsFraction);
        await tx.execute(
          `UPDATE manufacturing_orders SET quantity_milli = ?, planned_start = ?, expected_completion = ?, priority = ?, customer_id = ?, notes = ?, updated_at = ?, updated_by = ? WHERE id = ?`,
          [quantity, patch.plannedStart, patch.expectedCompletion, patch.priority, patch.customerId, text(patch.notes, 2000), clock.now(), actor?.id ?? null, id],
        );
        return id;
      }, { label: "inventory.mo.update" });
    },

    async releaseManufacturingOrder(id: string, idempotencyKey: string, requireFull = false) {
      const actor = await gate(access, "inventory.approve");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return { id, shortages: [] as { itemId: string; shortageMilli: number }[] };
        const order = await moRow(tx, id);
        assertMoTransition(order.status, "RELEASED");
        const totals = await requirementMap(tx, order.finished_item_id, order.quantity_milli);
        const revision = await selectOptional(
          tx,
          z.object({ id: column.text() }),
          "SELECT id FROM bom_revisions WHERE finished_item_id = ? AND status = 'ACTIVE'",
          [order.finished_item_id],
        );
        if (!revision) reject("errors.inventoryNoBom", order.finished_item_id);
        const shortages: { itemId: string; shortageMilli: number }[] = [];
        for (const [itemId, required] of totals) {
          const component = await loadItem(tx, itemId, actor);
          if (!component.isActive) reject("errors.inventoryClosed", component.sku);
          assertFraction(required, component.allowsFraction);
          const balance = await readBalance(tx, itemId);
          const available = availableQuantity(balance.onHandMilli, balance.reservedMilli);
          const shortage = manufacturingShortage(required, available);
          if (shortage > 0) shortages.push({ itemId, shortageMilli: shortage });
          await tx.execute(
            `INSERT INTO mo_requirements (id, manufacturing_order_id, item_id, quantity_milli, unit_id, group_name, notes)
             VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
            [clock.ulid(), id, itemId, required, component.unitId],
          );
          const reserveQty = Math.min(required, available);
          if (reserveQty > 0) {
            await changeReserved(tx, clock, actor, {
              itemId,
              manufacturingOrderId: id,
              signedMilli: reserveQty,
              reason: "RESERVE",
              idempotencyKey: `${idempotencyKey}:${itemId}`,
            });
          }
        }
        if (requireFull && shortages.length > 0) reject("errors.inventoryNegative", "full reservation is not possible");
        const now = clock.now();
        await tx.execute(
          "UPDATE manufacturing_orders SET status = 'RELEASED', bom_revision_id = ?, updated_at = ?, updated_by = ? WHERE id = ?",
          [revision.id, now, actor?.id ?? null, id],
        );
        await rememberOperation(tx, idempotencyKey, "release", id, now);
        await audit(tx, clock, actor, "inventory.mo_released", id, order.order_number, { shortages });
        return { id, shortages };
      }, { label: "inventory.mo.release" });
    },

    async reserveAvailable(id: string, idempotencyKey: string) {
      const actor = await gate(access, "inventory.approve");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return id;
        const order = await moRow(tx, id);
        if (!OPEN_MO.includes(order.status)) reject("errors.inventoryTransition", order.status);
        const lines = await selectRows(
          tx,
          z.object({ item_id: column.text(), quantity_milli: column.milli() }),
          "SELECT item_id, quantity_milli FROM mo_requirements WHERE manufacturing_order_id = ?",
          [id],
        );
        for (const line of lines) {
          const issued = await netIssued(tx, id, line.item_id);
          const reserved = await reservedFor(tx, id, line.item_id);
          const remaining = Math.max(0, line.quantity_milli - issued.qty);
          const gap = Math.max(0, remaining - reserved);
          const balance = await readBalance(tx, line.item_id);
          const reserveQty = Math.min(gap, availableQuantity(balance.onHandMilli, balance.reservedMilli));
          if (reserveQty > 0) {
            await changeReserved(tx, clock, actor, {
              itemId: line.item_id,
              manufacturingOrderId: id,
              signedMilli: reserveQty,
              reason: "RESERVE",
              idempotencyKey: `${idempotencyKey}:${line.item_id}`,
            });
          }
        }
        await rememberOperation(tx, idempotencyKey, "reserve", id, clock.now());
        return id;
      }, { label: "inventory.mo.reserve" });
    },

    async transitionManufacturingOrder(id: string, to: MoStatus) {
      const actor = await gate(access, to === "CANCELLED" ? "inventory.approve" : "inventory.operate");
      return db.transaction(async (tx) => {
        const order = await moRow(tx, id);
        if (to === "ON_HOLD") assertMoTransition(order.status, "ON_HOLD");
        else if (to === "RELEASED" || to === "IN_PROGRESS") {
          if (order.status !== "ON_HOLD") reject("errors.inventoryTransition", order.status);
        } else if (to === "PLANNED") {
          assertMoTransition(order.status, "PLANNED");
        } else if (to === "DRAFT") {
          assertMoTransition(order.status, "DRAFT");
        } else if (to === "CANCELLED") {
          assertMoTransition(order.status, "CANCELLED");
          const lines = await selectRows(
            tx,
            z.object({ item_id: column.text() }),
            "SELECT item_id FROM mo_requirements WHERE manufacturing_order_id = ?",
            [id],
          );
          for (const line of lines) {
            const issued = await netIssued(tx, id, line.item_id);
            if (issued.qty > 0) reject("errors.inventoryConsumed", line.item_id);
            const reserved = await reservedFor(tx, id, line.item_id);
            if (reserved > 0) {
              await changeReserved(tx, clock, actor, {
                itemId: line.item_id,
                manufacturingOrderId: id,
                signedMilli: -reserved,
                reason: "RELEASE",
                idempotencyKey: clock.ulid(),
              });
            }
          }
        } else reject("errors.inventoryTransition", to);
        let next = to;
        if (order.status === "ON_HOLD" && (to === "RELEASED" || to === "IN_PROGRESS")) {
          const issued = await selectOptional(
            tx,
            z.object({ n: column.integer() }),
            "SELECT COUNT(*) AS n FROM stock_movements WHERE source_type = 'MANUFACTURING_ORDER' AND source_id = ?",
            [id],
          );
          next = (issued?.n ?? 0) > 0 || order.completed_milli > 0 ? "IN_PROGRESS" : "RELEASED";
        }
        await tx.execute("UPDATE manufacturing_orders SET status = ?, updated_at = ?, updated_by = ? WHERE id = ?", [next, clock.now(), actor?.id ?? null, id]);
        await audit(tx, clock, actor, "inventory.mo_status", id, `${order.status} -> ${next}`, { to: next });
        return next;
      }, { label: "inventory.mo.status" });
    },

    async issueMaterial(moId: string, itemId: string, quantityMilli: number, reason: string | null, idempotencyKey: string) {
      const actor = await gate(access, "inventory.operate");
      const quantity = wholeMilli(quantityMilli, "issue");
      if (quantity <= 0) reject("errors.invalidQuantity", "issue");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return prior.entityId;
        const order = await moRow(tx, moId);
        if (order.status !== "RELEASED" && order.status !== "IN_PROGRESS") reject("errors.inventoryTransition", order.status);
        const requirement = await selectOptional(
          tx,
          z.object({ quantity_milli: column.milli() }),
          "SELECT quantity_milli FROM mo_requirements WHERE manufacturing_order_id = ? AND item_id = ?",
          [moId, itemId],
        );
        const issued = await netIssued(tx, moId, itemId);
        const extra = !requirement || issued.qty + quantity > requirement.quantity_milli;
        if (extra && !text(reason, 1000)) reject("errors.inventoryReason", "extra consumption");
        const component = await loadItem(tx, itemId, actor);
        assertFraction(quantity, component.allowsFraction);
        const reserved = await reservedFor(tx, moId, itemId);
        const balance = await readBalance(tx, itemId);
        const others = balance.reservedMilli - reserved;
        if (quantity > balance.onHandMilli - others) reject("errors.inventoryNegative", "reserved by another order");
        const releaseQty = Math.min(quantity, reserved);
        if (releaseQty > 0) {
          await changeReserved(tx, clock, actor, {
            itemId,
            manufacturingOrderId: moId,
            signedMilli: -releaseQty,
            reason: "ISSUE",
            idempotencyKey: `${idempotencyKey}:reserve`,
          });
        }
        const fresh = await readBalance(tx, itemId);
        const value = consumeValue(fresh.valuePaise, fresh.onHandMilli, quantity);
        const posted = await postMovement(tx, clock, actor, {
          itemId,
          signedMilli: -quantity,
          movementType: "MANUFACTURING_ISSUE",
          sourceType: "MANUFACTURING_ORDER",
          sourceId: moId,
          notes: text(reason, 1000),
          unitCostPaise: averageUnitCost(fresh.valuePaise, fresh.onHandMilli),
          valuePaise: -value,
          idempotencyKey,
          allowNegative: false,
        });
        if (order.status === "RELEASED") {
          await tx.execute("UPDATE manufacturing_orders SET status = 'IN_PROGRESS', updated_at = ? WHERE id = ?", [clock.now(), moId]);
        }
        await rememberOperation(tx, idempotencyKey, "issue", posted.id, clock.now());
        await audit(tx, clock, actor, "inventory.issued", moId, `Issued ${component.sku}`, { itemId, quantityMilli: quantity });
        return posted.id;
      }, { label: "inventory.issue" });
    },

    async returnMaterial(moId: string, itemId: string, quantityMilli: number, reason: string, idempotencyKey: string) {
      const actor = await gate(access, "inventory.operate");
      const quantity = wholeMilli(quantityMilli, "return");
      const note = requiredText(reason, 1000, "reason");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return prior.entityId;
        const issued = await netIssued(tx, moId, itemId);
        if (quantity > issued.qty) reject("errors.inventoryOverReturn", "return");
        const component = await loadItem(tx, itemId, actor);
        assertFraction(quantity, component.allowsFraction);
        const credit = quantity === issued.qty ? issued.value : consumeValue(issued.value, issued.qty, quantity);
        const posted = await postMovement(tx, clock, actor, {
          itemId,
          signedMilli: quantity,
          movementType: "MANUFACTURING_RETURN",
          sourceType: "MANUFACTURING_ORDER",
          sourceId: moId,
          notes: note,
          unitCostPaise: quantity === 0 ? 0 : Math.round((credit * 1000) / quantity),
          valuePaise: credit,
          idempotencyKey,
          allowNegative: false,
        });
        await rememberOperation(tx, idempotencyKey, "return", posted.id, clock.now());
        await audit(tx, clock, actor, "inventory.returned", moId, note, { itemId, quantityMilli: quantity });
        return posted.id;
      }, { label: "inventory.return" });
    },

    async completeManufacturing(moId: string, quantityMilli: number, serial: string | null, notes: string | null, idempotencyKey: string) {
      const actor = await gate(access, "inventory.approve");
      const quantity = wholeMilli(quantityMilli, "complete");
      if (quantity <= 0) reject("errors.invalidQuantity", "complete");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return prior.entityId;
        const order = await moRow(tx, moId);
        if (order.status !== "RELEASED" && order.status !== "IN_PROGRESS") reject("errors.inventoryTransition", order.status);
        const remaining = order.quantity_milli - order.completed_milli;
        if (quantity > remaining) reject("errors.inventoryOverComplete", "complete");
        const serialNumber = text(serial, 40);
        if (serialNumber && quantity !== 1000) reject("errors.inventoryFraction", "one serial is one machine");
        const consumed = await selectOptional(
          tx,
          z.object({ value: column.integer() }),
          `SELECT COALESCE(SUM(-value_paise), 0) AS value FROM stock_movements
           WHERE source_type = 'MANUFACTURING_ORDER' AND source_id = ? AND movement_type IN ('MANUFACTURING_ISSUE', 'MANUFACTURING_RETURN')`,
          [moId],
        );
        const allocated = await selectOptional(
          tx,
          z.object({ value: column.integer() }),
          "SELECT COALESCE(SUM(material_cost_paise), 0) AS value FROM mo_completions WHERE manufacturing_order_id = ?",
          [moId],
        );
        const unallocated = Math.max(0, (consumed?.value ?? 0) - (allocated?.value ?? 0));
        const cost = allocateCompletionCost(unallocated, quantity, remaining);
        const unitCost = quantity === 0 ? 0 : Math.floor((cost * 1000) / quantity);
        const posted = await postMovement(tx, clock, actor, {
          itemId: order.finished_item_id,
          signedMilli: quantity,
          movementType: "PRODUCTION_RECEIPT",
          sourceType: "MANUFACTURING_ORDER",
          sourceId: moId,
          notes: text(notes, 1000),
          unitCostPaise: unitCost,
          valuePaise: cost,
          idempotencyKey,
          allowNegative: false,
        });
        const completionId = clock.ulid();
        const now = clock.now();
        await tx.execute(
          `INSERT INTO mo_completions (
             id, manufacturing_order_id, quantity_milli, serial_number, notes, material_cost_paise, movement_id, user_id, completed_at, idempotency_key
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [completionId, moId, quantity, serialNumber, text(notes, 1000), cost, posted.id, actor?.id ?? null, now, `${idempotencyKey}:done`],
        );
        if (serialNumber) {
          await tx.execute(
            `INSERT INTO finished_serials (id, serial_number, item_id, manufacturing_order_id, completion_id, status, notes, created_at)
             VALUES (?, ?, ?, ?, ?, 'IN_STOCK', ?, ?)`,
            [clock.ulid(), serialNumber, order.finished_item_id, moId, completionId, text(notes, 1000), now],
          );
        }
        const completed = order.completed_milli + quantity;
        const done = completed === order.quantity_milli;
        await tx.execute(
          "UPDATE manufacturing_orders SET completed_milli = ?, status = ?, updated_at = ?, updated_by = ? WHERE id = ?",
          [completed, done ? "COMPLETED" : "IN_PROGRESS", now, actor?.id ?? null, moId],
        );
        if (done) await releaseAll(tx, actor, moId);
        await rememberOperation(tx, idempotencyKey, "complete", completionId, now);
        await audit(tx, clock, actor, "inventory.mo_completed", moId, order.order_number, { quantityMilli: quantity, materialCostPaise: cost });
        return completionId;
      }, { label: "inventory.complete" });
    },

    async getManufacturingOrder(id: string) {
      const actor = await view();
      return db.transaction((tx) => presentOrder(tx, actor, id), { label: "inventory.mo" });
    },

    async listManufacturingOrders() {
      await view();
      return db.transaction(
        (tx) =>
          selectRows(
            tx,
            z.object({
              id: column.text(),
              order_number: column.text(),
              sku: column.text(),
              name: column.text(),
              quantity_milli: column.milli(),
              completed_milli: column.milli(),
              status: column.text(),
              priority: column.text(),
              expected_completion: column.text().nullable(),
            }),
            `SELECT o.id, o.order_number, i.sku, i.name, o.quantity_milli, o.completed_milli, o.status, o.priority, o.expected_completion
             FROM manufacturing_orders o JOIN inventory_items i ON i.id = o.finished_item_id
             ORDER BY o.created_at DESC`,
          ),
        { label: "inventory.mo.list" },
      );
    },

    async createRequirement(input: { itemId: string; quantityMilli: number; reason: string; manufacturingOrderId: string | null; priority: "LOW" | "NORMAL" | "HIGH" | "URGENT" }) {
      const actor = await gate(access, "inventory.operate");
      const quantity = wholeMilli(input.quantityMilli, "requirement");
      const reason = requiredText(input.reason, 200, "reason");
      return db.transaction(async (tx) => {
        const item = await loadItem(tx, input.itemId, actor);
        assertFraction(quantity, item.allowsFraction);
        const number = await nextCounter(tx, "PR", "PR", 6);
        const id = clock.ulid();
        const now = clock.now();
        await tx.execute(
          `INSERT INTO purchase_requirements (id, requirement_number, status, priority, notes, created_at, created_by)
           VALUES (?, ?, 'OPEN', ?, NULL, ?, ?)`,
          [id, number, input.priority, now, actor?.id ?? null],
        );
        await tx.execute(
          `INSERT INTO purchase_requirement_lines (id, requirement_id, item_id, quantity_milli, reason, manufacturing_order_id, supplier_id, estimated_price_paise, lead_time_days)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [clock.ulid(), id, input.itemId, quantity, reason, input.manufacturingOrderId, item.preferredSupplierId, item.estimatedCostPaise, item.leadTimeDays],
        );
        await audit(tx, clock, actor, "inventory.requirement", id, number, { itemId: input.itemId, quantityMilli: quantity });
        return id;
      }, { label: "inventory.requirement" });
    },

    async listRequirements() {
      await view();
      return db.transaction(
        (tx) =>
          selectRows(
            tx,
            z.object({
              id: column.text(),
              requirement_number: column.text(),
              status: column.text(),
              priority: column.text(),
              item_id: column.text(),
              sku: column.text(),
              name: column.text(),
              quantity_milli: column.milli(),
              reason: column.text(),
              supplier_name: column.text().nullable(),
            }),
            `SELECT r.id, r.requirement_number, r.status, r.priority, l.item_id, i.sku, i.name, l.quantity_milli, l.reason, s.name AS supplier_name
             FROM purchase_requirements r
             JOIN purchase_requirement_lines l ON l.requirement_id = r.id
             JOIN inventory_items i ON i.id = l.item_id
             LEFT JOIN suppliers s ON s.id = l.supplier_id
             ORDER BY r.created_at DESC`,
          ),
        { label: "inventory.requirements.list" },
      );
    },

    async savePurchaseOrder(input: {
      id?: string | null;
      supplierId: string;
      orderDate: string;
      expectedDate: string | null;
      notes: string | null;
      lines: PoLineInput[];
    }) {
      const actor = await gate(access, "inventory.operate");
      if (input.lines.length === 0) reject("errors.validation", "a purchase order needs a line");
      return db.transaction(async (tx) => {
        const now = clock.now();
        let id = input.id ?? null;
        if (id) {
          const current = await selectOptional(tx, z.object({ status: column.text() }), "SELECT status FROM purchase_orders WHERE id = ?", [id]);
          if (!current) reject("errors.inventoryNotFound", "purchase order");
          if (current.status !== "DRAFT") reject("errors.inventoryClosed", current.status);
          await tx.execute("DELETE FROM purchase_order_lines WHERE purchase_order_id = ?", [id]);
        } else {
          id = clock.ulid();
          const number = await nextCounter(tx, "PO", "PO", 6);
          await tx.execute(
            `INSERT INTO purchase_orders (
               id, order_number, supplier_id, order_date, expected_date, status, notes, subtotal_paise, tax_paise, total_paise,
               created_at, updated_at, created_by, updated_by
             ) VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, 0, 0, 0, ?, ?, ?, ?)`,
            [id, number, input.supplierId, input.orderDate, input.expectedDate, text(input.notes, 2000), now, now, actor?.id ?? null, actor?.id ?? null],
          );
        }
        let subtotal = 0;
        let tax = 0;
        let lineNo = 1;
        for (const line of input.lines) {
          if (!GST.has(line.gstRateBp)) reject("errors.invalidTaxRate", "gst");
          const item = await loadItem(tx, line.itemId, actor);
          const quantity = wholeMilli(line.quantityMilli, "po qty");
          assertFraction(quantity, item.allowsFraction);
          const price = wholeMilli(line.unitPricePaise, "price");
          const lineSubtotal = extendedCost(price, quantity);
          const lineTax = shareBasisPoints(lineSubtotal, line.gstRateBp);
          subtotal += lineSubtotal;
          tax += lineTax;
          await tx.execute(
            `INSERT INTO purchase_order_lines (id, purchase_order_id, line_no, item_id, quantity_milli, received_milli, unit_price_paise, gst_rate_bp, notes)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            [clock.ulid(), id, lineNo, line.itemId, quantity, price, line.gstRateBp, text(line.notes, 500)],
          );
          lineNo += 1;
        }
        await tx.execute(
          "UPDATE purchase_orders SET supplier_id = ?, order_date = ?, expected_date = ?, notes = ?, subtotal_paise = ?, tax_paise = ?, total_paise = ?, updated_at = ? WHERE id = ?",
          [input.supplierId, input.orderDate, input.expectedDate, text(input.notes, 2000), subtotal, tax, subtotal + tax, now, id],
        );
        await audit(tx, clock, actor, "inventory.po_saved", id, "Saved purchase order", { totalPaise: subtotal + tax });
        return id;
      }, { label: "inventory.po.save" });
    },

    async issuePurchaseOrder(id: string) {
      const actor = await gate(access, "inventory.approve");
      return db.transaction(async (tx) => {
        const order = await selectOptional(tx, z.object({ status: column.text(), order_number: column.text() }), "SELECT status, order_number FROM purchase_orders WHERE id = ?", [id]);
        if (!order) reject("errors.inventoryNotFound", "purchase order");
        assertPoTransition(order.status as PoStatus, "ISSUED");
        await tx.execute("UPDATE purchase_orders SET status = 'ISSUED', updated_at = ?, updated_by = ? WHERE id = ?", [clock.now(), actor?.id ?? null, id]);
        await audit(tx, clock, actor, "inventory.po_issued", id, order.order_number, {});
        return id;
      }, { label: "inventory.po.issue" });
    },

    async receivePurchaseOrder(
      id: string,
      lines: readonly { lineId: string; quantityMilli: number; unitCostPaise: number | null }[],
      idempotencyKey: string,
      notes: string | null,
    ) {
      const actor = await gate(access, "inventory.operate");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return prior.entityId;
        const order = await selectOptional(
          tx,
          z.object({ status: column.text(), supplier_id: column.text() }),
          "SELECT status, supplier_id FROM purchase_orders WHERE id = ?",
          [id],
        );
        if (!order) reject("errors.inventoryNotFound", "purchase order");
        if (order.status !== "ISSUED" && order.status !== "PARTIALLY_RECEIVED") reject("errors.inventoryTransition", order.status);
        const receiptId = clock.ulid();
        const now = clock.now();
        await tx.execute(
          "INSERT INTO goods_receipts (id, purchase_order_id, received_at, user_id, notes, idempotency_key) VALUES (?, ?, ?, ?, ?, ?)",
          [receiptId, id, now, actor?.id ?? null, text(notes, 1000), idempotencyKey],
        );
        for (const line of lines) {
          const quantity = wholeMilli(line.quantityMilli, "receipt");
          if (quantity === 0) continue;
          const poLine = await selectOptional(
            tx,
            z.object({
              id: column.text(),
              item_id: column.text(),
              quantity_milli: column.milli(),
              received_milli: column.milli(),
              unit_price_paise: column.integer(),
            }),
            "SELECT id, item_id, quantity_milli, received_milli, unit_price_paise FROM purchase_order_lines WHERE id = ? AND purchase_order_id = ?",
            [line.lineId, id],
          );
          if (!poLine) reject("errors.inventoryNotFound", "purchase line");
          if (poLine.received_milli + quantity > poLine.quantity_milli) reject("errors.inventoryOverReceipt", poLine.id);
          const item = await loadItem(tx, poLine.item_id, actor);
          assertFraction(quantity, item.allowsFraction);
          const unitCost = line.unitCostPaise === null ? poLine.unit_price_paise : wholeMilli(line.unitCostPaise, "cost");
          const value = extendedCost(unitCost, quantity);
          const posted = await postMovement(tx, clock, actor, {
            itemId: poLine.item_id,
            signedMilli: quantity,
            movementType: "PURCHASE_RECEIPT",
            sourceType: "GOODS_RECEIPT",
            sourceId: receiptId,
            notes: text(notes, 1000),
            unitCostPaise: unitCost,
            valuePaise: value,
            idempotencyKey: `${idempotencyKey}:${poLine.id}`,
            allowNegative: false,
          });
          await tx.execute("UPDATE purchase_order_lines SET received_milli = received_milli + ? WHERE id = ?", [quantity, poLine.id]);
          await tx.execute(
            "UPDATE inventory_items SET last_purchase_price_paise = ?, updated_at = ? WHERE id = ?",
            [unitCost, now, poLine.item_id],
          );
          await tx.execute(
            `INSERT INTO goods_receipt_lines (id, receipt_id, purchase_order_line_id, item_id, quantity_milli, unit_cost_paise, movement_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [clock.ulid(), receiptId, poLine.id, poLine.item_id, quantity, unitCost, posted.id],
          );
        }
        const open = await selectOptional(
          tx,
          z.object({ n: column.integer() }),
          "SELECT COUNT(*) AS n FROM purchase_order_lines WHERE purchase_order_id = ? AND received_milli < quantity_milli",
          [id],
        );
        const status = (open?.n ?? 0) === 0 ? "RECEIVED" : "PARTIALLY_RECEIVED";
        assertPoTransition(order.status, status);
        await tx.execute("UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?", [status, now, id]);
        await rememberOperation(tx, idempotencyKey, "receipt", receiptId, now);
        await audit(tx, clock, actor, "inventory.received", id, "Goods received", { receiptId, status });
        return receiptId;
      }, { label: "inventory.receive" });
    },

    async cancelPurchaseOrder(id: string) {
      const actor = await gate(access, "inventory.approve");
      return db.transaction(async (tx) => {
        const order = await selectOptional(tx, z.object({ status: column.text() }), "SELECT status FROM purchase_orders WHERE id = ?", [id]);
        if (!order) reject("errors.inventoryNotFound", "purchase order");
        const received = await selectOptional(
          tx,
          z.object({ n: column.integer() }),
          "SELECT COALESCE(SUM(received_milli), 0) AS n FROM purchase_order_lines WHERE purchase_order_id = ?",
          [id],
        );
        if ((received?.n ?? 0) > 0) reject("errors.inventoryClosed", "received quantities stay on the order");
        assertPoTransition(order.status as PoStatus, "CANCELLED");
        await tx.execute("UPDATE purchase_orders SET status = 'CANCELLED', updated_at = ? WHERE id = ?", [clock.now(), id]);
        await audit(tx, clock, actor, "inventory.po_cancelled", id, "Cancelled purchase order", {});
        return id;
      }, { label: "inventory.po.cancel" });
    },

    async returnToSupplier(receiptLineId: string, quantityMilli: number, reason: string, idempotencyKey: string) {
      const actor = await gate(access, "inventory.approve");
      const quantity = wholeMilli(quantityMilli, "return");
      const note = requiredText(reason, 1000, "reason");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return prior.entityId;
        const line = await selectOptional(
          tx,
          z.object({
            item_id: column.text(),
            quantity_milli: column.milli(),
            unit_cost_paise: column.integer(),
            supplier_id: column.text(),
          }),
          `SELECT l.item_id, l.quantity_milli, l.unit_cost_paise, o.supplier_id
           FROM goods_receipt_lines l
           JOIN goods_receipts r ON r.id = l.receipt_id
           JOIN purchase_orders o ON o.id = r.purchase_order_id
           WHERE l.id = ?`,
          [receiptLineId],
        );
        if (!line) reject("errors.inventoryNotFound", "receipt");
        const returned = await selectOptional(
          tx,
          z.object({ n: column.integer() }),
          "SELECT COALESCE(SUM(quantity_milli), 0) AS n FROM supplier_returns WHERE receipt_line_id = ?",
          [receiptLineId],
        );
        if ((returned?.n ?? 0) + quantity > line.quantity_milli) reject("errors.inventoryOverReturn", "supplier");
        const balance = await readBalance(tx, line.item_id);
        if (quantity > balance.onHandMilli) reject("errors.inventoryNegative", "return");
        const credit = quantity === balance.onHandMilli ? balance.valuePaise : Math.min(extendedCost(line.unit_cost_paise, quantity), balance.valuePaise);
        const posted = await postMovement(tx, clock, actor, {
          itemId: line.item_id,
          signedMilli: -quantity,
          movementType: "SUPPLIER_RETURN",
          sourceType: "SUPPLIER_RETURN",
          sourceId: receiptLineId,
          notes: note,
          unitCostPaise: line.unit_cost_paise,
          valuePaise: -credit,
          idempotencyKey,
          allowNegative: false,
        });
        const id = clock.ulid();
        await tx.execute(
          `INSERT INTO supplier_returns (id, supplier_id, receipt_line_id, item_id, quantity_milli, movement_id, notes, user_id, returned_at, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, line.supplier_id, receiptLineId, line.item_id, quantity, posted.id, note, actor?.id ?? null, clock.now(), idempotencyKey],
        );
        await rememberOperation(tx, idempotencyKey, "supplier-return", id, clock.now());
        await audit(tx, clock, actor, "inventory.supplier_return", line.item_id, note, { quantityMilli: quantity });
        return id;
      }, { label: "inventory.supplier.return" });
    },

    async dispatch(itemId: string, quantityMilli: number, documentId: string | null, serialNumber: string | null, notes: string | null, idempotencyKey: string) {
      const actor = await gate(access, "inventory.approve");
      const quantity = wholeMilli(quantityMilli, "dispatch");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return prior.entityId;
        const item = await loadItem(tx, itemId, actor);
        assertFraction(quantity, item.allowsFraction);
        let serialId: string | null = null;
        if (serialNumber) {
          if (quantity !== 1000) reject("errors.inventoryFraction", "serial dispatch is one machine");
          const serial = await selectOptional(
            tx,
            z.object({ id: column.text(), status: column.text(), item_id: column.text() }),
            "SELECT id, status, item_id FROM finished_serials WHERE serial_number = ?",
            [serialNumber],
          );
          if (!serial || serial.item_id !== itemId || serial.status !== "IN_STOCK") reject("errors.inventoryNotFound", "serial");
          serialId = serial.id;
        }
        const balance = await readBalance(tx, itemId);
        const value = consumeValue(balance.valuePaise, balance.onHandMilli, quantity);
        const posted = await postMovement(tx, clock, actor, {
          itemId,
          signedMilli: -quantity,
          movementType: "SALES_DISPATCH",
          sourceType: "DISPATCH",
          sourceId: documentId ?? itemId,
          notes: text(notes, 1000),
          unitCostPaise: averageUnitCost(balance.valuePaise, balance.onHandMilli),
          valuePaise: -value,
          idempotencyKey,
          allowNegative: false,
        });
        const id = clock.ulid();
        const now = clock.now();
        await tx.execute(
          `INSERT INTO dispatches (id, item_id, quantity_milli, document_id, serial_id, movement_id, notes, user_id, dispatched_at, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, itemId, quantity, documentId, serialId, posted.id, text(notes, 1000), actor?.id ?? null, now, idempotencyKey],
        );
        if (serialId) await tx.execute("UPDATE finished_serials SET status = 'DISPATCHED', dispatch_id = ? WHERE id = ?", [id, serialId]);
        await rememberOperation(tx, idempotencyKey, "dispatch", id, now);
        await audit(tx, clock, actor, "inventory.dispatched", itemId, "Dispatched finished goods", { quantityMilli: quantity, documentId });
        return id;
      }, { label: "inventory.dispatch" });
    },

    async listPurchaseOrders() {
      await view();
      return db.transaction(
        (tx) =>
          selectRows(
            tx,
            z.object({
              id: column.text(),
              order_number: column.text(),
              supplier_name: column.text(),
              status: column.text(),
              order_date: column.text(),
              expected_date: column.text().nullable(),
              total_paise: column.paise(),
            }),
            `SELECT p.id, p.order_number, s.name AS supplier_name, p.status, p.order_date, p.expected_date, p.total_paise
             FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id ORDER BY p.created_at DESC`,
          ),
        { label: "inventory.po.list" },
      );
    },

    async getPurchaseOrder(id: string) {
      const actor = await view();
      return db.transaction(async (tx) => {
        const order = await selectOptional(
          tx,
          z.object({
            id: column.text(),
            order_number: column.text(),
            supplier_id: column.text(),
            supplier_name: column.text(),
            status: column.text(),
            order_date: column.text(),
            expected_date: column.text().nullable(),
            notes: column.text().nullable(),
            subtotal_paise: column.paise(),
            tax_paise: column.paise(),
            total_paise: column.paise(),
          }),
          `SELECT p.id, p.order_number, p.supplier_id, s.name AS supplier_name, p.status, p.order_date, p.expected_date, p.notes,
                  p.subtotal_paise, p.tax_paise, p.total_paise
           FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = ?`,
          [id],
        );
        if (!order) reject("errors.inventoryNotFound", "purchase order");
        const lines = await selectRows(
          tx,
          z.object({
            id: column.text(),
            item_id: column.text(),
            sku: column.text(),
            name: column.text(),
            unit_code: column.text(),
            quantity_milli: column.milli(),
            received_milli: column.milli(),
            unit_price_paise: column.integer(),
            gst_rate_bp: column.integer(),
          }),
          `SELECT l.id, l.item_id, i.sku, i.name, u.code AS unit_code, l.quantity_milli, l.received_milli, l.unit_price_paise, l.gst_rate_bp
           FROM purchase_order_lines l JOIN inventory_items i ON i.id = l.item_id JOIN inventory_units u ON u.id = i.unit_id
           WHERE l.purchase_order_id = ? ORDER BY l.line_no`,
          [id],
        );
        return {
          ...order,
          supplierId: order.supplier_id,
          supplierName: order.supplier_name,
          orderNumber: order.order_number,
          orderDate: order.order_date,
          expectedDate: order.expected_date,
          subtotalPaise: money(actor, order.subtotal_paise),
          taxPaise: money(actor, order.tax_paise),
          totalPaise: money(actor, order.total_paise),
          lines: lines.map((line) => ({
            id: line.id,
            itemId: line.item_id,
            sku: line.sku,
            name: line.name,
            unitCode: line.unit_code,
            quantityMilli: line.quantity_milli,
            receivedMilli: line.received_milli,
            outstandingMilli: line.quantity_milli - line.received_milli,
            unitPricePaise: money(actor, line.unit_price_paise),
            gstRateBp: line.gst_rate_bp,
          })),
        };
      }, { label: "inventory.po" });
    },

    async suggestions() {
      const actor = await view();
      return db.transaction((tx) => buildSuggestions(tx, actor), { label: "inventory.suggestions" });
    },

    async alerts(today?: string) {
      const actor = await view();
      const day = today ?? clock.today();
      return db.transaction((tx) => buildAlerts(tx, actor, day), { label: "inventory.alerts" });
    },

    async acknowledgeAlert(alertKey: string, note: string | null) {
      const actor = await gate(access, "inventory.view");
      return db.transaction(async (tx) => {
        await tx.execute(
          `INSERT INTO alert_acknowledgements (alert_key, user_id, acknowledged_at, note) VALUES (?, ?, ?, ?)
           ON CONFLICT(alert_key) DO UPDATE SET user_id = excluded.user_id, acknowledged_at = excluded.acknowledged_at, note = excluded.note`,
          [alertKey, actor?.id ?? null, clock.now(), text(note, 500)],
        );
        return alertKey;
      }, { label: "inventory.alert.ack" });
    },

    async overview(today?: string) {
      const actor = await view();
      const day = today ?? clock.today();
      return db.transaction(async (tx) => {
        const counts = await selectOptional(
          tx,
          z.object({
            items: column.integer(),
            raws: column.integer(),
            components: column.integer(),
            finished: column.integer(),
          }),
          `SELECT
             SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS items,
             SUM(CASE WHEN is_active = 1 AND kind = 'RAW_MATERIAL' THEN 1 ELSE 0 END) AS raws,
             SUM(CASE WHEN is_active = 1 AND kind = 'COMPONENT' THEN 1 ELSE 0 END) AS components,
             SUM(CASE WHEN is_active = 1 AND kind = 'FINISHED_MACHINE' THEN 1 ELSE 0 END) AS finished
           FROM inventory_items`,
        );
        const finishedStock = await selectOptional(
          tx,
          z.object({ qty: column.integer(), value: column.integer() }),
          `SELECT COALESCE(SUM(b.on_hand_milli), 0) AS qty, COALESCE(SUM(b.value_paise), 0) AS value
           FROM inventory_balances b JOIN inventory_items i ON i.id = b.item_id WHERE i.kind = 'FINISHED_MACHINE'`,
        );
        const value = await selectOptional(
          tx,
          z.object({ value: column.integer() }),
          "SELECT COALESCE(SUM(value_paise), 0) AS value FROM inventory_balances",
        );
        const orders = await selectOptional(
          tx,
          z.object({ open_mo: column.integer(), open_po: column.integer() }),
          `SELECT
             (SELECT COUNT(*) FROM manufacturing_orders WHERE status IN ('DRAFT','PLANNED','RELEASED','IN_PROGRESS','ON_HOLD')) AS open_mo,
             (SELECT COUNT(*) FROM purchase_orders WHERE status IN ('DRAFT','ISSUED','PARTIALLY_RECEIVED')) AS open_po`,
        );
        const alertRows = await buildAlerts(tx, actor, day);
        return {
          activeItems: counts?.items ?? 0,
          rawMaterials: counts?.raws ?? 0,
          components: counts?.components ?? 0,
          finishedItemCount: counts?.finished ?? 0,
          finishedOnHandMilli: finishedStock?.qty ?? 0,
          lowStock: alertRows.filter((alert) => alert.kind === "LOW_STOCK").length,
          outOfStock: alertRows.filter((alert) => alert.kind === "OUT_OF_STOCK").length,
          manufacturingShortages: alertRows.filter((alert) => alert.kind === "MANUFACTURING_SHORTAGE").length,
          openManufacturingOrders: orders?.open_mo ?? 0,
          openPurchaseOrders: orders?.open_po ?? 0,
          overduePurchaseOrders: alertRows.filter((alert) => alert.kind === "OVERDUE_PURCHASE").length,
          onHandValuePaise: money(actor, value?.value ?? 0),
          alertCount: alertRows.length,
        };
      }, { label: "inventory.overview" });
    },

    async listMovements(filter: { itemId?: string; movementType?: string; sourceId?: string; limit?: number } = {}) {
      const actor = await view();
      const where = ["1 = 1"];
      const params: (string | number)[] = [];
      if (filter.itemId) {
        where.push("m.item_id = ?");
        params.push(filter.itemId);
      }
      if (filter.movementType) {
        where.push("m.movement_type = ?");
        params.push(filter.movementType);
      }
      if (filter.sourceId) {
        where.push("m.source_id = ?");
        params.push(filter.sourceId);
      }
      return db.transaction(async (tx) => {
        const rows = await selectRows(
          tx,
          z.object({
            id: column.text(),
            item_id: column.text(),
            sku: column.text(),
            name: column.text(),
            signed_milli: column.integer(),
            movement_type: column.text(),
            source_type: column.text(),
            source_id: column.text(),
            occurred_at: column.text(),
            user_id: column.text().nullable(),
            notes: column.text().nullable(),
            unit_cost_paise: column.integer(),
            value_paise: column.integer(),
          }),
          `SELECT m.id, m.item_id, i.sku, i.name, m.signed_milli, m.movement_type, m.source_type, m.source_id, m.occurred_at,
                  m.user_id, m.notes, m.unit_cost_paise, m.value_paise
           FROM stock_movements m JOIN inventory_items i ON i.id = m.item_id
           WHERE ${where.join(" AND ")} ORDER BY m.created_at DESC LIMIT ?`,
          [...params, filter.limit ?? 100],
        );
        return rows.map((row) => ({
          id: row.id,
          itemId: row.item_id,
          sku: row.sku,
          name: row.name,
          signedMilli: row.signed_milli,
          movementType: row.movement_type,
          sourceType: row.source_type,
          sourceId: row.source_id,
          occurredAt: row.occurred_at,
          userId: row.user_id,
          notes: row.notes,
          unitCostPaise: money(actor, row.unit_cost_paise),
          valuePaise: money(actor, row.value_paise),
        }));
      }, { label: "inventory.movements" });
    },

    async integrity() {
      await gate(access, "inventory.approve");
      return db.transaction(async (tx) => {
        const rows = await selectRows(
          tx,
          z.object({
            item_id: column.text(),
            cached_on_hand: column.integer(),
            ledger_on_hand: column.integer(),
            cached_reserved: column.integer(),
            ledger_reserved: column.integer(),
          }),
          `SELECT item_id, cached_on_hand, ledger_on_hand, cached_reserved, ledger_reserved
           FROM inventory_balance_check
           WHERE cached_on_hand <> ledger_on_hand OR cached_reserved <> ledger_reserved`,
        );
        return { ok: rows.length === 0, mismatches: rows };
      }, { label: "inventory.integrity" });
    },

    async previewImport(csvText: string) {
      await gate(access, "inventory.master");
      return db.transaction((tx) => readImport(tx, csvText), { label: "inventory.import.preview" });
    },

    async commitImport(csvText: string, idempotencyKey: string) {
      const actor = await gate(access, "inventory.master");
      return db.transaction(async (tx) => {
        const prior = await findOperation(tx, idempotencyKey);
        if (prior) return { created: 0, replayed: true };
        const preview = await readImport(tx, csvText);
        if (preview.issues.length > 0) reject("errors.inventoryImport", "preview has errors");
        for (const row of preview.rows) {
          const id = clock.ulid();
          const now = clock.now();
          await tx.execute(
            `INSERT INTO inventory_items (
               id, sku, name, description, category_id, kind, unit_id, is_active, track_stock, allow_negative, is_manufactured,
               preferred_supplier_id, estimated_cost_paise, moq_milli, order_multiple_milli, min_stock_milli, reorder_point_milli,
               target_stock_milli, reorder_qty_milli, location_id, purchase_factor_milli, created_at, updated_at, created_by, updated_by
             ) VALUES (?, ?, ?, NULL, ?, ?, ?, 1, 1, 0, ?, ?, ?, 0, 0, ?, ?, 0, 0, ?, 1000, ?, ?, ?, ?)`,
            [
              id, row.sku, row.name, row.categoryId, row.kind, row.unitId, row.kind === "FINISHED_MACHINE" ? 1 : 0,
              row.supplierId, row.unitCostPaise, row.minMilli, row.reorderMilli, row.locationId, now, now, actor?.id ?? null, actor?.id ?? null,
            ],
          );
          await writeBalance(tx, id, { onHandMilli: 0, reservedMilli: 0, valuePaise: 0 }, now);
          if (row.quantityMilli > 0) {
            const value = extendedCost(row.unitCostPaise ?? 0, row.quantityMilli);
            await postMovement(tx, clock, actor, {
              itemId: id,
              signedMilli: row.quantityMilli,
              movementType: "OPENING_BALANCE",
              sourceType: "OPENING",
              sourceId: id,
              notes: "CSV import",
              unitCostPaise: row.unitCostPaise ?? 0,
              valuePaise: value,
              idempotencyKey: `${idempotencyKey}:${row.sku}`,
              allowNegative: false,
            });
          }
        }
        await rememberOperation(tx, idempotencyKey, "import", idempotencyKey, clock.now());
        await audit(tx, clock, actor, "inventory.imported", idempotencyKey, "Imported inventory", { rows: preview.rows.length });
        return { created: preview.rows.length, replayed: false };
      }, { label: "inventory.import" });
    },

    async exportValuation() {
      const actor = await gate(access, "inventory.approve");
      const items = await this.listItems({ active: true, limit: 5000 });
      return toCsv(
        ["sku", "name", "kind", "on_hand", "reserved", "available", "incoming", "unit_cost_paise", "value_paise"],
        items.map((item) => [
          item.sku,
          item.name,
          item.kind,
          item.onHandMilli / 1000,
          item.reservedMilli / 1000,
          item.availableMilli / 1000,
          item.incomingMilli / 1000,
          actor ? item.unitCostPaise : "",
          actor ? item.valuePaise : "",
        ]),
      );
    },
  };

  async function postOpening(tx: SqlExecutor, actor: Actor | null, itemId: string, allowsFraction: boolean, opening: OpeningInput): Promise<void> {
    const quantity = wholeMilli(opening.quantityMilli, "opening");
    assertFraction(quantity, allowsFraction);
    const existing = await selectOptional(
      tx,
      z.object({ id: column.text() }),
      "SELECT id FROM stock_movements WHERE item_id = ? AND movement_type = 'OPENING_BALANCE'",
      [itemId],
    );
    if (existing) reject("errors.inventoryClosed", "opening balance already exists");
    const cost = wholeMilli(opening.unitCostPaise, "cost");
    const note = requiredText(opening.note, 1000, "note");
    await postMovement(tx, clock, actor, {
      itemId,
      signedMilli: quantity,
      movementType: "OPENING_BALANCE",
      sourceType: "OPENING",
      sourceId: itemId,
      notes: note,
      unitCostPaise: cost,
      valuePaise: extendedCost(cost, quantity),
      idempotencyKey: opening.idempotencyKey,
      allowNegative: false,
    });
    await rememberOperation(tx, opening.idempotencyKey, "opening", itemId, clock.now());
    await audit(tx, clock, actor, "inventory.opening", itemId, note, { quantityMilli: quantity, unitCostPaise: cost });
  }

  async function moRow(tx: SqlExecutor, id: string) {
    const order = await selectOptional(
      tx,
      z.object({
        id: column.text(),
        order_number: column.text(),
        finished_item_id: column.text(),
        quantity_milli: column.milli(),
        completed_milli: column.milli(),
        status: column.text(),
        bom_revision_id: column.text().nullable(),
      }),
      "SELECT id, order_number, finished_item_id, quantity_milli, completed_milli, status, bom_revision_id FROM manufacturing_orders WHERE id = ?",
      [id],
    );
    if (!order) reject("errors.inventoryNotFound", "manufacturing order");
    return { ...order, status: order.status as MoStatus };
  }

  async function releaseAll(tx: SqlExecutor, actor: Actor | null, moId: string): Promise<void> {
    const lines = await selectRows(
      tx,
      z.object({ item_id: column.text() }),
      "SELECT item_id FROM mo_requirements WHERE manufacturing_order_id = ?",
      [moId],
    );
    for (const line of lines) {
      const reserved = await reservedFor(tx, moId, line.item_id);
      if (reserved > 0) {
        await changeReserved(tx, clock, actor, {
          itemId: line.item_id,
          manufacturingOrderId: moId,
          signedMilli: -reserved,
          reason: "RELEASE",
          idempotencyKey: clock.ulid(),
        });
      }
    }
  }

  async function compareRequirements(tx: SqlExecutor, actor: Actor | null, finishedItemId: string, quantity: number, moId: string | null) {
    const totals = moId
      ? new Map(
          (
            await selectRows(
              tx,
              z.object({ item_id: column.text(), quantity_milli: column.milli() }),
              "SELECT item_id, quantity_milli FROM mo_requirements WHERE manufacturing_order_id = ?",
              [moId],
            )
          ).map((row) => [row.item_id, row.quantity_milli] as const),
        )
      : await requirementMap(tx, finishedItemId, quantity);
    const lines = [];
    for (const [itemId, required] of totals) {
      const item = await loadItem(tx, itemId, actor);
      const issued = moId ? await netIssued(tx, moId, itemId) : { qty: 0, value: 0 };
      const reservedHere = moId ? await reservedFor(tx, moId, itemId) : 0;
      const remaining = Math.max(0, required - issued.qty);
      const uncovered = Math.max(0, remaining - reservedHere);
      const shortage = manufacturingShortage(uncovered, item.availableMilli);
      lines.push({
        itemId,
        sku: item.sku,
        name: item.name,
        unitCode: item.unitCode,
        requiredMilli: required,
        onHandMilli: item.onHandMilli,
        reservedMilli: item.reservedMilli,
        availableMilli: item.availableMilli,
        incomingMilli: item.incomingMilli,
        reservedHereMilli: reservedHere,
        issuedMilli: issued.qty,
        shortageMilli: shortage,
        supplierName: item.supplierName,
      });
    }
    return lines;
  }

  async function presentOrder(tx: SqlExecutor, actor: Actor | null, id: string) {
    const order = await selectOptional(
      tx,
      z.object({
        id: column.text(),
        order_number: column.text(),
        finished_item_id: column.text(),
        sku: column.text(),
        name: column.text(),
        quantity_milli: column.milli(),
        completed_milli: column.milli(),
        status: column.text(),
        priority: column.text(),
        planned_start: column.text().nullable(),
        expected_completion: column.text().nullable(),
        customer_id: column.text().nullable(),
        document_id: column.text().nullable(),
        notes: column.text().nullable(),
        bom_revision_id: column.text().nullable(),
      }),
      `SELECT o.id, o.order_number, o.finished_item_id, i.sku, i.name, o.quantity_milli, o.completed_milli, o.status, o.priority,
              o.planned_start, o.expected_completion, o.customer_id, o.document_id, o.notes, o.bom_revision_id
       FROM manufacturing_orders o JOIN inventory_items i ON i.id = o.finished_item_id WHERE o.id = ?`,
      [id],
    );
    if (!order) reject("errors.inventoryNotFound", "manufacturing order");
    const lines = order.bom_revision_id ? await compareRequirements(tx, actor, order.finished_item_id, order.quantity_milli, id) : await compareRequirements(tx, actor, order.finished_item_id, order.quantity_milli, null).catch(() => []);
    const cost = await selectOptional(
      tx,
      z.object({ planned: column.integer(), actual: column.integer() }),
      `SELECT
         COALESCE((SELECT SUM(material_cost_paise) FROM mo_completions WHERE manufacturing_order_id = ?), 0) AS actual,
         COALESCE((SELECT SUM(-value_paise) FROM stock_movements WHERE source_type = 'MANUFACTURING_ORDER' AND source_id = ? AND movement_type IN ('MANUFACTURING_ISSUE','MANUFACTURING_RETURN')), 0) AS planned`,
      [id, id],
    );
    return {
      id: order.id,
      orderNumber: order.order_number,
      finishedItemId: order.finished_item_id,
      sku: order.sku,
      name: order.name,
      quantityMilli: order.quantity_milli,
      completedMilli: order.completed_milli,
      status: order.status,
      priority: order.priority,
      plannedStart: order.planned_start,
      expectedCompletion: order.expected_completion,
      customerId: order.customer_id,
      documentId: order.document_id,
      notes: order.notes,
      bomRevisionId: order.bom_revision_id,
      lines,
      netConsumedPaise: money(actor, cost?.planned ?? 0),
      allocatedPaise: money(actor, cost?.actual ?? 0),
    };
  }

  async function demandByItem(tx: SqlExecutor): Promise<Map<string, number>> {
    const rows = await selectRows(
      tx,
      z.object({ item_id: column.text(), remaining: column.integer(), reserved: column.integer() }),
      `SELECT r.item_id,
              SUM(CASE WHEN r.quantity_milli > COALESCE(net.qty, 0) THEN r.quantity_milli - COALESCE(net.qty, 0) ELSE 0 END) AS remaining,
              MAX(COALESCE(res.qty, 0)) AS reserved
       FROM mo_requirements r
       JOIN manufacturing_orders o ON o.id = r.manufacturing_order_id
       LEFT JOIN (
         SELECT source_id, item_id, SUM(-signed_milli) AS qty
         FROM stock_movements
         WHERE source_type = 'MANUFACTURING_ORDER' AND movement_type IN ('MANUFACTURING_ISSUE', 'MANUFACTURING_RETURN')
         GROUP BY source_id, item_id
       ) net ON net.source_id = r.manufacturing_order_id AND net.item_id = r.item_id
       LEFT JOIN (
         SELECT e.item_id, SUM(e.signed_milli) AS qty
         FROM reservation_entries e
         JOIN manufacturing_orders mo ON mo.id = e.manufacturing_order_id
         WHERE mo.status IN ('RELEASED', 'IN_PROGRESS', 'ON_HOLD')
         GROUP BY e.item_id
       ) res ON res.item_id = r.item_id
       WHERE o.status IN ('RELEASED', 'IN_PROGRESS', 'ON_HOLD')
       GROUP BY r.item_id`,
    );
    return new Map(rows.map((row) => [row.item_id, Math.max(0, row.remaining - row.reserved)]));
  }

  async function buildSuggestions(tx: SqlExecutor, actor: Actor | null) {
    const demand = await demandByItem(tx);
    const items = await selectRows(tx, itemRow, `${ITEM_SELECT} WHERE i.is_active = 1 AND i.track_stock = 1 ORDER BY i.sku`);
    return items.flatMap((row) => {
      const item = presentItem(row, actor);
      const uncovered = demand.get(item.id) ?? 0;
      const shortage = manufacturingShortage(uncovered, item.availableMilli);
      const need = netPurchaseNeed(uncovered, item.targetStockMilli, item.availableMilli, item.incomingMilli);
      const recommended = suggestOrder(need, item.moqMilli, item.orderMultipleMilli);
      if (recommended <= 0 && shortage <= 0) return [];
      return [{
        itemId: item.id,
        sku: item.sku,
        name: item.name,
        unitCode: item.unitCode,
        shortageMilli: shortage,
        recommendedMilli: recommended,
        supplierName: item.supplierName,
        estimatedCostPaise: item.estimatedCostPaise,
        leadTimeDays: item.leadTimeDays,
      }];
    });
  }

  async function buildAlerts(tx: SqlExecutor, actor: Actor | null, today: string) {
    const suggestions = await buildSuggestions(tx, actor);
    const acks = new Set(
      (await selectRows(tx, z.object({ alert_key: column.text() }), "SELECT alert_key FROM alert_acknowledgements")).map((row) => row.alert_key),
    );
    const alerts: {
      key: string;
      kind: string;
      severity: "critical" | "warning" | "info";
      itemId: string | null;
      sku: string | null;
      name: string;
      detail: string;
      acknowledged: boolean;
    }[] = [];
    const items = await selectRows(tx, itemRow, `${ITEM_SELECT} WHERE i.is_active = 1 AND i.track_stock = 1`);
    for (const row of items) {
      const item = presentItem(row, actor);
      if (item.onHandMilli === 0 && item.reorderPointMilli > 0) {
        alerts.push(alert(`out:${item.id}`, "OUT_OF_STOCK", "critical", item, "On hand is zero.", acks));
      } else if (item.reorderPointMilli > 0 && item.availableMilli <= item.reorderPointMilli) {
        alerts.push(alert(`low:${item.id}`, "LOW_STOCK", "warning", item, "Available stock is at or below the reorder point.", acks));
      }
      if (item.isManufactured) {
        const bom = await activeBomLines(tx, item.id);
        if (!bom) alerts.push(alert(`bom:${item.id}`, "MISSING_BOM", "warning", item, "No active bill of materials.", acks));
      }
    }
    for (const suggestion of suggestions) {
      if (suggestion.shortageMilli > 0) {
        alerts.push({
          key: `mfg:${suggestion.itemId}`,
          kind: "MANUFACTURING_SHORTAGE",
          severity: "critical",
          itemId: suggestion.itemId,
          sku: suggestion.sku,
          name: suggestion.name,
          detail: "Unreserved stock does not cover open manufacturing demand.",
          acknowledged: acks.has(`mfg:${suggestion.itemId}`),
        });
      }
      if (suggestion.recommendedMilli > 0) {
        alerts.push({
          key: `buy:${suggestion.itemId}`,
          kind: "PURCHASE_REQUIRED",
          severity: "info",
          itemId: suggestion.itemId,
          sku: suggestion.sku,
          name: suggestion.name,
          detail: suggestion.supplierName ? `Suggested supplier: ${suggestion.supplierName}.` : "No preferred supplier is set.",
          acknowledged: acks.has(`buy:${suggestion.itemId}`),
        });
        if (!suggestion.supplierName) {
          alerts.push({
            key: `supplier:${suggestion.itemId}`,
            kind: "MISSING_SUPPLIER",
            severity: "warning",
            itemId: suggestion.itemId,
            sku: suggestion.sku,
            name: suggestion.name,
            detail: "Replenishment is suggested and no preferred supplier is assigned.",
            acknowledged: acks.has(`supplier:${suggestion.itemId}`),
          });
        }
      }
    }
    const overdue = await selectRows(
      tx,
      z.object({ id: column.text(), order_number: column.text(), name: column.text() }),
      `SELECT p.id, p.order_number, s.name
       FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.status IN ('ISSUED', 'PARTIALLY_RECEIVED') AND p.expected_date IS NOT NULL AND p.expected_date < ?`,
      [today],
    );
    for (const order of overdue) {
      alerts.push({
        key: `po:${order.id}`,
        kind: "OVERDUE_PURCHASE",
        severity: "warning",
        itemId: null,
        sku: order.order_number,
        name: order.name,
        detail: "Outstanding quantity is past the expected date.",
        acknowledged: acks.has(`po:${order.id}`),
      });
    }
    const broken = await selectRows(
      tx,
      z.object({ item_id: column.text() }),
      "SELECT item_id FROM inventory_balance_check WHERE cached_on_hand <> ledger_on_hand OR cached_reserved <> ledger_reserved",
    );
    for (const row of broken) {
      alerts.push({
        key: `diff:${row.item_id}`,
        kind: "DISCREPANCY",
        severity: "critical",
        itemId: row.item_id,
        sku: null,
        name: "Balance check",
        detail: "The cached balance does not match the stock ledger.",
        acknowledged: acks.has(`diff:${row.item_id}`),
      });
    }
    return alerts;
  }

  function alert(
    key: string,
    kind: string,
    severity: "critical" | "warning" | "info",
    item: InventoryItem,
    detail: string,
    acks: Set<string>,
  ) {
    return { key, kind, severity, itemId: item.id, sku: item.sku, name: item.name, detail, acknowledged: acks.has(key) };
  }

  async function readImport(tx: SqlExecutor, csvText: string) {
    const table = parseCsv(csvText);
    if (table.length === 0) return { issues: [{ line: 1, message: "The file is empty." }], rows: [] as ImportRow[] };
    const header = table[0]?.cells.map((cell) => cell.trim().toLowerCase()) ?? [];
    const index = (name: string) => header.indexOf(name);
    const required = ["item_code", "item_name", "category", "unit"];
    const issues: { line: number; message: string }[] = [];
    for (const name of required) {
      if (index(name) < 0) issues.push({ line: 1, message: `Missing column ${name}.` });
    }
    if (issues.length > 0) return { issues, rows: [] as ImportRow[] };
    const rows: ImportRow[] = [];
    const seen = new Set<string>();
    for (const record of table.slice(1)) {
      const cell = (name: string) => record.cells[index(name)]?.trim() ?? "";
      const sku = cell("item_code").toUpperCase();
      const name = cell("item_name");
      if (!sku || !name) {
        issues.push({ line: record.line, message: "Item code and name are required." });
        continue;
      }
      if (seen.has(sku)) issues.push({ line: record.line, message: "Duplicate item code in the file." });
      seen.add(sku);
      const existing = await selectOptional(tx, z.object({ id: column.text() }), "SELECT id FROM inventory_items WHERE sku = ?", [sku]);
      if (existing) issues.push({ line: record.line, message: "This item code already exists and was not changed." });
      const category = await selectOptional(
        tx,
        z.object({ id: column.text(), kind: column.text() }),
        "SELECT id, kind FROM inventory_categories WHERE code = ? OR kind = ?",
        [cell("category").toUpperCase(), cell("category").toUpperCase()],
      );
      const unit = await selectOptional(
        tx,
        z.object({ id: column.text(), allows_fraction: column.boolean() }),
        "SELECT id, allows_fraction FROM inventory_units WHERE code = ?",
        [cell("unit").toUpperCase()],
      );
      if (!category) issues.push({ line: record.line, message: "Unknown category." });
      if (!unit) issues.push({ line: record.line, message: "Unknown unit." });
      let quantityMilli = 0;
      let unitCostPaise: number | null = null;
      const qtyText = index("opening_quantity") >= 0 ? cell("opening_quantity") : "";
      const costText = index("unit_cost") >= 0 ? cell("unit_cost") : "";
      if (qtyText) {
        if (!/^\d+(\.\d{1,3})?$/.test(qtyText)) issues.push({ line: record.line, message: "Opening quantity is not a valid number." });
        else {
          const [whole = "0", fraction = ""] = qtyText.split(".");
          quantityMilli = Number(whole) * 1000 + Number(fraction.padEnd(3, "0"));
          if (unit && !unit.allows_fraction && quantityMilli % 1000 !== 0) issues.push({ line: record.line, message: "This unit does not allow fractions." });
        }
      }
      if (costText) {
        if (!/^\d+(\.\d{1,2})?$/.test(costText)) issues.push({ line: record.line, message: "Unit cost is not a valid amount." });
        else {
          const [whole = "0", fraction = ""] = costText.split(".");
          unitCostPaise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
        }
      }
      const reorderText = index("reorder_point") >= 0 ? cell("reorder_point") : "";
      const minText = index("minimum_stock") >= 0 ? cell("minimum_stock") : "";
      const reorderMilli = reorderText ? Math.round(Number(reorderText) * 1000) : 0;
      const minMilli = minText ? Math.round(Number(minText) * 1000) : 0;
      let supplierId: string | null = null;
      const supplierName = index("supplier") >= 0 ? cell("supplier") : "";
      if (supplierName) {
        const supplier = await selectOptional(tx, z.object({ id: column.text() }), "SELECT id FROM suppliers WHERE name = ?", [supplierName]);
        if (!supplier) issues.push({ line: record.line, message: "Supplier was not found." });
        else supplierId = supplier.id;
      }
      let locationId: string | null = null;
      const locationCode = index("location") >= 0 ? cell("location") : "";
      if (locationCode) {
        const location = await selectOptional(tx, z.object({ id: column.text() }), "SELECT id FROM inventory_locations WHERE code = ?", [locationCode.toUpperCase()]);
        if (!location) issues.push({ line: record.line, message: "Location was not found." });
        else locationId = location.id;
      }
      if (category && unit) {
        rows.push({
          sku,
          name,
          categoryId: category.id,
          kind: category.kind,
          unitId: unit.id,
          quantityMilli,
          unitCostPaise,
          reorderMilli: Number.isSafeInteger(reorderMilli) ? reorderMilli : 0,
          minMilli: Number.isSafeInteger(minMilli) ? minMilli : 0,
          supplierId,
          locationId,
        });
      }
    }
    return { issues, rows };
  }
}

interface ImportRow {
  sku: string;
  name: string;
  categoryId: string;
  kind: string;
  unitId: string;
  quantityMilli: number;
  unitCostPaise: number | null;
  reorderMilli: number;
  minMilli: number;
  supplierId: string | null;
  locationId: string | null;
}

export type InventoryService = ReturnType<typeof createInventoryService>;
