import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { column, selectRows, type SqlDatabase, type SqlValue } from "@/core/database";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { recordAudit } from "@/modules/audit";
import { emptyCompanyInput } from "@/modules/company";
import { emptyCustomerInput } from "@/modules/customers";
import { DocumentValidationError, createDocumentService, emptySearch, type PdfRenderer } from "@/modules/documents";
import { emptyProductInput } from "@/modules/products";
import { fixedAccess, type Actor } from "@/modules/identity/access";
import { createMigratedDatabase } from "@/test/database";
import { createServices, type AppServices } from "./services";
import { TRASH_RETENTION_DAYS, daysLeftInTrash, runTrashRetention, startTrashRetention } from "./trash-retention";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

function person(role: Actor["role"], name: string): Actor {
  return { id: createUlid(), displayName: name, role, active: true };
}

const rows = selectRows;

async function count(db: SqlDatabase, sql: string, params: readonly SqlValue[] = []): Promise<number> {
  return (await rows(db, z.object({ n: column.integer() }), sql, params))[0]?.n ?? 0;
}

async function auditRows(db: SqlDatabase, action: string) {
  return rows(
    db,
    z.object({ user_id: column.text().nullable(), entity_id: column.text(), old_value: column.text().nullable(), new_value: column.text().nullable(), occurred_at: column.text() }),
    "SELECT user_id, entity_id, old_value, new_value, occurred_at FROM audit_logs WHERE action = ? ORDER BY rowid",
    [action],
  );
}

/** The host's file side in memory: PDFs written per document, removed on request. */
function fakeHost() {
  const files = new Map<string, string>();
  const calls: string[] = [];
  const failures = { customer: null as string | null, document: null as string | null };
  const renderer: PdfRenderer = {
    render: (request) => {
      const path = `generated/${request.fileName}`;
      const id = (JSON.parse(request.data) as { documentId: string }).documentId;
      files.set(path, id);
      return Promise.resolve({ path, exportPath: null, exportError: null });
    },
    open: () => Promise.resolve(),
    removeDocumentFiles: (documentId) => {
      calls.push(`remove ${documentId}`);
      if (failures.document) return Promise.reject(new Error(`io: trashFiles: could not remove 1 file(s): ${failures.document}`));
      const removed = [...files].filter(([, id]) => id === documentId).map(([path]) => path);
      for (const path of removed) files.delete(path);
      return Promise.resolve(removed.sort());
    },
    removeCustomerFiles: (customerId) => {
      calls.push(`removeCustomer ${customerId}`);
      if (failures.customer) return Promise.reject(new Error(`io: trashFiles: could not remove 1 file(s): ${failures.customer}`));
      return Promise.resolve({ removed: [`Customers/${customerId}/a.pdf`], kept: [] });
    },
    restoreCustomerFiles: () => Promise.resolve([]),
  };
  return { files, calls, renderer, failures };
}

async function seed() {
  const db = createMigratedDatabase();
  const owner = person("OWNER", "Sample Owner");
  const staff = person("STAFF", "Sample Staff");
  const host = fakeHost();
  const services = createServices(db, host.renderer, fixedAccess(owner));
  const staffServices = createServices(db, host.renderer, fixedAccess(staff));
  await services.company.save({
    ...emptyCompanyInput(),
    legalName: "Sample Industries",
    gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]),
    stateCode: "27",
    signatoryName: "Sample Signatory",
  });
  const customer = await services.customers.create({
    ...emptyCustomerInput(),
    name: "Sample Customer",
    gstin: gstin(["29", "XYZZZ", "0000", "B", "1Z"]),
    phone: "020-4000-0003",
  });
  const product = await services.products.create({ ...emptyProductInput(), name: "NC Cutter", hsnSac: "0000", gstRate: "1800", unit: "NOS", price: "100" });
  const issue = async () => {
    const draft = await services.documents.createDraft("QUOTATION", {
      ...(await services.documents.newDraft("QUOTATION")),
      customerId: customer.id,
      lines: [await services.documents.lineFromProduct(product.id)],
    });
    return services.documents.finalize(draft.id);
  };
  return { db, owner, staff, host, services, staffServices, customer, issue };
}

