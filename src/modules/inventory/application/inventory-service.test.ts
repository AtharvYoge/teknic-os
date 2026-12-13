import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createServices } from "@/app/services";
import { column, selectOptional, selectRows } from "@/core/database";
import { createUlid } from "@/core/ids";
import { emptyCompanyInput, termsForEveryType } from "@/modules/company";
import { emptyCustomerInput } from "@/modules/customers";
import { fixedAccess, type Actor } from "@/modules/identity/access";
import { emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import { createInventoryService } from "./inventory-service";
import type { ItemInput } from "../domain/model";

const clock = {
  ulid: createUlid,
  now: () => "2030-04-01T09:30:00.000Z",
  today: () => "2030-04-02",
};

function owner(): Actor {
  return { id: createUlid(), displayName: "Sample Owner", role: "OWNER", active: true };
}

function staff(): Actor {
  return { id: createUlid(), displayName: "Sample Staff", role: "STAFF", active: true };
}

async function ids(db: ReturnType<typeof createMigratedDatabase>) {
  const category = await selectOptional(db, z.object({ id: column.text() }), "SELECT id FROM inventory_categories WHERE code = 'COMP'");
  const raw = await selectOptional(db, z.object({ id: column.text() }), "SELECT id FROM inventory_categories WHERE code = 'RAW'");
  const finished = await selectOptional(db, z.object({ id: column.text() }), "SELECT id FROM inventory_categories WHERE code = 'FG'");
  const cons = await selectOptional(db, z.object({ id: column.text() }), "SELECT id FROM inventory_categories WHERE code = 'CONS'");
  const piece = await selectOptional(db, z.object({ id: column.text() }), "SELECT id FROM inventory_units WHERE code = 'PCS'");
  const litre = await selectOptional(db, z.object({ id: column.text() }), "SELECT id FROM inventory_units WHERE code = 'L'");
  const metre = await selectOptional(db, z.object({ id: column.text() }), "SELECT id FROM inventory_units WHERE code = 'M'");
  if (!category || !raw || !finished || !cons || !piece || !litre || !metre) throw new Error("seed missing");
  return {
    component: category.id,
    raw: raw.id,
    finished: finished.id,
    consumable: cons.id,
    piece: piece.id,
    litre: litre.id,
    metre: metre.id,
  };
}

function item(categoryId: string, unitId: string, name: string, extra: Partial<ItemInput> = {}): ItemInput {
  return {
    sku: null,
    name,
    description: null,
    categoryId,
    subcategory: null,
    unitId,
    manufacturer: null,
    manufacturerPartNumber: null,
    modelNumber: null,
    specification: null,
    brand: null,
    barcode: null,
    hsnSac: null,
    notes: null,
    isActive: true,
    trackStock: true,
    allowNegative: false,
    isManufactured: false,
    preferredSupplierId: null,
    estimatedCostPaise: 10000,
    gstRateBp: 1800,
    leadTimeDays: 7,
    moqMilli: 0,
    orderMultipleMilli: 0,
    minStockMilli: 0,
    reorderPointMilli: 0,
    targetStockMilli: 0,
    reorderQtyMilli: 0,
    locationId: null,
    bin: null,
    productId: null,
    purchaseUnitId: null,
    purchaseFactorMilli: 1000,
    ...extra,
  };
}

describe("inventory manufacturing system", () => {
  it("runs the standalone consumable path and resolves the low-stock alert", async () => {
    const db = createMigratedDatabase();
    const inventory = createInventoryService(db, fixedAccess(owner()), clock);
    const seed = await ids(db);
    const oil = await inventory.createItem(
      item(seed.consumable, seed.litre, "Cutting oil", { reorderPointMilli: 5000, targetStockMilli: 20000 }),
      { quantityMilli: 20000, unitCostPaise: 15000, note: "Opening drum", idempotencyKey: createUlid() },
    );
    expect(oil.onHandMilli).toBe(20000);
    expect(oil.sku.startsWith("CONS-")).toBe(true);
    await inventory.adjust(oil.id, "OUT", 16000, 0, "Workshop use", createUlid());
    const low = await inventory.getItem(oil.id);
    expect(low.onHandMilli).toBe(4000);
    expect(low.availableMilli).toBe(4000);
    expect((await inventory.alerts("2030-04-02")).some((alert) => alert.kind === "LOW_STOCK" && alert.itemId === oil.id)).toBe(true);
    const supplierId = await inventory.saveSupplier({
      code: "SYN-OIL",
      name: "Sample Oil Supplier",
      contactName: null,
      phone: null,
      email: null,
      address: null,
      gstin: null,
      stateCode: null,
      paymentTerms: null,
      leadTimeDays: 3,
      notes: null,
      isActive: true,
    });
    const po = await inventory.savePurchaseOrder({
      supplierId,
      orderDate: "2030-04-02",
      expectedDate: "2030-04-05",
      notes: null,
      lines: [{ itemId: oil.id, quantityMilli: 15000, unitPricePaise: 16000, gstRateBp: 1800, notes: null }],
    });
    await inventory.issuePurchaseOrder(po);
    const issued = await inventory.getPurchaseOrder(po);
    const line = issued.lines[0];
    if (!line) throw new Error("line");
    expect(issued.status).toBe("ISSUED");
    expect((await inventory.getItem(oil.id)).incomingMilli).toBe(15000);
    expect((await inventory.getItem(oil.id)).onHandMilli).toBe(4000);
    await inventory.receivePurchaseOrder(po, [{ lineId: line.id, quantityMilli: 15000, unitCostPaise: 16000 }], createUlid(), null);
    const restored = await inventory.getItem(oil.id);
    expect(restored.onHandMilli).toBe(19000);
    expect(restored.incomingMilli).toBe(0);
    expect((await inventory.alerts("2030-04-02")).some((alert) => alert.kind === "LOW_STOCK" && alert.itemId === oil.id)).toBe(false);
    expect((await inventory.integrity()).ok).toBe(true);
  });

  it("keeps a released order on its original bill of materials", async () => {
    const db = createMigratedDatabase();
    const inventory = createInventoryService(db, fixedAccess(owner()), clock);
    const seed = await ids(db);
    const motorA = await inventory.createItem(item(seed.component, seed.piece, "Motor A"), {
      quantityMilli: 10000,
      unitCostPaise: 50000,
      note: "Opening",
      idempotencyKey: createUlid(),
    });
    const motorB = await inventory.createItem(item(seed.component, seed.piece, "Motor B"));
    const machine = await inventory.createItem(item(seed.finished, seed.piece, "Tube machine", { isManufactured: true }));
    const bom = await inventory.saveBom({
      finishedItemId: machine.id,
      productId: null,
      name: "Tube machine",
      description: null,
      lines: [{ itemId: motorA.id, quantityMilli: 2000, wastageBp: 0, consumeMode: "CONSUME", groupName: "Drive", notes: null }],
    });
    await inventory.approveBom(bom);
    const order = await inventory.createManufacturingOrder({
      finishedItemId: machine.id,
      quantityMilli: 2000,
      plannedStart: "2030-04-03",
      expectedCompletion: "2030-04-10",
      priority: "HIGH",
      customerId: null,
      documentId: null,
      notes: null,
    });
    const released = await inventory.releaseManufacturingOrder(order, createUlid(), true);
    expect(released.shortages).toEqual([]);
    const replacement = await inventory.duplicateBom(bom);
    await inventory.saveBom({
      id: replacement,
      finishedItemId: machine.id,
      productId: null,
      name: "Tube machine v2",
      description: null,
      lines: [{ itemId: motorB.id, quantityMilli: 2000, wastageBp: 0, consumeMode: "CONSUME", groupName: null, notes: null }],
    });
    await inventory.approveBom(replacement);
    const stored = await inventory.getManufacturingOrder(order);
    expect(stored.lines.map((line) => line.itemId)).toEqual([motorA.id]);
    expect(stored.lines[0]?.requiredMilli).toBe(4000);
    expect((await inventory.getItem(motorA.id)).onHandMilli).toBe(10000);
    expect((await inventory.getItem(motorA.id)).reservedMilli).toBe(4000);
    expect((await inventory.getItem(motorA.id)).availableMilli).toBe(6000);
  });

  it("reserves, issues, completes and refuses a second claim on the same stock", async () => {
    const db = createMigratedDatabase();
    const inventory = createInventoryService(db, fixedAccess(owner()), clock);
    const seed = await ids(db);
    const bearing = await inventory.createItem(item(seed.component, seed.piece, "Bearing"), {
      quantityMilli: 10000,
      unitCostPaise: 2000,
      note: "Opening",
      idempotencyKey: createUlid(),
    });
    const machine = await inventory.createItem(item(seed.finished, seed.piece, "Cutter", { isManufactured: true }));
    const bom = await inventory.saveBom({
      finishedItemId: machine.id,
      productId: null,
      name: "Cutter",
      description: null,
      lines: [{ itemId: bearing.id, quantityMilli: 8000, wastageBp: 0, consumeMode: "CONSUME", groupName: null, notes: null }],
    });
    await inventory.approveBom(bom);
    const first = await inventory.createManufacturingOrder({
      finishedItemId: machine.id,
      quantityMilli: 1000,
      plannedStart: null,
      expectedCompletion: null,
      priority: "NORMAL",
      customerId: null,
      documentId: null,
      notes: null,
    });
    const second = await inventory.createManufacturingOrder({
      finishedItemId: machine.id,
      quantityMilli: 1000,
      plannedStart: null,
      expectedCompletion: null,
      priority: "NORMAL",
      customerId: null,
      documentId: null,
      notes: null,
    });
    const full = await inventory.releaseManufacturingOrder(first, createUlid(), false);
    expect(full.shortages).toEqual([]);
    const partial = await inventory.releaseManufacturingOrder(second, createUlid(), false);
    expect(partial.shortages).toEqual([{ itemId: bearing.id, shortageMilli: 6000 }]);
    expect((await inventory.getItem(bearing.id)).reservedMilli).toBe(10000);
    const key = createUlid();
    await inventory.issueMaterial(first, bearing.id, 8000, null, key);
    await inventory.issueMaterial(first, bearing.id, 8000, null, key);
    expect((await inventory.getItem(bearing.id)).onHandMilli).toBe(2000);
    const completion = createUlid();
    await inventory.completeManufacturing(first, 1000, "SYN-1001", "Accepted", completion);
    await inventory.completeManufacturing(first, 1000, "SYN-1002", "Accepted", completion);
    const done = await inventory.getManufacturingOrder(first);
    expect(done.status).toBe("COMPLETED");
    expect(done.completedMilli).toBe(1000);
    expect((await inventory.getItem(machine.id)).onHandMilli).toBe(1000);
    expect((await inventory.getItem(bearing.id)).reservedMilli).toBe(2000);
    await expect(inventory.completeManufacturing(first, 1000, null, null, createUlid())).rejects.toMatchObject({
      code: "INVENTORY_REJECTED",
    });
    expect((await inventory.integrity()).ok).toBe(true);
  });

  it("receives part of a purchase order and rejects an over-receipt", async () => {
    const db = createMigratedDatabase();
    const inventory = createInventoryService(db, fixedAccess(owner()), clock);
    const seed = await ids(db);
    const plc = await inventory.createItem(item(seed.component, seed.piece, "Delta PLC", { reorderPointMilli: 1000 }));
    const supplierId = await inventory.saveSupplier({
      code: "SYN-PLC",
      name: "Sample Components",
      contactName: null,
      phone: null,
      email: null,
      address: null,
      gstin: null,
      stateCode: null,
      paymentTerms: "30 days",
      leadTimeDays: 10,
      notes: null,
      isActive: true,
    });
    const po = await inventory.savePurchaseOrder({
      supplierId,
      orderDate: "2030-04-01",
      expectedDate: "2030-04-01",
      notes: null,
      lines: [{ itemId: plc.id, quantityMilli: 10000, unitPricePaise: 80000, gstRateBp: 1800, notes: null }],
    });
    await inventory.issuePurchaseOrder(po);
    expect((await inventory.alerts("2030-04-02")).some((alert) => alert.kind === "OVERDUE_PURCHASE")).toBe(true);
    const line = (await inventory.getPurchaseOrder(po)).lines[0];
    if (!line) throw new Error("line");
    await inventory.receivePurchaseOrder(po, [{ lineId: line.id, quantityMilli: 6000, unitCostPaise: null }], createUlid(), null);
    const pending = await inventory.getPurchaseOrder(po);
    expect(pending.status).toBe("PARTIALLY_RECEIVED");
    expect(pending.lines[0]?.outstandingMilli).toBe(4000);
    expect((await inventory.getItem(plc.id)).onHandMilli).toBe(6000);
    expect((await inventory.getItem(plc.id)).incomingMilli).toBe(4000);
    await expect(
      inventory.receivePurchaseOrder(po, [{ lineId: line.id, quantityMilli: 5000, unitCostPaise: null }], createUlid(), null),
    ).rejects.toMatchObject({ messageKey: "errors.inventoryOverReceipt" });
    expect((await inventory.getItem(plc.id)).onHandMilli).toBe(6000);
  });

  it("rolls back a failed receipt and blocks negative stock, duplicate SKUs and staff adjustments", async () => {
    const db = createMigratedDatabase();
    const person = owner();
    const inventory = createInventoryService(db, fixedAccess(person), clock);
    const seed = await ids(db);
    const shaft = await inventory.createItem(item(seed.raw, seed.metre, "Steel shaft"));
    await expect(
      inventory.openingBalance(shaft.id, { quantityMilli: 1500, unitCostPaise: 1000, note: "Half metres are allowed", idempotencyKey: createUlid() }),
    ).resolves.toMatchObject({ onHandMilli: 1500 });
    await expect(inventory.adjust(shaft.id, "OUT", 2000, 0, "Too much", createUlid())).rejects.toMatchObject({
      messageKey: "errors.inventoryNegative",
    });
    expect((await inventory.getItem(shaft.id)).onHandMilli).toBe(1500);
    await expect(
      inventory.createItem(item(seed.component, seed.piece, "Whole only"), {
        quantityMilli: 1500,
        unitCostPaise: 100,
        note: "Pieces",
        idempotencyKey: createUlid(),
      }),
    ).rejects.toMatchObject({ messageKey: "errors.inventoryFraction" });
    await expect(inventory.createItem(item(seed.component, seed.piece, "Copy", { sku: shaft.sku }))).rejects.toMatchObject({
      messageKey: "errors.inventoryDuplicateSku",
    });
    const staffInventory = createInventoryService(db, fixedAccess(staff()), clock);
    await expect(staffInventory.adjust(shaft.id, "OUT", 500, 0, "No", createUlid())).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(
          `INSERT INTO stock_movements (
             id, item_id, signed_milli, unit_id, movement_type, source_type, source_id, occurred_at, notes,
             unit_cost_paise, value_paise, idempotency_key, created_at
           ) VALUES (?, ?, 1000, ?, 'ADJUSTMENT_IN', 'ADJUSTMENT', ?, '2030-04-01T00:00:00.000Z', 'crash', 0, 0, ?, '2030-04-01T00:00:00.000Z')`,
          [createUlid(), shaft.id, seed.metre, shaft.id, createUlid()],
        );
        throw new Error("crash");
      }),
    ).rejects.toThrow("crash");
    expect((await inventory.getItem(shaft.id)).onHandMilli).toBe(1500);
    const movements = await selectRows(db, z.object({ n: column.integer() }), "SELECT COUNT(*) AS n FROM stock_movements WHERE item_id = ?", [shaft.id]);
    expect(movements[0]?.n).toBe(1);
  });

  it("does not consume stock when a quotation is created", async () => {
    const db = createMigratedDatabase();
    const services = createServices(db);
    await services.company.save({
      ...emptyCompanyInput(),
      legalName: "Sample Industries",
      stateCode: "27",
      signatoryName: "Sample Signatory",
      termsByType: termsForEveryType("Synthetic terms"),
      jurisdiction: "Pune",
    });
    const customer = await services.customers.create({ ...emptyCustomerInput(), name: "Sample Customer" });
    const product = await services.products.create({
      ...emptyProductInput(),
      name: "NC Cutter",
      hsnSac: "0000",
      gstRate: "1800",
      unit: "NOS",
      price: "100",
    });
    const before = await selectOptional(db, z.object({ n: column.integer() }), "SELECT COUNT(*) AS n FROM stock_movements");
    const line = await services.documents.lineFromProduct(product.id);
    await services.documents.createDraft("QUOTATION", { ...(await services.documents.newDraft("QUOTATION")), customerId: customer.id, lines: [line] });
    const after = await selectOptional(db, z.object({ n: column.integer() }), "SELECT COUNT(*) AS n FROM stock_movements");
    expect(after?.n).toBe(before?.n ?? 0);
  });

  it("returns unused material and keeps recorded material cost on the finished machine", async () => {
    const db = createMigratedDatabase();
    const inventory = createInventoryService(db, fixedAccess(owner()), clock);
    const seed = await ids(db);
    const belt = await inventory.createItem(item(seed.component, seed.piece, "Belt", { estimatedCostPaise: 5000 }), {
      quantityMilli: 10000,
      unitCostPaise: 5000,
      note: "Opening",
      idempotencyKey: createUlid(),
    });
    const machine = await inventory.createItem(item(seed.finished, seed.piece, "Grinder", { isManufactured: true }));
    const bom = await inventory.saveBom({
      finishedItemId: machine.id,
      productId: null,
      name: "Grinder",
      description: null,
      lines: [{ itemId: belt.id, quantityMilli: 2000, wastageBp: 0, consumeMode: "CONSUME", groupName: null, notes: null }],
    });
    await inventory.approveBom(bom);
    const order = await inventory.createManufacturingOrder({
      finishedItemId: machine.id,
      quantityMilli: 2000,
      plannedStart: null,
      expectedCompletion: null,
      priority: "NORMAL",
      customerId: null,
      documentId: null,
      notes: null,
    });
    await inventory.releaseManufacturingOrder(order, createUlid(), true);
    await inventory.issueMaterial(order, belt.id, 4000, null, createUlid());
    await inventory.returnMaterial(order, belt.id, 1000, "Unused belt", createUlid());
    expect((await inventory.getItem(belt.id)).onHandMilli).toBe(7000);
    await inventory.completeManufacturing(order, 1000, null, null, createUlid());
    const partial = await inventory.getItem(machine.id);
    expect(partial.onHandMilli).toBe(1000);
    expect(partial.valuePaise).toBe(7500);
    await inventory.completeManufacturing(order, 1000, null, null, createUlid());
    const finished = await inventory.getItem(machine.id);
    expect(finished.onHandMilli).toBe(2000);
    expect(finished.valuePaise).toBe(15000);
    expect((await inventory.getItem(belt.id)).valuePaise).toBe(35000);
    expect((await inventory.integrity()).ok).toBe(true);
  });
});
