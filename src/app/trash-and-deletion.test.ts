import { describe, expect, it } from "vitest";
import { z } from "zod";
import { column, selectRows, type SqlDatabase, type SqlValue } from "@/core/database";
import { TOOL_SCHEMAS, executeTool } from "@/core/copilot";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { recordAudit } from "@/modules/audit";
import { emptyCompanyInput } from "@/modules/company";
import { createCopilotGateway } from "@/modules/copilot/application/gateway";
import { CustomerInUseError, createCustomerService, emptyCustomerInput } from "@/modules/customers";
import { emptySearch } from "@/modules/documents";
import { emptyProductInput } from "@/modules/products";
import { fixedAccess, type Actor } from "@/modules/identity/access";
import { createMigratedDatabase } from "@/test/database";
import { createServices } from "./services";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

function person(role: Actor["role"], name: string): Actor {
  return { id: createUlid(), displayName: name, role, active: true };
}

async function count(db: SqlDatabase, sql: string, params: readonly SqlValue[] = []): Promise<number> {
  const rows = await selectRows(db, z.object({ n: column.integer() }), sql, params);
  return rows[0]?.n ?? 0;
}

async function auditActions(db: SqlDatabase): Promise<string[]> {
  const rows = await selectRows(db, z.object({ action: column.text() }), "SELECT action FROM audit_logs ORDER BY rowid");
  return rows.map((row) => row.action);
}

async function seed() {
  const db = createMigratedDatabase();
  const owner = person("OWNER", "Sample Owner");
  const staff = person("STAFF", "Sample Staff");
  const services = createServices(db, undefined, fixedAccess(owner));
  const staffServices = createServices(db, undefined, fixedAccess(staff));
  await services.company.save({
    ...emptyCompanyInput(),
    legalName: "Sample Industries",
    gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]),
    stateCode: "27",
    signatoryName: "Sample Signatory",
  });
  const customer = await services.customers.create({ ...emptyCustomerInput(), name: "Sample Customer",
    gstin: gstin(["29", "XYZZZ", "0000", "B", "1Z"]),
    phone: "020-4000-0003",
  });
  const product = await services.products.create({
    ...emptyProductInput(),
    name: "NC Cutter",
    hsnSac: "0000",
    gstRate: "1800",
    unit: "NOS",
    price: "100",
  });
  const draftFor = async (customerId: string) => ({
    ...(await services.documents.newDraft("QUOTATION")),
    customerId,
    lines: [await services.documents.lineFromProduct(product.id)],
  });
  return { db, owner, staff, services, staffServices, customer, draftFor };
}

async function linkEvidence(db: SqlDatabase, customerId: string): Promise<void> {
  const documentId = createUlid();
  await db.execute(
    `INSERT INTO historical_documents (id, sha256, filename, source_path, size_bytes, modified_at, imported_at, media_type,
       classification, classification_confidence, status)
     VALUES (?, ?, 'old.pdf', 'C:/evidence/old.pdf', 10, '2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z', 'application/pdf',
       'QUOTATION', 9000, 'VERIFIED')`,
    [documentId, "a".repeat(64)],
  );
  await db.execute(
    "INSERT INTO historical_document_links (id, document_id, entity_type, entity_id, linked_at) VALUES (?, ?, 'customer', ?, '2030-01-02T00:00:00Z')",
    [createUlid(), documentId, customerId],
  );
}

