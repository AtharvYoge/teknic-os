import { z } from "zod";
import { describe, expect, it } from "vitest";
import { column, selectRows, type SqlDatabase } from "@/core/database";
import { recordAudit } from "@/modules/audit";
import { createUlid } from "@/core/ids";
import { createMigratedDatabase } from "@/test/database";
import { createProductRepository } from "../data/product-repository";
import { ProductDuplicateError } from "../domain/errors";
import { emptyProductInput, type ProductInput } from "../domain/model";
import { ProductValidationError } from "../domain/validation";
import { createProductService, type ProductClock } from "./product-service";

const auditRow = z.object({
  action: column.text(),
  entity_type: column.text(),
  old_value: column.text().nullable(),
  new_value: column.text().nullable(),
  summary: column.text(),
});

const clock: ProductClock = {
  ulid: createUlid,
  now: () => "2030-04-01T09:30:00.000Z",
};

function setup(audit?: Parameters<typeof createProductService>[2], now: () => string = clock.now) {
  const db = createMigratedDatabase();
  const products = createProductService(db, undefined, audit, { ulid: createUlid, now });
  return { db, products };
}

function filled(overrides: Partial<ProductInput> = {}): ProductInput {
  return {
    ...emptyProductInput(),
    name: "NC Cutter",
    description: "Synthetic cutter description",
    hsnSac: "0000",
    gstRate: "1800",
    unit: "NOS",
    price: "8,50,000",
    aliases: ["NC Cutting Machine", "NC Cutter Machine"],
    technicalNotes: "Synthetic note",
    ...overrides,
  };
}

async function counts(db: SqlDatabase): Promise<Record<string, number>> {
  const tables = ["products", "product_aliases", "product_prices", "audit_logs"] as const;
  const out: Record<string, number> = {};
  for (const table of tables) {
    const rows = await selectRows(db, z.object({ n: column.integer() }), `SELECT count(*) AS n FROM ${table}`);
    out[table] = rows[0]?.n ?? 0;
  }
  return out;
}

async function actions(db: SqlDatabase): Promise<string[]> {
  const rows = await selectRows(
    db,
    auditRow,
    "SELECT action, entity_type, old_value, new_value, summary FROM audit_logs ORDER BY rowid",
  );
  return rows.map((row) => row.action);
}

describe("product database constraints", () => {
  it("rejects a bad status, unit, rate, price, foreign key, duplicate name and duplicate alias", async () => {
    const { db } = setup();
    const id = createUlid();
    await db.execute(
      "INSERT INTO products (id, canonical_name, name_normalized) VALUES (?, 'NC Cutter', 'nc cutter')",
      [id],
    );
    await expect(
      db.execute("INSERT INTO products (id, canonical_name, name_normalized, is_active) VALUES (?, 'Other', 'other', 2)", [
        createUlid(),
      ]),
    ).rejects.toMatchObject({ code: "DB_CHECK_VIOLATION" });
    await expect(
      db.execute("UPDATE products SET unit = 'BOX' WHERE id = ?", [id]),
    ).rejects.toMatchObject({ code: "DB_CHECK_VIOLATION" });
    await expect(
      db.execute("UPDATE products SET default_gst_rate_bp = 1700 WHERE id = ?", [id]),
    ).rejects.toMatchObject({ code: "DB_CHECK_VIOLATION" });
    await expect(
      db.execute("UPDATE products SET current_price_paise = -1 WHERE id = ?", [id]),
    ).rejects.toMatchObject({ code: "DB_CHECK_VIOLATION" });
    await expect(
      db.execute("UPDATE products SET hsn_sac = '84' WHERE id = ?", [id]),
    ).rejects.toMatchObject({ code: "DB_CHECK_VIOLATION" });
    await db.execute("UPDATE products SET hsn_sac = '0000' WHERE id = ?", [id]);
    await db.execute(
      "INSERT INTO products (id, canonical_name, name_normalized, hsn_sac) VALUES (?, 'Other Machine', 'other machine', '0000')",
      [createUlid()],
    );

    await expect(
      db.execute(
        "INSERT INTO product_aliases (id, product_id, alias, alias_normalized) VALUES (?, ?, 'ABC', 'abc')",
        [createUlid(), createUlid()],
      ),
    ).rejects.toMatchObject({ code: "DB_FOREIGN_KEY_VIOLATION" });

    await expect(
      db.execute("INSERT INTO products (id, canonical_name, name_normalized) VALUES (?, 'nc  Cutter', 'nc cutter')", [
        createUlid(),
      ]),
    ).rejects.toMatchObject({ code: "DB_UNIQUE_VIOLATION" });

    await db.execute(
      "INSERT INTO product_aliases (id, product_id, alias, alias_normalized) VALUES (?, ?, 'NC Cutting Machine', 'nc cutting machine')",
      [createUlid(), id],
    );
    await expect(
      db.execute(
        "INSERT INTO product_aliases (id, product_id, alias, alias_normalized) VALUES (?, ?, 'nc cutting machine', 'nc cutting machine')",
        [createUlid(), id],
      ),
    ).rejects.toMatchObject({ code: "DB_UNIQUE_VIOLATION" });
  });
});

