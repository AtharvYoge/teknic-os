import { z } from "zod";
import { describe, expect, it } from "vitest";
import { column, selectRows, type SqlDatabase } from "@/core/database";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { createMigratedDatabase } from "@/test/database";
import { createCustomerService } from "./customer-service";
import { CustomerDuplicateError } from "../domain/errors";
import { emptyCustomerInput, type CustomerInput } from "../domain/model";
import { CustomerValidationError } from "../domain/validation";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const SAMPLE_GSTIN = gstin(["27", "SAMPL", "0000", "A", "1Z"]);
const SAMPLE_PAN = ["SAMPL", "0000", "A"].join("");

const auditRow = z.object({
  action: column.text(),
  entity_type: column.text(),
  old_value: column.text().nullable(),
  new_value: column.text().nullable(),
  summary: column.text(),
});

function setup(audit?: Parameters<typeof createCustomerService>[2]) {
  const db = createMigratedDatabase();
  const customers = createCustomerService(db, undefined, audit, {
    ulid: createUlid,
    now: () => "2030-04-01T09:30:00.000Z",
  });
  return { db, customers };
}

function fullInput(overrides: Partial<CustomerInput> = {}): CustomerInput {
  return {
    ...emptyCustomerInput(),
    name: "ABC Engineering Pvt Ltd",
    gstin: SAMPLE_GSTIN,
    pan: SAMPLE_PAN,
    contactName: "Sample Contact",
    phone: "020-4000-0000",
    email: "accounts@example.com",
    aliases: ["ABC Engineering", "ABC", "ABC Engg"],
    billingAddress: {
      ...emptyCustomerInput().billingAddress,
      line1: "Plot 1",
      city: "Pune",
      state: "Maharashtra",
      stateCode: "27",
      pincode: "411000",
    },
    ...overrides,
  };
}

async function counts(db: SqlDatabase): Promise<Record<string, number>> {
  const tables = ["customers", "customer_addresses", "customer_contacts", "customer_aliases", "audit_logs"] as const;
  const out: Record<string, number> = {};
  for (const table of tables) {
    const rows = await selectRows(db, z.object({ n: column.integer() }), `SELECT count(*) AS n FROM ${table}`);
    out[table] = rows[0]?.n ?? 0;
  }
  return out;
}

async function actions(db: SqlDatabase): Promise<string[]> {
  const rows = await selectRows(db, auditRow, "SELECT action, entity_type, old_value, new_value, summary FROM audit_logs ORDER BY rowid");
  return rows.map((row) => row.action);
}

describe("customer database constraints", () => {
  it("rejects a bad status, a dangling address, a repeated GSTIN, PAN and alias", async () => {
    const { db } = setup();
    const id = createUlid();
    await db.execute("INSERT INTO customers (id, name, name_normalized) VALUES (?, 'Sample Customer', 'sample customer')", [id]);

    await expect(
      db.execute("INSERT INTO customers (id, name, name_normalized, is_active) VALUES (?, 'Other', 'other', 2)", [createUlid()]),
    ).rejects.toMatchObject({ code: "DB_CHECK_VIOLATION" });

    await expect(
      db.execute(
        `INSERT INTO customer_addresses (id, customer_id, kind, line1, city, state, state_code, pincode)
         VALUES (?, ?, 'BILLING', 'Plot 1', 'Pune', 'Maharashtra', '27', '411000')`,
        [createUlid(), createUlid()],
      ),
    ).rejects.toMatchObject({ code: "DB_FOREIGN_KEY_VIOLATION" });

    await db.execute("UPDATE customers SET gstin = ?, pan = ? WHERE id = ?", [SAMPLE_GSTIN, SAMPLE_PAN, id]);
    await expect(
      db.execute("INSERT INTO customers (id, name, name_normalized, gstin) VALUES (?, 'Other', 'other', ?)", [
        createUlid(),
        SAMPLE_GSTIN,
      ]),
    ).rejects.toMatchObject({ code: "DB_UNIQUE_VIOLATION" });
    await expect(
      db.execute("INSERT INTO customers (id, name, name_normalized, pan) VALUES (?, 'Other', 'other', ?)", [
        createUlid(),
        SAMPLE_PAN,
      ]),
    ).rejects.toMatchObject({ code: "DB_UNIQUE_VIOLATION" });

    await db.execute("INSERT INTO customer_aliases (id, customer_id, alias, alias_normalized) VALUES (?, ?, 'ABC', 'abc')", [
      createUlid(),
      id,
    ]);
    await expect(
      db.execute("INSERT INTO customer_aliases (id, customer_id, alias, alias_normalized) VALUES (?, ?, 'abc', 'abc')", [
        createUlid(),
        id,
      ]),
    ).rejects.toMatchObject({ code: "DB_UNIQUE_VIOLATION" });

    const other = createUlid();
    await db.execute("INSERT INTO customers (id, name, name_normalized) VALUES (?, 'XYZ Industries', 'xyz industries')", [other]);
    await db.execute("INSERT INTO customer_aliases (id, customer_id, alias, alias_normalized) VALUES (?, ?, 'ABC', 'abc')", [
      createUlid(),
      other,
    ]);
  });
});

