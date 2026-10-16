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

describe("renumber while restoring from Trash", () => {
  it("gives a trashed document another number, atomically, with the audit row, the counter, the PDF name and an untouched version", async () => {
    const { db, owner, host, services, issue } = await seed();
    const first = await issue();
    const second = await issue();
    expect([first.displayNumber, second.displayNumber]).toEqual(["QTN/2026-27/001", "QTN/2026-27/002"]);
    await services.documents.generatePdf(first.id, "en");
    await services.documents.moveToTrash(first.id);
    expect([...host.files.keys()]).toEqual([]);

    const restored = await services.documents.restoreFromTrash(first.id, "en", { sequence: 50 });
    expect(restored.trashedAt).toBeNull();
    expect(restored.sequenceNumber).toBe(50);
    expect(restored.displayNumber).toBe("QTN/2026-27/050");
    expect(restored.fiscalYear).toBe(first.fiscalYear);
    expect(restored.version).toEqual(first.version);
    expect(restored.status).toBe("FINALIZED");
    // The PDF carries the new number and no file keeps the old one.
    expect([...host.files.keys()]).toEqual(["generated/QTN_2026-27_050.pdf"]);
    // The counter moved past the new number, so 50 is never issued again.
    expect(await nextSequence(db)).toBe(51);
    expect((await issue()).displayNumber).toBe("QTN/2026-27/051");
    expect(await count(db, "SELECT count(*) AS n FROM documents WHERE sequence_number = 1")).toBe(0);

    const [audit] = await auditRows(db, "document.renumbered");
    expect(audit?.entity_id).toBe(first.id);
    expect(audit?.user_id).toBe(owner.id);
    expect(audit?.occurred_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(JSON.parse(audit?.old_value ?? "{}")).toEqual({ displayNumber: "QTN/2026-27/001", sequence: 1 });
    expect(JSON.parse(audit?.new_value ?? "{}")).toMatchObject({ displayNumber: "QTN/2026-27/050", sequence: 50, fiscalYear: "2026-27", nextSequenceRaisedTo: 51 });
    expect((await auditRows(db, "document.restored")).map((row) => row.entity_id)).toEqual([first.id]);
  });

  it("does not move the counter when the new number is below it, and treats the document's own number as a plain restore", async () => {
    const { db, services, issue } = await seed();
    const first = await issue();
    await issue();
    await issue();
    await services.documents.moveToTrash(first.id);
    expect(await nextSequence(db)).toBe(4);
    await services.documents.restoreFromTrash(first.id, undefined, { sequence: 1 });
    expect((await services.documents.get(first.id)).displayNumber).toBe("QTN/2026-27/001");
    expect(await auditRows(db, "document.renumbered")).toEqual([]);

    await services.documents.moveToTrash(first.id);
    const moved = await services.documents.restoreFromTrash(first.id, undefined, { sequence: 3 + 7 });
    expect(moved.displayNumber).toBe("QTN/2026-27/010");
    expect(await nextSequence(db)).toBe(11);
    await services.documents.moveToTrash(first.id);
    // Moving to a free number below the counter leaves the counter alone and frees 10 again.
    const lower = await services.documents.restoreFromTrash(first.id, undefined, { sequence: 8 });
    expect(lower.displayNumber).toBe("QTN/2026-27/008");
    expect(await nextSequence(db)).toBe(11);
  });

  it("refuses an approved document's number and another trashed document's number, and writes nothing", async () => {
    const { db, services, issue } = await seed();
    const first = await issue();
    const second = await issue();
    await services.documents.moveToTrash(first.id);
    const before = await nextSequence(db);

    const approved = await services.documents.restoreFromTrash(first.id, "en", { sequence: 2 }).catch((error: unknown) => error);
    expect(approved).toBeInstanceOf(DocumentValidationError);
    expect((approved as DocumentValidationError).fields).toEqual([{ path: "newSequence", code: "renumberTaken" }]);

    await services.documents.cancel(second.id, "Synthetic reason");
    await expect(services.documents.restoreFromTrash(first.id, "en", { sequence: 2 })).rejects.toMatchObject({
      fields: [{ path: "newSequence", code: "renumberTaken" }],
    });

    await services.documents.moveToTrash(second.id);
    const held = await services.documents.restoreFromTrash(first.id, "en", { sequence: 2 }).catch((error: unknown) => error);
    expect((held as DocumentValidationError).fields).toEqual([{ path: "newSequence", code: "renumberHeldByTrash" }]);

    for (const bad of [0, -3, 1.5, Number.NaN, 1_000_000_000]) {
      await expect(services.documents.restoreFromTrash(first.id, "en", { sequence: bad })).rejects.toMatchObject({
        fields: [{ path: "newSequence", code: "sequence" }],
      });
    }
    const unchanged = await services.documents.get(first.id);
    expect(unchanged.trashedAt).not.toBeNull();
    expect(unchanged.displayNumber).toBe("QTN/2026-27/001");
    expect(await nextSequence(db)).toBe(before);
    expect(await auditRows(db, "document.renumbered")).toEqual([]);
  });

  it("is only for a trashed issued document, only for the owner", async () => {
    const { db, services, staffServices, issue } = await seed();
    const quote = await issue();
    await expect(services.documents.restoreFromTrash(quote.id, "en", { sequence: 9 })).rejects.toMatchObject({ code: "DOCUMENT_NOT_TRASHABLE" });
    await services.documents.moveToTrash(quote.id);
    await expect(staffServices.documents.restoreFromTrash(quote.id, "en", { sequence: 9 })).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect((await services.documents.get(quote.id)).displayNumber).toBe("QTN/2026-27/001");
    expect(await auditRows(db, "document.renumbered")).toEqual([]);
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

  it("removes PDFs still under the old number before it changes, while the document is in Trash", async () => {
    const { host, services, issue } = await seed();
    const quote = await issue();
    await services.documents.moveToTrash(quote.id);
    host.files.set("generated/QTN_2026-27_001.pdf", quote.id);
    await services.documents.restoreFromTrash(quote.id, "en", { sequence: 4 });
    expect([...host.files.keys()]).toEqual(["generated/QTN_2026-27_004.pdf"]);

    await services.documents.moveToTrash(quote.id);
    host.failures.document = "generated/QTN_2026-27_004.pdf: file in use";
    await expect(services.documents.restoreFromTrash(quote.id, "en", { sequence: 6 })).rejects.toMatchObject({ code: "TRASH_FILES_FAILED" });
    const stillTrashed = await services.documents.get(quote.id);
    expect(stillTrashed.trashedAt).not.toBeNull();
    expect(stillTrashed.displayNumber).toBe("QTN/2026-27/004");
  });

  it("rolls the whole change back when any step of the restore fails", async () => {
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
    expect(after.displayNumber).toBe("QTN/2026-27/001");
    expect(await nextSequence(db)).toBe(2);
    expect(await auditRows(db, "document.renumbered")).toEqual([]);
  });

  it("leaves every immutability rule in force: no other edit, no number change outside Trash, no counter decrease", async () => {
    const { db, services, issue } = await seed();
    const quote = await issue();
    await services.documents.moveToTrash(quote.id);
    const direct = "UPDATE documents SET sequence_number = 5, display_number = 'QTN/2026-27/005' WHERE id = ?";
    await expect(db.execute(direct, [quote.id])).rejects.toThrow();
    await services.documents.restoreFromTrash(quote.id, undefined, { sequence: 5 });

    await expect(db.execute(direct.replace("5", "6").replace("005", "006"), [quote.id])).rejects.toThrow();
    await expect(db.execute("UPDATE documents SET display_number = 'X/1' WHERE id = ?", [quote.id])).rejects.toThrow();
    await expect(db.execute("UPDATE documents SET customer_id = NULL WHERE id = ?", [quote.id])).rejects.toThrow();
    await expect(db.execute("UPDATE document_versions SET notes = 'x' WHERE document_id = ?", [quote.id])).rejects.toThrow();
    await expect(db.execute("DELETE FROM documents WHERE id = ?", [quote.id])).rejects.toThrow();
    await expect(db.execute("UPDATE document_sequences SET next_sequence = 1")).rejects.toThrow();
    // The Settings rule is unchanged: the counter cannot be set back below the next number.
    await expect(
      services.documents.updateNumbering({ documentType: "QUOTATION", prefix: "QTN", sequenceDigits: 3, nextSequence: 1 }),
    ).rejects.toMatchObject({ fields: [{ code: "sequenceBackwards" }] });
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
    expect(JSON.parse(purged[0]?.new_value ?? "{}")).toMatchObject({ displayNumber: "QTN/2026-27/001", files: ["generated/QTN_2026-27_001.pdf"] });
    expect(await count(db, "SELECT count(*) AS n FROM audit_logs")).toBe(audits + 1);
    const kept = await services.documents.get(old.id);
    expect(kept.trashedAt).not.toBeNull();
    expect(kept.displayNumber).toBe("QTN/2026-27/001");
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