async function nextSequence(db: SqlDatabase): Promise<number> {
  return (await rows(db, z.object({ n: column.integer() }), "SELECT next_sequence AS n FROM document_sequences WHERE document_type = 'QUOTATION'"))[0]?.n ?? 0;
}

const lowerTo = (services: AppServices, nextSequence: number) =>
  services.documents.updateNumbering({ documentType: "QUOTATION", prefix: "QTN", sequenceDigits: 3, nextSequence });

describe("a document in Trash holds no number; restoring needs one", () => {
  it("releases the number when the document goes to Trash, with the old number in the audit rows, and shows XXX", async () => {
    const { db, owner, host, services, issue } = await seed();
    const first = await issue();
    await issue();
    await services.documents.generatePdf(first.id, "en");

    const trashed = await services.documents.moveToTrash(first.id);
    expect(trashed.displayNumber).toBe("XXX");
    expect(trashed.sequenceNumber).toBeNull();
    expect(trashed.fiscalYear).toBe(first.fiscalYear);
    expect(trashed.version).toEqual(first.version);
    expect([...host.files.keys()]).toEqual([]);
    expect((await services.documents.search({ ...emptySearch(), trashed: true })).map((row) => row.displayNumber)).toEqual(["XXX"]);

    const [trashAudit] = await auditRows(db, "document.trashed");
    expect(JSON.parse(trashAudit?.old_value ?? "{}")).toEqual({ displayNumber: "QTN/2026-27/001", sequence: 1 });
    const [released] = await auditRows(db, "document.number_released");
    expect(released?.entity_id).toBe(first.id);
    expect(released?.user_id).toBe(owner.id);
    expect(JSON.parse(released?.old_value ?? "{}")).toMatchObject({ displayNumber: "QTN/2026-27/001", sequence: 1, fiscalYear: "2026-27" });
    // The number is free for another document of the same type and year.
    expect(await count(db, "SELECT count(*) AS n FROM documents WHERE sequence_number = 1 AND display_number = 'QTN/2026-27/001'")).toBe(0);
  });

  it("restore always needs a number; the document's old number is free, a live one is not", async () => {
    const { db, owner, host, services, staffServices, issue } = await seed();
    const first = await issue();
    const second = await issue();
    await services.documents.generatePdf(first.id, "en");
    await services.documents.moveToTrash(first.id);
    const before = await nextSequence(db);

    await expect(services.documents.restoreFromTrash(first.id, "en", undefined as never)).rejects.toMatchObject({
      fields: [{ path: "newSequence", code: "numberRequired" }],
    });
    await expect(staffServices.documents.restoreFromTrash(first.id, "en", { sequence: 9 })).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await expect(services.documents.restoreFromTrash(second.id, "en", { sequence: 9 })).rejects.toMatchObject({ code: "DOCUMENT_NOT_TRASHABLE" });
    for (const bad of [0, -3, 1.5, Number.NaN, 900_000_000]) {
      await expect(services.documents.restoreFromTrash(first.id, "en", { sequence: bad })).rejects.toMatchObject({
        fields: [{ path: "newSequence", code: "sequence" }],
      });
    }
    const taken = await services.documents.restoreFromTrash(first.id, "en", { sequence: 2 }).catch((error: unknown) => error);
    expect(taken).toBeInstanceOf(DocumentValidationError);
    expect((taken as DocumentValidationError).fields).toEqual([{ path: "newSequence", code: "renumberTaken" }]);
    const unchanged = await services.documents.get(first.id);
    expect(unchanged.trashedAt).not.toBeNull();
    expect(unchanged.displayNumber).toBe("XXX");
    expect(await nextSequence(db)).toBe(before);
    expect(await auditRows(db, "document.number_assigned")).toEqual([]);

    // The number it used to hold is free again.
    const same = await services.documents.restoreFromTrash(first.id, "en", { sequence: 1 });
    expect(same.displayNumber).toBe("QTN/2026-27/001");
    expect(same.version).toEqual(first.version);
    expect([...host.files.keys()]).toEqual(["generated/QTN_2026-27_001.pdf"]);

    // Another number: the PDF carries it, the counter moves past it, the audit row records who and what.
    await services.documents.moveToTrash(first.id);
    const moved = await services.documents.restoreFromTrash(first.id, "en", { sequence: 50 });
    expect(moved.displayNumber).toBe("QTN/2026-27/050");
    expect(moved.sequenceNumber).toBe(50);
    expect([...host.files.keys()]).toEqual(["generated/QTN_2026-27_050.pdf"]);
    expect(await nextSequence(db)).toBe(51);
    expect((await issue()).displayNumber).toBe("QTN/2026-27/051");
    const assigned = await auditRows(db, "document.number_assigned");
    const last = assigned[assigned.length - 1];
    expect(last?.user_id).toBe(owner.id);
    expect(JSON.parse(last?.new_value ?? "{}")).toMatchObject({ displayNumber: "QTN/2026-27/050", sequence: 50, fiscalYear: "2026-27", nextSequenceRaisedTo: 51 });
    expect(await auditRows(db, "document.restored")).toHaveLength(2);

    // A number below the counter leaves the counter alone.
    await services.documents.moveToTrash(first.id);
    expect((await services.documents.restoreFromTrash(first.id, "en", { sequence: 8 })).displayNumber).toBe("QTN/2026-27/008");
    expect(await nextSequence(db)).toBe(52);
  });

  it("renumbers a cancelled document and prints the cancelled file name under the new number", async () => {
    const { host, services, issue } = await seed();
    const cancelled = await services.documents.cancel((await issue()).id, "Synthetic reason");
    await services.documents.moveToTrash(cancelled.id);
    const back = await services.documents.restoreFromTrash(cancelled.id, "en", { sequence: 7 });
    expect(back.status).toBe("CANCELLED");
    expect(back.displayNumber).toBe("QTN/2026-27/007");
    expect([...host.files.keys()]).toEqual(["generated/QTN_2026-27_007-cancelled.pdf"]);
  });

  it("keeps the number held, and the counter blocked, while a failed file removal is pending, then releases it", async () => {
    const { host, services, issue } = await seed();
    const quote = await issue();
    await services.documents.generatePdf(quote.id, "en");
    host.failures.document = "generated/QTN_2026-27_001.pdf: file in use";
    await expect(services.documents.moveToTrash(quote.id)).rejects.toMatchObject({ code: "TRASH_FILES_FAILED" });
    const held = await services.documents.get(quote.id);
    expect(held.trashedAt).not.toBeNull();
    expect(held.displayNumber).toBe("QTN/2026-27/001");
    await expect(lowerTo(services, 1)).rejects.toMatchObject({ fields: [{ code: "sequenceInUse" }] });

    host.failures.document = null;
    await services.documents.removeTrashedFiles(quote.id);
    expect((await services.documents.get(quote.id)).displayNumber).toBe("XXX");
    expect((await lowerTo(services, 1)).nextSequence).toBe(1);
    // A document still holding its number can be restored with a number too.
  });

  it("rolls the whole restore back when any step fails", async () => {
    const { db, owner, services, issue } = await seed();
    const quote = await issue();
    await services.documents.moveToTrash(quote.id);
    const failing = createDocumentService(db, {
      access: fixedAccess(owner),
      audit: (tx, record) => {
        if (record.action === "document.restored") return Promise.reject(new Error("audit failed"));
        return recordAudit(tx, record);
      },
    });
    await expect(failing.restoreFromTrash(quote.id, undefined, { sequence: 90 })).rejects.toThrow("audit failed");
    const after = await services.documents.get(quote.id);
    expect(after.trashedAt).not.toBeNull();
    expect(after.displayNumber).toBe("XXX");
    expect(await nextSequence(db)).toBe(2);
    expect(await auditRows(db, "document.number_assigned")).toEqual([]);
  });

  it("changes the number only by trashing and restoring: every other edit, direct number change and delete is refused", async () => {
    const { db, services, issue } = await seed();
    const quote = await issue();
    const direct = (sequence: number) => db.execute("UPDATE documents SET sequence_number = ?, display_number = ? WHERE id = ?", [sequence, `QTN/2026-27/${String(sequence).padStart(3, "0")}`, quote.id]);
    await expect(direct(5)).rejects.toThrow();
    await services.documents.moveToTrash(quote.id);
    await expect(direct(5)).rejects.toThrow();
    await services.documents.restoreFromTrash(quote.id, undefined, { sequence: 5 });
    await expect(direct(6)).rejects.toThrow();
    await expect(db.execute("UPDATE documents SET display_number = 'XXX~x' WHERE id = ?", [quote.id])).rejects.toThrow();
    await expect(db.execute("UPDATE documents SET customer_id = NULL WHERE id = ?", [quote.id])).rejects.toThrow();
    await expect(db.execute("UPDATE document_versions SET notes = 'x' WHERE document_id = ?", [quote.id])).rejects.toThrow();
    await expect(db.execute("DELETE FROM documents WHERE id = ?", [quote.id])).rejects.toThrow();
  });
});