describe("customer deletion and Trash", () => {
  it("deletes an unused customer with its addresses, contact and aliases, and keeps the audit history", async () => {
    const { db, services, customer } = await seed();
    await services.customers.addAlias(customer.id, "Sample Co");
    expect(await services.customers.dependencies(customer.id)).toEqual({ documents: 0, evidence: 0 });

    await services.customers.deletePermanently(customer.id);

    await expect(services.customers.get(customer.id)).rejects.toMatchObject({ code: "CUSTOMER_NOT_FOUND" });
    for (const table of ["customer_addresses", "customer_contacts", "customer_aliases", "customer_trash"]) {
      expect(await count(db, `SELECT count(*) AS n FROM ${table} WHERE customer_id = ?`, [customer.id])).toBe(0);
    }
    expect(await auditActions(db)).toContain("customer.deleted");
    expect(await count(db, "SELECT count(*) AS n FROM audit_logs WHERE entity_id = ?", [customer.id])).toBeGreaterThanOrEqual(3);
  });

  it("refuses to delete a customer used by a document or linked evidence, and offers Trash instead", async () => {
    const { db, services, customer, draftFor } = await seed();
    await services.documents.createDraft("QUOTATION", await draftFor(customer.id));
    await linkEvidence(db, customer.id);

    expect(await services.customers.dependencies(customer.id)).toEqual({ documents: 1, evidence: 1 });
    const refused = services.customers.deletePermanently(customer.id);
    await expect(refused).rejects.toBeInstanceOf(CustomerInUseError);
    await expect(refused).rejects.toMatchObject({
      code: "CUSTOMER_IN_USE",
      params: { name: "Sample Customer", documents: 1, evidence: 1 },
    });
    expect((await services.customers.get(customer.id)).name).toBe("Sample Customer");
    expect(await count(db, "SELECT count(*) AS n FROM historical_document_links WHERE entity_id = ?", [customer.id])).toBe(1);

    const trashed = await services.customers.moveToTrash(customer.id);
    expect(trashed.trashedAt).not.toBeNull();
    expect(await services.customers.search("")).toEqual([]);
    expect(await services.customers.search("sample")).toEqual([]);
    expect((await services.customers.trash()).map((row) => [row.name, row.dependencies])).toEqual([
      ["Sample Customer", { documents: 1, evidence: 1 }],
    ]);
    expect((await services.documents.search(emptySearch())).length).toBe(1);

    const restored = await services.customers.restoreFromTrash(customer.id);
    expect(restored.trashedAt).toBeNull();
    expect((await services.customers.search("")).map((row) => row.id)).toEqual([customer.id]);
    expect(await services.customers.trash()).toEqual([]);
    expect(await auditActions(db)).toEqual(expect.arrayContaining(["customer.trashed", "customer.restored"]));
  });

  it("keeps the customer when the deletion audit fails", async () => {
    const { db, customer } = await seed();
    const failing = createCustomerService(db, undefined, (tx, record) =>
      record.action === "customer.deleted" ? Promise.reject(new Error("audit failed")) : recordAudit(tx, record),
    );
    await expect(failing.deletePermanently(customer.id)).rejects.toThrow("audit failed");
    expect((await failing.get(customer.id)).phone).toBe("020-4000-0003");
    expect(await count(db, "SELECT count(*) AS n FROM customer_contacts WHERE customer_id = ?", [customer.id])).toBe(1);
  });

  it("gives staff no way to trash, restore or delete a customer", async () => {
    const { db, services, staffServices, customer } = await seed();
    await expect(staffServices.customers.moveToTrash(customer.id)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await expect(staffServices.customers.deletePermanently(customer.id)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await services.customers.moveToTrash(customer.id);
    await expect(staffServices.customers.restoreFromTrash(customer.id)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect((await services.customers.get(customer.id)).trashedAt).not.toBeNull();
    expect(await count(db, "SELECT count(*) AS n FROM customers")).toBe(1);
  });
});

describe("document deletion and Trash", () => {
  it("deletes a draft with its version, lines and conversion link, and leaves numbering alone", async () => {
    const { db, services, customer, draftFor } = await seed();
    const quote = await services.documents.finalize((await services.documents.createDraft("QUOTATION", await draftFor(customer.id))).id);
    const [line] = quote.version.lines;
    if (!line) throw new Error("line missing");
    const proforma = await services.documents.convert(quote.id, [{ sourceLineId: line.id, quantityMilli: line.quantityMilli }]);
    expect(proforma.status).toBe("DRAFT");
    const sequences = await services.documents.numbering();

    await services.documents.deleteDraft(proforma.id);

    expect(await count(db, "SELECT count(*) AS n FROM documents WHERE id = ?", [proforma.id])).toBe(0);
    expect(await count(db, "SELECT count(*) AS n FROM document_versions WHERE document_id = ?", [proforma.id])).toBe(0);
    expect(await count(db, "SELECT count(*) AS n FROM document_lines")).toBe(1);
    expect(await count(db, "SELECT count(*) AS n FROM document_relations")).toBe(0);
    expect((await services.documents.get(quote.id)).status).toBe("FINALIZED");
    expect(await services.documents.numbering()).toEqual(sequences);
    const rows = await selectRows(
      db,
      z.object({ new_value: column.text().nullable(), old_value: column.text().nullable() }),
      "SELECT new_value, old_value FROM audit_logs WHERE action = 'document.draft_deleted'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.old_value).not.toContain("NC Cutter");
  });

  it("never deletes a finalized or cancelled document, but can hide and restore it without reusing its number", async () => {
    const { db, services, customer, draftFor } = await seed();
    const first = await services.documents.finalize((await services.documents.createDraft("QUOTATION", await draftFor(customer.id))).id);
    const draft = await services.documents.createDraft("QUOTATION", await draftFor(customer.id));

    await expect(services.documents.deleteDraft(first.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
    await expect(db.execute("DELETE FROM documents WHERE id = ?", [first.id])).rejects.toThrow();
    await expect(services.documents.moveToTrash(draft.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_TRASHABLE" });

    const hidden = await services.documents.moveToTrash(first.id);
    expect(hidden.trashedAt).not.toBeNull();
    expect(hidden.status).toBe("FINALIZED");
    expect(hidden.displayNumber).toBe(first.displayNumber);
    await expect(services.documents.moveToTrash(first.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_TRASHABLE" });
    expect((await services.documents.search(emptySearch())).map((row) => row.id)).toEqual([draft.id]);
    expect((await services.documents.search({ ...emptySearch(), trashed: true })).map((row) => row.id)).toEqual([first.id]);

    const second = await services.documents.finalize(draft.id);
    expect(second.sequenceNumber).toBe((first.sequenceNumber ?? 0) + 1);

    const cancelled = await services.documents.cancel(second.id, "Entered by mistake");
    expect((await services.documents.moveToTrash(cancelled.id)).trashedAt).not.toBeNull();
    expect(await services.documents.search(emptySearch())).toEqual([]);

    const back = await services.documents.restoreFromTrash(first.id);
    expect(back.trashedAt).toBeNull();
    expect(back.version).toEqual(first.version);
    expect((await services.documents.search(emptySearch())).map((row) => row.id)).toEqual([first.id]);
    expect(await count(db, "SELECT count(*) AS n FROM documents")).toBe(2);
    expect(await auditActions(db)).toEqual(expect.arrayContaining(["document.trashed", "document.restored"]));
  });

  it("keeps Trash owner-only, and the copilot neither sees trashed documents nor has a Trash tool", async () => {
    const { services, staffServices, customer, draftFor } = await seed();
    const finalized = await services.documents.finalize((await services.documents.createDraft("QUOTATION", await draftFor(customer.id))).id);

    const gateway = createCopilotGateway(services);
    const copilotSearch = async () => {
      const result = await executeTool(
        { id: "call-1", name: "search_documents", arguments: JSON.stringify({ query: "", type: null, status: null }) },
        { gateway, userText: "list documents", customers: [], products: [], confirmed: false },
      );
      expect(result.kind).toBe("result");
      return JSON.stringify(result);
    };
    expect(await copilotSearch()).toContain(finalized.id);

    await expect(staffServices.documents.moveToTrash(finalized.id)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await services.documents.moveToTrash(finalized.id);
    await expect(staffServices.documents.restoreFromTrash(finalized.id)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });

    expect(Object.keys(TOOL_SCHEMAS).filter((name) => /trash|restore|delete_customer/.test(name))).toEqual([]);
    expect(await copilotSearch()).not.toContain(finalized.id);
  });
});