describe("product service", () => {
  it("creates, reads, updates, deactivates and reactivates a product", async () => {
    const { db, products } = setup();
    const created = await products.create(filled());
    expect(created.name).toBe("NC Cutter");
    expect(created.hsnSac).toBe("0000");
    expect(created.gstRateBp).toBe(1800);
    expect(created.unit).toBe("NOS");
    expect(created.currentPricePaise).toBe(85000000);
    expect(created.aliases).toEqual(["NC Cutter Machine", "NC Cutting Machine"]);
    expect(await products.findProduct(created.id)).toEqual(created);
    expect(await products.resolveCurrentApprovedPrice(created.id)).toBe(85000000);
    expect(await counts(db)).toEqual({ products: 1, product_aliases: 2, product_prices: 1, audit_logs: 3 });

    const updated = await products.update(created.id, { ...filled(), description: "Revised description" });
    expect(updated.description).toBe("Revised description");
    expect(updated.currentPricePaise).toBe(85000000);
    expect(await counts(db)).toMatchObject({ product_prices: 1 });

    const inactive = await products.deactivate(created.id);
    expect(inactive.isActive).toBe(false);
    expect((await products.deactivate(created.id)).updatedAt).toBe(inactive.updatedAt);
    expect((await products.reactivate(created.id)).isActive).toBe(true);

    expect(await actions(db)).toEqual([
      "product.created",
      "product.alias_added",
      "product.alias_added",
      "product.updated",
      "product.deactivated",
      "product.reactivated",
    ]);
    const rows = await selectRows(
      db,
      auditRow,
      "SELECT action, entity_type, old_value, new_value, summary FROM audit_logs ORDER BY rowid",
    );
    expect(rows.every((row) => row.entity_type === "product")).toBe(true);
    expect(rows[0]?.new_value).toContain("NC Cutter");
    expect(rows.find((row) => row.action === "product.deactivated")?.summary).toBe("Deactivated product");
  });

  it("keeps every approved price and rolls back a failed price change", async () => {
    let instant = "2030-01-01T00:00:00.000Z";
    const { db, products } = setup(undefined, () => instant);
    const created = await products.create({ ...filled(), price: "7,50,000", priceReason: "Initial pricing" });
    instant = "2030-06-01T00:00:00.000Z";
    const revised = await products.update(created.id, { ...filled(), price: "8,00,000", priceReason: "Revised pricing" });
    instant = "2030-09-28T00:00:00.000Z";
    const current = await products.update(revised.id, {
      ...filled(),
      price: "8,50,000",
      priceReason: "Price revised for FY 2026-27",
    });

    expect(current.currentPricePaise).toBe(85000000);
    expect(await products.resolveCurrentApprovedPrice(created.id)).toBe(85000000);
    const history = await products.priceHistory(created.id);
    expect(history.map((row) => row.pricePaise)).toEqual([85000000, 80000000, 75000000]);
    expect(history.map((row) => row.reason)).toEqual([
      "Price revised for FY 2026-27",
      "Revised pricing",
      "Initial pricing",
    ]);
    expect(await actions(db)).toContain("product.price_changed");

    const failing = createProductService(
      db,
      undefined,
      async (tx, record) => {
        if (record.action === "product.price_changed") throw new Error("audit failed");
        await recordAudit(tx, record);
      },
      { ulid: createUlid, now: () => instant },
    );
    await expect(failing.update(created.id, { ...filled(), price: "9,00,000" })).rejects.toThrow("audit failed");
    expect(await products.resolveCurrentApprovedPrice(created.id)).toBe(85000000);
    expect((await products.priceHistory(created.id)).map((row) => row.pricePaise)).toEqual([85000000, 80000000, 75000000]);

    const historyFails = createProductService(
      db,
      (tx) => {
        const repository = createProductRepository(tx);
        return { ...repository, insertPrice: () => Promise.reject(new Error("price history failed")) };
      },
      undefined,
      { ulid: createUlid, now: () => instant },
    );
    await expect(historyFails.update(created.id, { ...filled(), price: "9,00,000" })).rejects.toThrow("price history failed");
    expect((await products.priceHistory(created.id)).map((row) => row.pricePaise)).toEqual([85000000, 80000000, 75000000]);
  });

  it("adds and removes an alias without merging products that share one", async () => {
    const { db, products } = setup();
    const created = await products.create({ ...emptyProductInput(), name: "NC Cutter" });
    const added = await products.addAlias(created.id, "NC Cutting Machine");
    expect(added.aliases).toEqual(["NC Cutting Machine"]);
    const other = await products.create({ ...emptyProductInput(), name: "Sample Machine", aliases: ["NC Cutting Machine"] });
    expect(await products.findProductByAlias("nc cutting machine")).toHaveLength(2);
    expect((await products.findProductByAlias("NC Cutter")).map((item) => item.id)).toEqual([created.id]);
    expect((await products.removeAlias(created.id, "nc cutting machine")).aliases).toEqual([]);
    expect((await products.findProductByAlias("NC Cutting Machine")).map((item) => item.id)).toEqual([other.id]);
    expect(await actions(db)).toEqual([
      "product.created",
      "product.alias_added",
      "product.created",
      "product.alias_added",
      "product.alias_removed",
    ]);
    await expect(products.addAlias(created.id, "NC Cutter")).rejects.toBeInstanceOf(ProductValidationError);
    await expect(products.removeAlias(created.id, "missing")).rejects.toBeInstanceOf(ProductValidationError);
  });

  it("refuses an exact name and still allows a similar name and a shared HSN/SAC", async () => {
    const { products } = setup();
    const existing = await products.create(filled());
    await expect(products.create(filled({ name: "nc   cutter" }))).rejects.toMatchObject({
      code: "PRODUCT_DUPLICATE_NAME",
      existingId: existing.id,
      existingName: existing.name,
    });
    await expect(products.create({ ...emptyProductInput(), name: "nc cutter" })).rejects.toBeInstanceOf(ProductDuplicateError);

    expect((await products.similarNames("NC Cutter Machine")).map((match) => match.id)).toEqual([existing.id]);
    const second = await products.create({ ...emptyProductInput(), name: "NC Cutter Machine", hsnSac: "0000" });
    expect(second.hsnSac).toBe(existing.hsnSac);
    expect(second.id).not.toBe(existing.id);
  });

  it("keeps a captured snapshot after the live price changes", async () => {
    const { products } = setup();
    const created = await products.create(filled());
    const snapshot = await products.getProductSnapshot(created.id);
    expect(snapshot.capturedAt).toBe("2030-04-01T09:30:00.000Z");
    expect(snapshot.pricePaise).toBe(85000000);
    expect(snapshot.gstRateBp).toBe(1800);
    await products.update(created.id, { ...filled(), name: "Renamed Machine", price: "9,00,000" });
    const again = await products.getProductSnapshot(created.id);
    expect(snapshot.name).toBe("NC Cutter");
    expect(snapshot.pricePaise).toBe(85000000);
    expect(again.name).toBe("Renamed Machine");
    expect(again.pricePaise).toBe(90000000);
  });

  it("writes nothing for an invalid product, and rolls back when the audit fails", async () => {
    const { db, products } = setup();
    await expect(products.create({ ...emptyProductInput(), price: "nope" })).rejects.toBeInstanceOf(ProductValidationError);
    expect(await counts(db)).toEqual({ products: 0, product_aliases: 0, product_prices: 0, audit_logs: 0 });

    const failing = setup(() => Promise.reject(new Error("audit failed")));
    await expect(failing.products.create(filled())).rejects.toThrow("audit failed");
    expect(await counts(failing.db)).toEqual({ products: 0, product_aliases: 0, product_prices: 0, audit_logs: 0 });
  });

  it("searches name, alias, HSN/SAC and description, including inactive products", async () => {
    const { products } = setup();
    const main = await products.create(filled());
    await products.create({ ...emptyProductInput(), name: "Sample Machine", description: "Spare roller" });
    await products.deactivate(main.id);

    expect((await products.listProductCandidates("nc cutter")).map((row) => row.id)).toEqual([main.id]);
    expect((await products.listProductCandidates("CUTTING")).map((row) => row.name)).toEqual(["NC Cutter"]);
    expect((await products.listProductCandidates("0000")).map((row) => row.id)).toEqual([main.id]);
    expect((await products.listProductCandidates("synthetic cutter")).map((row) => row.id)).toEqual([main.id]);
    expect((await products.listProductCandidates("%")).map((row) => row.name)).toEqual([]);
    const all = await products.listProductCandidates("");
    expect(all.map((row) => row.name)).toEqual(["NC Cutter", "Sample Machine"]);
    expect(all.find((row) => row.id === main.id)?.isActive).toBe(false);
    await expect(products.findProduct(createUlid())).rejects.toMatchObject({ code: "PRODUCT_NOT_FOUND" });
  });
});
