import { describe, expect, it } from "vitest";
import { z } from "zod";
import { column, selectRows } from "@/core/database";
import { executeTool } from "@/core/copilot";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { listedUserSchema } from "@/core/platform/auth";
import { emptyCompanyInput, termsForEveryType } from "@/modules/company";
import { createCopilotGateway } from "@/modules/copilot/application/gateway";
import { emptyCustomerInput } from "@/modules/customers";
import { emptyProductInput, productToInput } from "@/modules/products";
import { createServices } from "@/app/services";
import { createMigratedDatabase, createTestDatabase, migrationSql } from "@/test/database";
import { fixedAccess, type Actor } from "./access";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

function person(role: Actor["role"], name: string, active = true): Actor {
  return { id: createUlid(), displayName: name, role, active };
}

describe("local authorization", () => {
  it("lets the owner change company, price, numbering, finalize and cancel, and records that person", async () => {
    const db = createMigratedDatabase();
    const owner = person("OWNER", "Sample Owner");
    const staff = person("STAFF", "Sample Staff");
    const open = createServices(db);
    const ownerServices = createServices(db, undefined, fixedAccess(owner));
    const staffServices = createServices(db, undefined, fixedAccess(staff));

    await open.company.save({
      ...emptyCompanyInput(),
      legalName: "Sample Industries",
      gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]),
      stateCode: "27",
      signatoryName: "Sample Signatory",
      termsByType: termsForEveryType("Synthetic terms"),
      jurisdiction: "Pune",
    });
    const customer = await open.customers.create({
      ...emptyCustomerInput(),
      name: "Sample Customer",
      gstin: gstin(["29", "XYZZZ", "0000", "B", "1Z"]),
    });
    const product = await open.products.create({
      ...emptyProductInput(),
      name: "NC Cutter",
      hsnSac: "0000",
      gstRate: "1800",
      unit: "NOS",
      price: "100",
    });

    await expect(
      staffServices.company.save({ ...emptyCompanyInput(), legalName: "Changed Industries" }),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect((await open.company.current())?.legalName).toBe("Sample Industries");

    await expect(
      staffServices.products.update(product.id, { ...productToInput(product), price: "250" }),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect(await open.products.resolveCurrentApprovedPrice(product.id)).toBe(10_000);

    const numbering = await staffServices.documents.numbering();
    await expect(
      staffServices.documents.updateNumbering({ documentType: "QUOTATION", prefix: "XX", sequenceDigits: 3, nextSequence: 9 }),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect(await open.documents.numbering()).toEqual(numbering);

    const line = await open.documents.lineFromProduct(product.id);
    const draftInput = { ...(await open.documents.newDraft("QUOTATION")), customerId: customer.id, lines: [line] };
    const draft = await staffServices.documents.createDraft("QUOTATION", draftInput);
    expect(draft.status).toBe("DRAFT");

    const gateway = createCopilotGateway(staffServices);
    const blocked = await executeTool(
      { id: "call-1", name: "finalize_document", arguments: JSON.stringify({ documentId: draft.id }) },
      { gateway, userText: "finalize it", customers: [], products: [], confirmed: true },
    );
    expect(blocked.kind).toBe("error");
    if (blocked.kind === "error") expect(blocked.error.code).toBe("NOT_ALLOWED");
    expect((await open.documents.get(draft.id)).status).toBe("DRAFT");

    const priceTool = await executeTool(
      { id: "call-2", name: "update_product_price", arguments: JSON.stringify({ productId: product.id, price: "1" }) },
      { gateway, userText: "change the price", customers: [], products: [], confirmed: true },
    );
    expect(priceTool.kind).toBe("error");
    if (priceTool.kind === "error") expect(priceTool.error.code).toBe("UNKNOWN_TOOL");
    expect(await open.products.resolveCurrentApprovedPrice(product.id)).toBe(10_000);

    const finalized = await ownerServices.documents.finalize(draft.id);
    expect(finalized.status).toBe("FINALIZED");
    await expect(staffServices.documents.cancel(finalized.id, "staff cancel")).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect((await open.documents.get(finalized.id)).status).toBe("FINALIZED");
    const cancelled = await ownerServices.documents.cancel(finalized.id, "Entered by mistake");
    expect(cancelled.status).toBe("CANCELLED");

    await ownerServices.products.update(product.id, { ...productToInput(product), price: "250" });

    const rows = await selectRows(
      db,
      z.object({
        action: column.text(),
        user_id: column.text().nullable(),
        actor_name: column.text().nullable(),
        new_value: column.text().nullable(),
      }),
      "SELECT action, user_id, actor_name, new_value FROM audit_logs ORDER BY rowid",
    );
    const byAction = (action: string) => rows.filter((row) => row.action === action);
    expect(byAction("document.finalized").map((row) => row.user_id)).toEqual([owner.id]);
    expect(byAction("document.cancelled").map((row) => [row.user_id, row.actor_name])).toEqual([[owner.id, "Sample Owner"]]);
    expect(byAction("product.price_changed").map((row) => [row.user_id, row.actor_name])).toEqual([[owner.id, "Sample Owner"]]);
    for (const row of rows) {
      expect(row.new_value ?? "").not.toContain("sample-password");
      expect(row.new_value ?? "").not.toContain("argon2");
    }
  });

  it("rejects an inactive person and records the staff member on historical review", async () => {
    const db = createMigratedDatabase();
    const owner = person("OWNER", "Sample Owner", false);
    const staff = person("STAFF", "Sample Staff");
    const locked = createServices(db, undefined, fixedAccess(owner));
    await expect(locked.company.save({ ...emptyCompanyInput(), legalName: "Sample Industries" })).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });

    const documentId = createUlid();
    const customer = await createServices(db).customers.create({ ...emptyCustomerInput(), name: "Sample Customer" });
    await db.execute(
      `INSERT INTO historical_documents (
         id, sha256, filename, source_path, size_bytes, modified_at, imported_at, media_type,
         classification, classification_confidence, status
       ) VALUES (?, ?, 'old.txt', 'C:\\records\\old.txt', 4, '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z', 'text/plain', 'QUOTATION', 9000, 'REVIEW_REQUIRED')`,
      [documentId, "a".repeat(64)],
    );
    await db.execute(
      `INSERT INTO historical_document_fields (
         id, document_id, field_key, value, confidence, page, source_span, field_status
       ) VALUES (?, ?, 'customer_name', 'Printed name', 7000, 1, 'Printed name', 'NEEDS_REVIEW')`,
      [createUlid(), documentId],
    );

    const historical = createServices(db, undefined, fixedAccess(staff)).historical;
    await historical.verify(documentId, "2030-06-15T04:30:00.000Z");
    await historical.correct(documentId, "customer_name", "Corrected name");
    await historical.link(documentId, "customer", customer.id, "2030-06-15T04:31:00.000Z", createUlid());

    const rows = await selectRows(
      db,
      z.object({ action: column.text(), user_id: column.text().nullable(), actor_name: column.text().nullable() }),
      "SELECT action, user_id, actor_name FROM audit_logs WHERE entity_id = ? ORDER BY rowid",
      [documentId],
    );
    expect(rows.map((row) => row.action)).toEqual(["historical.verify", "historical.correct", "historical.link"]);
    for (const row of rows) {
      expect(row.user_id).toBe(staff.id);
      expect(row.actor_name).toBe("Sample Staff");
    }
    expect((await historical.get(documentId))?.authoritative).toBe(false);
  });

  it("keeps schema 7 business rows and a null actor when users are added", () => {
    const { db, driver } = createTestDatabase();
    const users = migrationSql.findIndex((sql) => sql.includes("CREATE TABLE users"));
    expect(users).toBeGreaterThan(0);
    for (const sql of migrationSql.slice(0, users)) driver.exec(sql);
    const companyId = "01COMPANY00000000000000001";
    const auditId = "01AUDITLOG0000000000000001";
    driver.exec(`
      INSERT INTO companies (id, legal_name) VALUES ('${companyId}', 'Sample Industries');
      INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, summary)
      VALUES ('${auditId}', NULL, 'company.created', 'company', '${companyId}', 'Created before sign-in');
      INSERT INTO historical_documents (
        id, sha256, filename, source_path, size_bytes, modified_at, imported_at, media_type,
        classification, classification_confidence, status
      ) VALUES (
        '01HISTORY00000000000000001',
        'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        'kept.txt', 'C:\\records\\kept.txt', 3, '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z', 'text/plain',
        'QUOTATION', 8000, 'IMPORTED'
      );
    `);
    for (const sql of migrationSql.slice(users)) driver.exec(sql);
    return db
      .select("SELECT legal_name FROM companies WHERE id = ?", [companyId])
      .then(async (companies) => {
        expect(companies).toEqual([{ legal_name: "Sample Industries" }]);
        expect(await db.select("SELECT filename FROM historical_documents")).toEqual([{ filename: "kept.txt" }]);
        expect(await db.select("SELECT user_id, actor_name, action FROM audit_logs WHERE id = ?", [auditId])).toEqual([
          { user_id: null, actor_name: null, action: "company.created" },
        ]);
        expect(await db.select("SELECT count(*) AS n FROM users")).toEqual([{ n: 0 }]);
      });
  });

  it("does not return a password from the user list shape", () => {
    const parsed = listedUserSchema.parse({
      id: "01USER0000000000000000001",
      displayName: "Sample Owner",
      username: "owner",
      role: "OWNER",
      active: true,
      createdAt: "2030-01-01T00:00:00.000Z",
      updatedAt: "2030-01-01T00:00:00.000Z",
      password: "sample-password",
      passwordHash: "$argon2id$secret",
    });
    const text = JSON.stringify(parsed);
    expect(text).not.toContain("sample-password");
    expect(text).not.toContain("argon2");
    expect(text).not.toContain("password");
  });
});