describe("customer service", () => {
  it("creates, reads, updates, deactivates and reactivates a customer", async () => {
    const { db, customers } = setup();
    const created = await customers.create(fullInput());
    expect(created.name).toBe("ABC Engineering Pvt Ltd");
    expect(created.gstin).toBe(SAMPLE_GSTIN);
    expect(created.stateCode).toBe("27");
    expect(created.billingAddress?.city).toBe("Pune");
    expect(created.shippingAddress).toBeNull();
    expect(created.shippingSameAsBilling).toBe(true);
    expect(created.contactName).toBe("Sample Contact");
    expect(created.aliases).toEqual(["ABC", "ABC Engg", "ABC Engineering"]);
    expect(created.isActive).toBe(true);
    expect(await customers.get(created.id)).toEqual(created);
    expect(await counts(db)).toEqual({
      customers: 1,
      customer_addresses: 1,
      customer_contacts: 1,
      customer_aliases: 3,
      audit_logs: 4,
    });

    const updated = await customers.update(created.id, { ...fullInput(), name: "ABC Engineering Limited", notes: "Synthetic note" });
    expect(updated.name).toBe("ABC Engineering Limited");
    expect(updated.notes).toBe("Synthetic note");
    expect(updated.gstin).toBe(SAMPLE_GSTIN);

    const inactive = await customers.deactivate(created.id);
    expect(inactive.isActive).toBe(false);
    expect((await customers.deactivate(created.id)).updatedAt).toBe(inactive.updatedAt);
    const active = await customers.reactivate(created.id);
    expect(active.isActive).toBe(true);

    expect(await actions(db)).toEqual([
      "customer.created",
      "customer.alias_added",
      "customer.alias_added",
      "customer.alias_added",
      "customer.updated",
      "customer.deactivated",
      "customer.reactivated",
    ]);
    const rows = await selectRows(db, auditRow, "SELECT action, entity_type, old_value, new_value, summary FROM audit_logs ORDER BY rowid");
    expect(rows.every((row) => row.entity_type === "customer")).toBe(true);
    expect(rows[0]?.old_value).toBeNull();
    expect(rows[0]?.new_value).toContain("ABC Engineering Pvt Ltd");
    expect(rows.find((row) => row.action === "customer.deactivated")?.summary).toBe("Deactivated customer");
  });

  it("adds and removes an alias in its own audited transaction", async () => {
    const { db, customers } = setup();
    const created = await customers.create({ ...emptyCustomerInput(), name: "Sample Customer" });
    const added = await customers.addAlias(created.id, "Sample");
    expect(added.aliases).toEqual(["Sample"]);
    const removed = await customers.removeAlias(created.id, "sample");
    expect(removed.aliases).toEqual([]);
    expect(await actions(db)).toEqual(["customer.created", "customer.alias_added", "customer.alias_removed"]);

    await expect(customers.addAlias(created.id, "Sample Customer")).rejects.toBeInstanceOf(CustomerValidationError);
    await expect(customers.removeAlias(created.id, "missing")).rejects.toBeInstanceOf(CustomerValidationError);
    expect(await counts(db)).toMatchObject({ customer_aliases: 0, audit_logs: 3 });
  });

  it("refuses an exact GSTIN or PAN and still allows a similar name", async () => {
    const { customers } = setup();
    const existing = await customers.create(fullInput());
    await expect(customers.create(fullInput({ name: "Other Customer" }))).rejects.toMatchObject({
      code: "CUSTOMER_DUPLICATE_GSTIN",
      existingId: existing.id,
      existingName: existing.name,
    });
    await expect(
      customers.create({ ...emptyCustomerInput(), name: "Other Customer", pan: SAMPLE_PAN }),
    ).rejects.toBeInstanceOf(CustomerDuplicateError);

    const similar = await customers.similarNames("ABC Engineering");
    expect(similar.map((match) => match.id)).toEqual([existing.id]);
    const second = await customers.create({ ...emptyCustomerInput(), name: "ABC Engineering" });
    expect(second.id).not.toBe(existing.id);

    const sharedPhone = await customers.create({
      ...emptyCustomerInput(),
      name: "XYZ Industries",
      phone: "020-4000-0000",
      email: "accounts@example.com",
    });
    expect(sharedPhone.phone).toBe("020-4000-0000");
  });

  it("keeps a captured snapshot after the live customer changes", async () => {
    const { customers } = setup();
    const created = await customers.create(fullInput());
    const snapshot = await customers.snapshot(created.id);
    expect(snapshot.capturedAt).toBe("2030-04-01T09:30:00.000Z");
    expect(snapshot.shippingAddress).toEqual(snapshot.billingAddress);
    await customers.update(created.id, { ...fullInput(), name: "Renamed Customer", gstin: "" });
    const again = await customers.snapshot(created.id);
    expect(snapshot.name).toBe("ABC Engineering Pvt Ltd");
    expect(snapshot.gstin).toBe(SAMPLE_GSTIN);
    expect(again.name).toBe("Renamed Customer");
    expect(again.gstin).toBeNull();
  });

  it("writes nothing for an invalid customer, and rolls back when the audit fails", async () => {
    const { db, customers } = setup();
    await expect(customers.create({ ...emptyCustomerInput(), gstin: "not-a-gstin" })).rejects.toBeInstanceOf(CustomerValidationError);
    expect(await counts(db)).toEqual({
      customers: 0,
      customer_addresses: 0,
      customer_contacts: 0,
      customer_aliases: 0,
      audit_logs: 0,
    });

    const failing = setup(() => Promise.reject(new Error("audit failed")));
    await expect(failing.customers.create(fullInput())).rejects.toThrow("audit failed");
    expect(await counts(failing.db)).toEqual({
      customers: 0,
      customer_addresses: 0,
      customer_contacts: 0,
      customer_aliases: 0,
      audit_logs: 0,
    });
  });

  it("searches name, alias, GSTIN, PAN and contact, including inactive customers", async () => {
    const { customers } = setup();
    const main = await customers.create(fullInput());
    await customers.create({ ...emptyCustomerInput(), name: "XYZ Industries", pan: ["XYZZZ", "0000", "B"].join("") });
    await customers.deactivate(main.id);

    expect((await customers.search("abc engineering pvt")).map((row) => row.id)).toEqual([main.id]);
    expect((await customers.search("ABC")).map((row) => row.name)).toEqual(["ABC Engineering Pvt Ltd"]);
    expect((await customers.search("engg")).map((row) => row.id)).toEqual([main.id]);
    expect((await customers.search(SAMPLE_GSTIN.toLowerCase())).map((row) => row.id)).toEqual([main.id]);
    expect((await customers.search(SAMPLE_PAN)).map((row) => row.id)).toEqual([main.id]);
    expect((await customers.search("sample contact")).map((row) => row.id)).toEqual([main.id]);
    expect((await customers.search("%")).map((row) => row.name)).toEqual([]);
    const all = await customers.search("");
    expect(all.map((row) => row.name)).toEqual(["ABC Engineering Pvt Ltd", "XYZ Industries"]);
    expect(all.find((row) => row.id === main.id)?.isActive).toBe(false);

    await expect(customers.get(createUlid())).rejects.toMatchObject({ code: "CUSTOMER_NOT_FOUND" });
  });
});