describe("the Settings counter can be lowered when no live document is at or above the new value", () => {
  it("goes to 1 with no documents at all, and to exactly the highest number plus one", async () => {
    const { services, issue } = await seed();
    expect((await lowerTo(services, 40)).nextSequence).toBe(40);
    expect((await lowerTo(services, 1)).nextSequence).toBe(1);
    expect((await issue()).displayNumber).toBe("QTN/2026-27/001");
    expect((await issue()).displayNumber).toBe("QTN/2026-27/002");
    await lowerTo(services, 200);
    await issue();
    // The highest number in use is 200: 201 is the lowest allowed.
    expect((await services.documents.numbering()).find((row) => row.series.documentType === "QUOTATION")?.lowestAllowed).toBe(201);
    await expect(lowerTo(services, 200)).rejects.toMatchObject({ fields: [{ path: "nextSequence", code: "sequenceInUse" }] });
    await expect(lowerTo(services, 5)).rejects.toMatchObject({ fields: [{ path: "nextSequence", code: "sequenceInUse" }] });
    expect((await lowerTo(services, 201)).nextSequence).toBe(201);
    expect((await lowerTo(services, 250)).nextSequence).toBe(250);
    await expect(lowerTo(services, 900_000_000)).rejects.toMatchObject({ fields: [{ code: "sequence" }] });
    await expect(lowerTo(services, 0)).rejects.toMatchObject({ fields: [{ code: "sequence" }] });
  });

  it("ignores documents in Trash: lowering to 1 works, a new document takes 1, and the trashed one needs a new number", async () => {
    const { db, services, issue } = await seed();
    const test1 = await issue();
    const test2 = await issue();
    // A live document at or above the new value still blocks it.
    await expect(lowerTo(services, 1)).rejects.toMatchObject({ fields: [{ code: "sequenceInUse" }] });
    await services.documents.moveToTrash(test2.id);
    await expect(lowerTo(services, 1)).rejects.toMatchObject({ fields: [{ code: "sequenceInUse" }] });
    expect((await services.documents.numbering())[0]?.lowestAllowed).toBe(2);
    await services.documents.moveToTrash(test1.id);
    expect((await services.documents.numbering())[0]?.lowestAllowed).toBe(1);
    expect((await lowerTo(services, 1)).nextSequence).toBe(1);

    const fresh = await issue();
    expect(fresh.displayNumber).toBe("QTN/2026-27/001");
    expect((await issue()).displayNumber).toBe("QTN/2026-27/002");
    expect((await services.documents.get(test1.id)).displayNumber).toBe("XXX");
    // Restoring a trashed document forces a choice, and 1 is now taken by a live document.
    await expect(services.documents.restoreFromTrash(test1.id, "en", { sequence: 1 })).rejects.toMatchObject({ fields: [{ code: "renumberTaken" }] });
    const back = await services.documents.restoreFromTrash(test1.id, "en", { sequence: 3 });
    expect(back.displayNumber).toBe("QTN/2026-27/003");
    expect(await nextSequence(db)).toBe(4);
    // Everything is audited.
    expect((await auditRows(db, "document.number_released")).map((row) => row.entity_id)).toEqual([test2.id, test1.id]);
    expect(await auditRows(db, "document.number_assigned")).toHaveLength(1);
  });

  it("is refused for staff, by the service and by the database", async () => {
    const { db, staffServices, issue, services } = await seed();
    await issue();
    await expect(lowerTo(staffServices, 1)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await services.documents.moveToTrash((await services.documents.search({ ...emptySearch() }))[0]?.id ?? "");
    // The database trigger itself allows a lowering only below no real number, however it is asked.
    await issue();
    await expect(db.execute("UPDATE document_sequences SET next_sequence = 1 WHERE document_type = 'QUOTATION'")).rejects.toThrow();
  });
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2030-06-30T10:00:00.000Z");
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
const clock = () => Promise.resolve(new Date(NOW).toISOString());

async function setTrashedAt(db: SqlDatabase, table: "customer_trash" | "document_trash", id: string, when: string) {
  await db.execute(`UPDATE ${table} SET trashed_at = ? WHERE ${table === "customer_trash" ? "customer_id" : "document_id"} = ?`, [when, id]);
}

function ownerActor(owner: Actor) {
  return { id: owner.id, displayName: owner.displayName, role: owner.role };
}

describe("30-day Trash clean-up", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function unusedCustomer(services: AppServices, name: string) {
    return services.customers.create({ ...emptyCustomerInput(), name, gstin: "", phone: "020-4000-0009" });
  }

  it("deletes an unused customer after 31 days, keeps one at 29 days, and writes one audit row", async () => {
    const { db, owner, host, services } = await seed();
    const young = await unusedCustomer(services, "Young Customer");
    const old = await unusedCustomer(services, "Old Customer");
    for (const customer of [young, old]) await services.customers.moveToTrash(customer.id);
    await setTrashedAt(db, "customer_trash", young.id, at(TRASH_RETENTION_DAYS - 1));
    await setTrashedAt(db, "customer_trash", old.id, at(TRASH_RETENTION_DAYS + 1));

    const outcome = await runTrashRetention(services, ownerActor(owner), clock);
    expect(outcome.customersDeleted).toEqual([old.id]);
    await expect(services.customers.get(old.id)).rejects.toMatchObject({ code: "CUSTOMER_NOT_FOUND" });
    expect((await services.customers.get(young.id)).trashedAt).not.toBeNull();
    expect(host.calls).toEqual([`removeCustomer ${old.id}`]);
    const [purged] = await auditRows(db, "trash.customer_purged");
    expect(purged?.entity_id).toBe(old.id);
    expect(purged?.user_id).toBe(owner.id);
    expect(await auditRows(db, "trash.customer_purged")).toHaveLength(1);
    expect(await auditRows(db, "customer.deleted")).toHaveLength(1);

    // Exactly on the limit counts as due; nothing is repeated.
    await setTrashedAt(db, "customer_trash", young.id, at(TRASH_RETENTION_DAYS));
    expect((await runTrashRetention(services, ownerActor(owner), clock)).customersDeleted).toEqual([young.id]);
    expect((await runTrashRetention(services, ownerActor(owner), clock)).customersDeleted).toEqual([]);
  });

  it("never deletes a customer that a document or historical evidence refers to", async () => {
    const { db, owner, services, customer, issue } = await seed();
    await issue();
    await services.customers.moveToTrash(customer.id);
    await setTrashedAt(db, "customer_trash", customer.id, at(400));
    const outcome = await runTrashRetention(services, ownerActor(owner), clock);
    expect(outcome.customersDeleted).toEqual([]);
    expect((await services.customers.get(customer.id)).trashedAt).not.toBeNull();
  });

  it("keeps the customer when its files cannot be removed, and tries again on the next pass", async () => {
    const { db, owner, host, services } = await seed();
    const old = await unusedCustomer(services, "Old Customer");
    await services.customers.moveToTrash(old.id);
    await setTrashedAt(db, "customer_trash", old.id, at(40));
    host.failures.customer = "Customers/x/a.pdf: file in use";

    const failed = await runTrashRetention(services, ownerActor(owner), clock);
    expect(failed.customersDeleted).toEqual([]);
    expect(failed.skipped).toEqual([{ kind: "customer", id: old.id, reason: "TRASH_FILES_FAILED" }]);
    expect((await services.customers.get(old.id)).trashedAt).not.toBeNull();
    expect(await auditRows(db, "trash.customer_purged")).toEqual([]);

    host.failures.customer = null;
    expect((await runTrashRetention(services, ownerActor(owner), clock)).customersDeleted).toEqual([old.id]);
  });

  it("removes only the leftover PDFs of a document trashed 31 days ago and keeps its record, number and audit history", async () => {
    const { db, owner, host, services, issue } = await seed();
    const old = await issue();
    const recent = await issue();
    await services.documents.moveToTrash(old.id);
    await services.documents.moveToTrash(recent.id);
    // A PDF reappears on disk (for example restored from a copy) after the document went to Trash.
    host.files.set("generated/QTN_2026-27_001.pdf", old.id);
    host.files.set("generated/QTN_2026-27_002.pdf", recent.id);
    await setTrashedAt(db, "document_trash", old.id, at(31));
    await setTrashedAt(db, "document_trash", recent.id, at(29));
    const audits = await count(db, "SELECT count(*) AS n FROM audit_logs");

    const outcome = await runTrashRetention(services, ownerActor(owner), clock);
    expect(outcome.documentsCleaned).toEqual([old.id]);
    expect([...host.files.keys()]).toEqual(["generated/QTN_2026-27_002.pdf"]);
    const purged = await auditRows(db, "trash.files_purged");
    expect(purged.map((row) => row.entity_id)).toEqual([old.id]);
    expect(JSON.parse(purged[0]?.new_value ?? "{}")).toMatchObject({ displayNumber: "XXX", files: ["generated/QTN_2026-27_001.pdf"] });
    expect(await count(db, "SELECT count(*) AS n FROM audit_logs")).toBe(audits + 1);
    const kept = await services.documents.get(old.id);
    expect(kept.trashedAt).not.toBeNull();
    expect(kept.displayNumber).toBe("XXX");
    expect(kept.version).toEqual(old.version);

    // Nothing left to remove: no further work and no further audit rows.
    const again = await runTrashRetention(services, ownerActor(owner), clock);
    expect(again.documentsCleaned).toEqual([]);
    expect(await count(db, "SELECT count(*) AS n FROM audit_logs")).toBe(audits + 1);
    expect(await count(db, "SELECT count(*) AS n FROM documents")).toBe(2);
  });

  it("keeps the record when a file cannot be removed and records the failure once", async () => {
    const { db, owner, host, services, issue } = await seed();
    const old = await issue();
    await services.documents.moveToTrash(old.id);
    host.files.set("generated/QTN_2026-27_001.pdf", old.id);
    await setTrashedAt(db, "document_trash", old.id, at(60));
    host.failures.document = "generated/QTN_2026-27_001.pdf: file in use";

    for (let pass = 0; pass < 3; pass += 1) {
      const outcome = await runTrashRetention(services, ownerActor(owner), clock);
      expect(outcome.skipped).toEqual([{ kind: "document", id: old.id, reason: "TRASH_FILES_FAILED" }]);
    }
    expect(await auditRows(db, "trash.files_purge_failed")).toHaveLength(1);
    expect((await services.documents.get(old.id)).trashedAt).not.toBeNull();
    host.failures.document = null;
    expect((await runTrashRetention(services, ownerActor(owner), clock)).documentsCleaned).toEqual([old.id]);
  });

  it("starts the 30 days again when an item is restored and trashed later", async () => {
    const { db, owner, services } = await seed();
    const customer = await unusedCustomer(services, "Back And Forth");
    await services.customers.moveToTrash(customer.id);
    await setTrashedAt(db, "customer_trash", customer.id, at(31));
    await services.customers.restoreFromTrash(customer.id);
    await services.customers.moveToTrash(customer.id);
    // The real database clock: the fresh Trash row is days old, not 31.
    const outcome = await runTrashRetention(services, ownerActor(owner));
    expect(outcome.customersDeleted).toEqual([]);
    expect((await services.customers.trash()).map((row) => row.id)).toEqual([customer.id]);
  });

  it("does nothing for staff, and the services refuse staff anyway", async () => {
    const { db, staff, staffServices, services } = await seed();
    const customer = await unusedCustomer(services, "Old Customer");
    await services.customers.moveToTrash(customer.id);
    await setTrashedAt(db, "customer_trash", customer.id, at(90));
    expect(await runTrashRetention(staffServices, { id: staff.id, displayName: staff.displayName, role: "STAFF" }, clock)).toEqual({
      customersDeleted: [],
      documentsCleaned: [],
      skipped: [],
    });
    await expect(staffServices.documents.purgeTrashedFiles(customer.id)).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect((await services.customers.get(customer.id)).trashedAt).not.toBeNull();
  });

  it("leaves drafts and everything outside Trash alone", async () => {
    const { db, owner, services, customer, issue } = await seed();
    const draft = await services.documents.createDraft("QUOTATION", {
      ...(await services.documents.newDraft("QUOTATION")),
      customerId: customer.id,
    });
    const active = await issue();
    await runTrashRetention(services, ownerActor(owner), clock);
    expect((await services.documents.get(draft.id)).status).toBe("DRAFT");
    expect((await services.documents.get(active.id)).trashedAt).toBeNull();
    expect((await services.documents.search({ ...emptySearch(), trashed: true })).length).toBe(0);
    expect(await count(db, "SELECT count(*) AS n FROM audit_logs WHERE action LIKE 'trash.%'")).toBe(0);
  });

  it("counts the days left and runs after sign-in and then every hour", async () => {
    expect(daysLeftInTrash(at(0), NOW)).toBe(30);
    expect(daysLeftInTrash(at(29), NOW)).toBe(1);
    expect(daysLeftInTrash(at(31), NOW)).toBe(0);

    vi.useFakeTimers();
    const { db, owner, services } = await seed();
    const old = await unusedCustomer(services, "Old Customer");
    await services.customers.moveToTrash(old.id);
    await db.execute("UPDATE customer_trash SET trashed_at = '2000-01-01T00:00:00.000Z' WHERE customer_id = ?", [old.id]);
    const trashRuns = vi.spyOn(services.customers, "trash");
    const stop = startTrashRetention(services, ownerActor(owner), 60 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(trashRuns).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(trashRuns).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(trashRuns).toHaveBeenCalledTimes(2);
    await expect(services.customers.get(old.id)).rejects.toMatchObject({ code: "CUSTOMER_NOT_FOUND" });
  });
});
