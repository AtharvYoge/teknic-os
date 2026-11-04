import { z } from "zod";
import { describe, expect, it } from "vitest";
import { column, selectRows, type SqlDatabase } from "@/core/database";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { calculateDocument } from "@/core/money";
import { recordAudit } from "@/modules/audit";
import { createCompanyService, emptyCompanyInput, termsForEveryType } from "@/modules/company";
import { createCustomerService, emptyCustomerInput } from "@/modules/customers";
import { createProductService, emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import { createDocumentRepository } from "../data/document-repository";
import { emptySearch, type DocumentDraftInput, type DraftLineInput } from "../domain/model";
import { versionToInput } from "../domain/text";
import { DocumentValidationError } from "../domain/validation";
import { createDocumentService } from "./document-service";
import type { PdfRenderRequest, PdfRenderer } from "./pdf";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const COMPANY_GSTIN = gstin(["27", "SAMPL", "0000", "A", "1Z"]);
const CUSTOMER_GSTIN_MH = gstin(["27", "XYZZZ", "0000", "B", "1Z"]);
const CUSTOMER_GSTIN_KA = gstin(["29", "XYZZZ", "0000", "B", "1Z"]);

const auditRow = z.object({ action: column.text(), entity_id: column.text(), new_value: column.text().nullable() });

interface Setup {
  db: SqlDatabase;
  instant: { value: string };
  documents: ReturnType<typeof createDocumentService>;
  companyId: string;
  interCustomerId: string;
  intraCustomerId: string;
  productId: string;
  services: {
    company: ReturnType<typeof createCompanyService>;
    customers: ReturnType<typeof createCustomerService>;
    products: ReturnType<typeof createProductService>;
  };
}

async function setup(): Promise<Setup> {
  const db = createMigratedDatabase();
  const instant = { value: "2030-04-01T04:30:00.000Z" };
  const company = createCompanyService(db);
  const customers = createCustomerService(db);
  const products = createProductService(db);
  const profile = await company.save({
    ...emptyCompanyInput(),
    legalName: "Sample Industries",
    gstin: COMPANY_GSTIN,
    stateCode: "27",
    signatoryName: "Sample Signatory",
    termsByType: termsForEveryType("Synthetic terms"),
    jurisdiction: "Pune",
  });
  const inter = await customers.create({ ...emptyCustomerInput(), name: "Sample Customer", gstin: CUSTOMER_GSTIN_KA });
  const intra = await customers.create({ ...emptyCustomerInput(), name: "ABC Engineering Pvt Ltd", gstin: CUSTOMER_GSTIN_MH });
  const product = await products.create({
    ...emptyProductInput(),
    name: "NC Cutter",
    hsnSac: "0000",
    gstRate: "1800",
    unit: "NOS",
    price: "8,50,000",
  });
  const documents = createDocumentService(db, { clock: { ulid: createUlid, now: () => instant.value } });
  return {
    db,
    instant,
    documents,
    companyId: profile.id,
    interCustomerId: inter.id,
    intraCustomerId: intra.id,
    productId: product.id,
    services: { company, customers, products },
  };
}

async function draftFor(s: Setup, customerId: string, lines: DraftLineInput[], extra: Partial<DocumentDraftInput> = {}) {
  const base = await s.documents.newDraft("QUOTATION");
  return { ...base, customerId, lines, ...extra };
}

async function cutterLine(s: Setup, overrides: Partial<DraftLineInput> = {}): Promise<DraftLineInput> {
  return { ...(await s.documents.lineFromProduct(s.productId)), ...overrides };
}

async function actions(db: SqlDatabase, entityId?: string): Promise<string[]> {
  const rows = await selectRows(db, auditRow, "SELECT action, entity_id, new_value FROM audit_logs WHERE entity_type = 'document' ORDER BY rowid");
  return rows.filter((row) => entityId === undefined || row.entity_id === entityId).map((row) => row.action);
}

async function count(db: SqlDatabase, table: string): Promise<number> {
  const rows = await selectRows(db, z.object({ n: column.integer() }), `SELECT count(*) AS n FROM ${table}`);
  return rows[0]?.n ?? 0;
}

describe("document schema", () => {
  it("rejects a bad status, a duplicate number, and any change to a finalized version", async () => {
    const s = await setup();
    const draft = await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    await expect(s.db.execute("UPDATE documents SET status = 'OPEN' WHERE id = ?", [draft.id])).rejects.toMatchObject({
      code: "DB_CHECK_VIOLATION",
    });
    await expect(
      s.db.execute("INSERT INTO document_lines (id, version_id, line_no, product_name, unit_price_paise, quantity_milli, discount_kind, gst_rate_bp) VALUES (?, ?, 1, 'X', 1, 1, 'NONE', 1800)", [
        createUlid(),
        createUlid(),
      ]),
    ).rejects.toMatchObject({ code: "DB_FOREIGN_KEY_VIOLATION" });

    const finalized = await s.documents.finalize(draft.id);
    const versionId = finalized.version.id;
    await expect(s.db.execute("UPDATE document_versions SET notes = 'changed' WHERE id = ?", [versionId])).rejects.toMatchObject({
      code: "DB_FAILURE",
    });
    await expect(s.db.execute("UPDATE document_lines SET unit_price_paise = 1 WHERE version_id = ?", [versionId])).rejects.toMatchObject({
      code: "DB_FAILURE",
    });
    await expect(s.db.execute("DELETE FROM document_lines WHERE version_id = ?", [versionId])).rejects.toMatchObject({ code: "DB_FAILURE" });
    await expect(s.db.execute("DELETE FROM documents WHERE id = ?", [draft.id])).rejects.toMatchObject({ code: "DB_FAILURE" });
    await expect(s.db.execute("UPDATE documents SET display_number = 'X' WHERE id = ?", [draft.id])).rejects.toMatchObject({
      code: "DB_FAILURE",
    });
    await expect(
      s.db.execute(
        "UPDATE document_sequences SET next_sequence = 1 WHERE document_type = 'QUOTATION'",
      ),
    ).rejects.toMatchObject({ code: "DB_FAILURE" });

    const other = await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    await expect(
      s.db.execute(
        "UPDATE documents SET status = 'FINALIZED', fiscal_year = ?, sequence_number = ?, display_number = 'QTN/other' WHERE id = ?",
        [finalized.fiscalYear, finalized.sequenceNumber, other.id],
      ),
    // Schema 24 (user-approved): a repeated number is allowed; the editor warns instead.
    ).resolves.toMatchObject({ changes: 1 });
  });
});

describe("document lifecycle", () => {
  it("creates, edits, finalizes and then refuses to change a quotation", async () => {
    const s = await setup();
    const input = await draftFor(s, s.interCustomerId, [await cutterLine(s)]);
    expect(input.terms).toBe("Synthetic terms");
    expect(input.documentDate).toBe("2030-04-01");

    const draft = await s.documents.createDraft("QUOTATION", input);
    expect(draft.status).toBe("DRAFT");
    expect(draft.displayNumber).toBeNull();
    expect(draft.version.totals?.grandTotalPaise).toBe(100_300_000);
    expect(draft.version.taxType).toBe("INTER");

    const edited = await s.documents.updateDraft(draft.id, {
      ...input,
      lines: [await cutterLine(s, { quantity: "2", unitPrice: "8,20,000", discountKind: "PERCENT", discountValue: "10" })],
      advances: [{ receivedOn: "2030-04-02", amount: "2,00,000", reference: "Synthetic advance" }],
      terms: "Edited synthetic terms",
    });
    const expected = calculateDocument({
      lines: [{ quantityMilli: 2000, unitPricePaise: 82_000_000, discount: { kind: "percent", basisPoints: 1000 }, gstRateBp: 1800 }],
      taxContext: { companyStateCode: "27", customerStateCode: "29", taxType: "INTER" },
      advancesPaise: [20_000_000],
    });
    expect(edited.version.totals?.grandTotalPaise).toBe(expected.grandTotalPaise);
    expect(edited.version.totals?.balanceDuePaise).toBe(expected.balanceDuePaise);
    expect(edited.version.lines[0]?.amounts?.taxablePaise).toBe(expected.lines[0]?.taxablePaise);
    expect(edited.version.terms).toBe("Edited synthetic terms");

    const finalized = await s.documents.finalize(draft.id);
    expect(finalized.status).toBe("FINALIZED");
    expect(finalized.displayNumber).toBe("QTN/2030-31/001");
    expect(finalized.version.isFinal).toBe(true);
    expect(finalized.version.issuerSnapshot?.legalName).toBe("Sample Industries");
    expect(finalized.version.customerSnapshot?.name).toBe("Sample Customer");
    expect(finalized.version.totals?.grandTotalPaise).toBe(expected.grandTotalPaise);

    await expect(s.documents.updateDraft(draft.id, input)).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
    await expect(s.documents.finalize(draft.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
    await expect(s.documents.deleteDraft(draft.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });

    const cancelled = await s.documents.cancel(draft.id, "Synthetic reason");
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.displayNumber).toBe("QTN/2030-31/001");
    expect(cancelled.version.totals).toEqual(finalized.version.totals);
    await expect(s.documents.cancel(draft.id, "again")).rejects.toMatchObject({ code: "DOCUMENT_CANNOT_BE_CANCELLED" });
    await expect(s.documents.updateDraft(draft.id, input)).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
    expect((await s.documents.search({ ...emptySearch(), status: "CANCELLED" })).map((row) => row.id)).toEqual([draft.id]);

    expect(await actions(s.db, draft.id)).toEqual([
      "document.created",
      "document.lines_changed",
      "document.terms_changed",
      "document.advances_changed",
      "document.updated",
      "document.price_changed",
      "document.number_allocated",
      "document.finalized",
      "document.cancelled",
    ]);
  });

  it("deletes an unnumbered draft, and refuses to finalize without a customer or items", async () => {
    const s = await setup();
    const empty = await s.documents.createDraft("QUOTATION", await s.documents.newDraft("QUOTATION"));
    await expect(s.documents.finalize(empty.id)).rejects.toSatisfy(
      (error) =>
        error instanceof DocumentValidationError &&
        error.fields.some((field) => field.code === "customerRequired") &&
        error.fields.some((field) => field.code === "noLines"),
    );
    expect(await count(s.db, "document_sequences")).toBe(0);
    await s.documents.deleteDraft(empty.id);
    await expect(s.documents.get(empty.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_FOUND" });
    expect(await count(s.db, "document_versions")).toBe(0);
    expect(await actions(s.db, empty.id)).toEqual(["document.created", "document.draft_deleted"]);
  });

  it("writes nothing for invalid input, and rolls back a finalization whose audit fails", async () => {
    const s = await setup();
    await expect(
      s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s, { quantity: "-1" })])),
    ).rejects.toBeInstanceOf(DocumentValidationError);
    await expect(
      s.documents.createDraft(
        "QUOTATION",
        await draftFor(s, s.interCustomerId, [await cutterLine(s, { discountKind: "FIXED", discountValue: "9,00,000" })]),
      ),
    ).rejects.toSatisfy((error) => error instanceof DocumentValidationError && error.fields[0]?.path === "lines.0.discount");
    expect(await count(s.db, "documents")).toBe(0);
    expect(await count(s.db, "document_lines")).toBe(0);

    const failing = createDocumentService(s.db, {
      clock: { ulid: createUlid, now: () => s.instant.value },
      audit: async (tx, record) => {
        if (record.action === "document.finalized") throw new Error("audit failed");
        await recordAudit(tx, record);
      },
    });
    const draft = await failing.createDraft("TAX_INVOICE", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    await expect(failing.finalize(draft.id)).rejects.toThrow("audit failed");
    const after = await s.documents.get(draft.id);
    expect(after.status).toBe("DRAFT");
    expect(after.displayNumber).toBeNull();
    expect(after.version.isFinal).toBe(false);
    expect(await count(s.db, "document_sequences")).toBe(0);
    expect((await s.documents.finalize(draft.id)).displayNumber).toBe("INV/2030-31/001");
  });
});

describe("tax context", () => {
  it("uses CGST + SGST inside the state, IGST across states, and an explicit place of supply", async () => {
    const s = await setup();
    const intra = await s.documents.createDraft("TAX_INVOICE", await draftFor(s, s.intraCustomerId, [await cutterLine(s)]));
    expect(intra.version.taxType).toBe("INTRA");
    expect(intra.version.totals).toMatchObject({ cgstPaise: 7_650_000, sgstPaise: 7_650_000, igstPaise: 0, grandTotalPaise: 100_300_000 });

    const inter = await s.documents.createDraft("TAX_INVOICE", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    expect(inter.version.totals).toMatchObject({ cgstPaise: 0, sgstPaise: 0, igstPaise: 15_300_000 });

    const overridden = await s.documents.updateDraft(inter.id, {
      ...(await draftFor(s, s.interCustomerId, [await cutterLine(s)])),
      placeOfSupplyStateCode: "27",
    });
    expect(overridden.version.taxType).toBe("INTRA");
    expect(await actions(s.db, inter.id)).toContain("document.tax_changed");
    const finalized = await s.documents.finalize(inter.id);
    expect(finalized.version.placeOfSupplyStateCode).toBe("27");
    expect(finalized.version.totals?.cgstPaise).toBe(7_650_000);
  });
});

describe("snapshots", () => {
  it("keeps the finalized document and its PDF payload when the company, customer and product change", async () => {
    const s = await setup();
    const draft = await s.documents.createDraft("PROFORMA_INVOICE", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    const finalized = await s.documents.finalize(draft.id);
    const payload = await s.documents.pdfPayload(draft.id, "en");

    await s.services.company.save({ ...emptyCompanyInput(), legalName: "Renamed Industries", gstin: COMPANY_GSTIN, stateCode: "27", termsByType: termsForEveryType("New terms") });
    await s.services.customers.update(s.interCustomerId, { ...emptyCustomerInput(), name: "Renamed Customer" });
    await s.services.products.update(s.productId, { ...emptyProductInput(), name: "Renamed Cutter", gstRate: "2800", price: "9,00,000" });

    const reopened = await s.documents.get(draft.id);
    expect(reopened.version).toEqual(finalized.version);
    expect(reopened.version.issuerSnapshot?.legalName).toBe("Sample Industries");
    expect(reopened.version.customerSnapshot?.gstin).toBe(CUSTOMER_GSTIN_KA);
    expect(reopened.version.lines[0]?.productName).toBe("NC Cutter");
    expect(reopened.version.lines[0]?.unitPricePaise).toBe(85_000_000);
    expect(reopened.version.terms).toBe("Synthetic terms");
    expect(await s.documents.pdfPayload(draft.id, "en")).toEqual(payload);
  });

  it("captures the company and customer again at finalization, but keeps the line price chosen on the draft", async () => {
    const s = await setup();
    const draft = await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    await s.services.company.save({ ...emptyCompanyInput(), legalName: "Updated Industries", gstin: COMPANY_GSTIN, stateCode: "27" });
    await s.services.products.update(s.productId, { ...emptyProductInput(), name: "NC Cutter", gstRate: "1800", price: "9,00,000" });
    const finalized = await s.documents.finalize(draft.id);
    expect(finalized.version.issuerSnapshot?.legalName).toBe("Updated Industries");
    expect(finalized.version.lines[0]?.unitPricePaise).toBe(85_000_000);
    expect(finalized.version.terms).toBe("Synthetic terms");
  });
});

describe("numbering", () => {
  it("numbers each type separately, restarts in a new fiscal year, and never repeats under concurrency", async () => {
    const s = await setup();
    const make = async (type: "QUOTATION" | "PROFORMA_INVOICE", date = "2030-04-01") =>
      s.documents.createDraft(type, await draftFor(s, s.interCustomerId, [await cutterLine(s)], { documentDate: date }));

    const drafts = await Promise.all([make("QUOTATION"), make("QUOTATION"), make("QUOTATION"), make("QUOTATION"), make("QUOTATION")]);
    const finalized = await Promise.all(drafts.map((draft) => s.documents.finalize(draft.id)));
    expect(finalized.map((document) => document.displayNumber).sort()).toEqual([
      "QTN/2030-31/001",
      "QTN/2030-31/002",
      "QTN/2030-31/003",
      "QTN/2030-31/004",
      "QTN/2030-31/005",
    ]);

    expect((await s.documents.finalize((await make("PROFORMA_INVOICE")).id)).displayNumber).toBe("PI/2030-31/001");
    expect((await s.documents.finalize((await make("QUOTATION", "2031-03-31")).id)).displayNumber).toBe("QTN/2030-31/006");
    expect((await s.documents.finalize((await make("QUOTATION", "2031-04-01")).id)).displayNumber).toBe("QTN/2031-32/001");

    // Prefix and width are set in Settings; the next number is never set by hand.
    await s.documents.updateNumbering({ documentType: "QUOTATION", prefix: "tq", sequenceDigits: 4 });
    expect((await s.documents.finalize((await make("QUOTATION")).id)).displayNumber).toBe("TQ/2030-31/0007");
    const rows = await s.documents.numbering();
    expect(rows.find((row) => row.series.documentType === "QUOTATION")?.nextDisplayNumber).toBe("TQ/2030-31/0008");
  });

  it("takes the next free number from the documents, raising the stored counter only to follow", async () => {
    const db = createMigratedDatabase();
    const next = () => db.transaction((tx) => createDocumentRepository(tx).allocateSequence("TAX_INVOICE", "2030-31"), { label: "test.allocate" });
    expect(await next()).toBe(1);
    // Nothing finalized yet: still 1. The counter row never decreases.
    expect(await next()).toBe(1);
  });
});

describe("manual document numbers (schema 24)", () => {
  async function chosen(s: Setup, number: string, options: { type?: "QUOTATION" | "TAX_INVOICE"; date?: string } = {}) {
    const input = await draftFor(s, s.interCustomerId, [await cutterLine(s)], { documentDate: options.date ?? "2030-04-01" });
    return s.documents.createDraft(options.type ?? "QUOTATION", { ...input, number });
  }

  it("uses a chosen number, pads digits, keeps letters, and fills blanks with the next free plain number", async () => {
    const s = await setup();
    expect((await s.documents.finalize((await chosen(s, "12")).id)).displayNumber).toBe("QTN/2030-31/012");
    expect((await s.documents.finalize((await chosen(s, "012a")).id)).displayNumber).toBe("QTN/2030-31/012A");
    expect((await s.documents.finalize((await chosen(s, "4500")).id)).displayNumber).toBe("QTN/2030-31/4500");
    // Blank: the highest plain number plus 1; 012A does not count and the gap 1 to 11 stays.
    expect((await s.documents.finalize((await chosen(s, "")).id)).displayNumber).toBe("QTN/2030-31/4501");
    expect((await s.documents.finalize((await chosen(s, "AB")).id)).displayNumber).toBe("QTN/2030-31/AB");
    expect((await s.documents.finalize((await chosen(s, "")).id)).displayNumber).toBe("QTN/2030-31/4502");
  });

  it("refuses a part that is not 1 to 8 letters or digits", async () => {
    const s = await setup();
    for (const bad of ["0", "000", "12/3", "ABCDEFGHI", "1 2", "१२"]) {
      await expect(chosen(s, bad)).rejects.toMatchObject({ fields: [{ path: "number", code: "number" }] });
    }
  });

  it("allows a repeated number, names the other document, and compares without case", async () => {
    const s = await setup();
    const first = await s.documents.finalize((await chosen(s, "12a")).id);
    const draft = await chosen(s, "012A");
    const check = await s.documents.checkNumber({ type: "QUOTATION", documentId: draft.id, documentDate: "2030-04-01", number: "012A" });
    expect(check).toMatchObject({ displayNumber: "QTN/2030-31/012A", alphanumeric: true, provisional: false });
    expect(check.duplicates).toEqual([]);
    const same = await s.documents.checkNumber({ type: "QUOTATION", documentId: draft.id, documentDate: "2030-04-01", number: "12a" });
    expect(same.duplicates).toEqual([
      expect.objectContaining({ id: first.id, type: "QUOTATION", status: "FINALIZED", displayNumber: "QTN/2030-31/12A", customerName: "Sample Customer", documentDate: "2030-04-01", trashed: false }),
    ]);
    const blank = await s.documents.checkNumber({ type: "QUOTATION", documentId: null, documentDate: "2030-04-01", number: "" });
    expect(blank).toMatchObject({ displayNumber: "QTN/2030-31/001", provisional: true, duplicates: [] });
    const twice = await s.documents.finalize((await chosen(s, "12a")).id);
    expect(twice.displayNumber).toBe(first.displayNumber);
    // The later one is a new, independent document, not a revision of the first.
    expect(twice.id).not.toBe(first.id);
    expect((await s.documents.get(first.id)).version).toEqual(first.version);
    expect(twice.fileSuffix).toBe(`_${twice.id.slice(-6)}`);
  });

  it("puts the fiscal year of the document date in the number, across the 31 March boundary", async () => {
    const s = await setup();
    expect((await s.documents.finalize((await chosen(s, "7", { date: "2031-03-31" })).id)).displayNumber).toBe("QTN/2030-31/007");
    expect((await s.documents.finalize((await chosen(s, "7", { date: "2031-04-01" })).id)).displayNumber).toBe("QTN/2031-32/007");
    const check = await s.documents.checkNumber({ type: "QUOTATION", documentId: null, documentDate: "2031-04-01", number: "" });
    expect(check.displayNumber).toBe("QTN/2031-32/008");
  });

  it("finalizes concurrent drafts, chosen and blank, without losing or repeating an automatic number", async () => {
    const s = await setup();
    const drafts = await Promise.all([chosen(s, "50"), chosen(s, ""), chosen(s, ""), chosen(s, "50"), chosen(s, "")]);
    const numbers = (await Promise.all(drafts.map((draft) => s.documents.finalize(draft.id)))).map((d) => d.displayNumber ?? "");
    const automatic = numbers.filter((_, index) => [1, 2, 4].includes(index));
    expect(new Set(automatic).size).toBe(3);
    expect(numbers.filter((number) => number === "QTN/2030-31/050")).toHaveLength(2);
  });

  it("keeps a document's number through a revision", async () => {
    const s = await setup();
    const issued = await s.documents.finalize((await chosen(s, "9B")).id);
    await s.documents.startRevision(issued.id);
    const revised = await s.documents.finalize(issued.id);
    expect(revised.displayNumber).toBe("QTN/2030-31/9B");
  });
});

describe("conversion", () => {
  it("converts quotation → PI → invoice as new documents and leaves each source unchanged", async () => {
    const s = await setup();
    const quote = await s.documents.finalize(
      (
        await s.documents.createDraft(
          "QUOTATION",
          await draftFor(s, s.interCustomerId, [await cutterLine(s, { unitPrice: "8,20,000" })], {
            advances: [{ receivedOn: "2030-04-01", amount: "1,50,000", reference: "Synthetic" }],
            customerReference: "PO-SYN-1",
          }),
        )
      ).id,
    );
    const line = quote.version.lines[0];
    if (!line) throw new Error("missing line");

    const pi = await s.documents.convert(quote.id, [{ sourceLineId: line.id, quantityMilli: 1000 }]);
    expect(pi.type).toBe("PROFORMA_INVOICE");
    expect(pi.status).toBe("DRAFT");
    expect(pi.id).not.toBe(quote.id);
    expect(pi.sources.map((source) => source.id)).toEqual([quote.id]);
    expect(pi.version.lines[0]).toMatchObject({ sourceLineId: line.id, unitPricePaise: 82_000_000, productName: "NC Cutter" });
    expect(pi.version.customerReference).toBe("PO-SYN-1");
    expect(pi.version.advances).toHaveLength(1);
    const finalPi = await s.documents.finalize(pi.id);
    expect(finalPi.displayNumber).toBe("PI/2030-31/001");

    const quoteAfter = await s.documents.get(quote.id);
    expect(quoteAfter.version).toEqual(quote.version);
    expect(quoteAfter.status).toBe("FINALIZED");
    expect(quoteAfter.targets.map((target) => target.id)).toEqual([pi.id]);

    const piLine = finalPi.version.lines[0];
    if (!piLine) throw new Error("missing line");
    const invoice = await s.documents.finalize((await s.documents.convert(finalPi.id, [{ sourceLineId: piLine.id, quantityMilli: 1000 }])).id);
    expect(invoice.type).toBe("TAX_INVOICE");
    expect(invoice.displayNumber).toBe("INV/2030-31/001");
    expect((await s.documents.get(finalPi.id)).version).toEqual(finalPi.version);
    await expect(s.documents.convert(invoice.id, [{ sourceLineId: piLine.id, quantityMilli: 1 }])).rejects.toMatchObject({
      code: "DOCUMENT_CONVERSION_INVALID",
    });
    expect(await actions(s.db, quote.id)).toContain("document.converted");
  });

  it("tracks partial conversions and refuses to convert more than the source quantity", async () => {
    const s = await setup();
    const quote = await s.documents.finalize(
      (await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s, { quantity: "10" })]))).id,
    );
    const line = quote.version.lines[0];
    if (!line) throw new Error("missing line");

    await expect(s.documents.convert(quote.id, [{ sourceLineId: line.id, quantityMilli: 11_000 }])).rejects.toSatisfy(
      (error) => error instanceof DocumentValidationError && error.fields[0]?.code === "overConverted",
    );
    const first = await s.documents.convert(quote.id, [{ sourceLineId: line.id, quantityMilli: 4000 }]);
    expect(first.version.advances).toEqual([]);
    const second = await s.documents.convert(quote.id, [{ sourceLineId: line.id, quantityMilli: 7000 }]);
    await s.documents.finalize(first.id);
    await expect(s.documents.finalize(second.id)).rejects.toSatisfy(
      (error) => error instanceof DocumentValidationError && error.fields[0]?.code === "overConverted",
    );
    expect((await s.documents.convertibleLines(quote.id))[0]).toMatchObject({ convertedMilli: 4000, remainingMilli: 6000 });

    await s.documents.cancel(first.id, "Synthetic reason");
    expect((await s.documents.convertibleLines(quote.id))[0]).toMatchObject({ convertedMilli: 0, remainingMilli: 10_000 });
    expect((await s.documents.finalize(second.id)).status).toBe("FINALIZED");
    await expect(s.documents.convert(quote.id, [{ sourceLineId: line.id, quantityMilli: 4000 }])).rejects.toBeInstanceOf(
      DocumentValidationError,
    );
  });

  it("refuses to convert a draft", async () => {
    const s = await setup();
    const draft = await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    await expect(s.documents.convert(draft.id, [{ sourceLineId: createUlid(), quantityMilli: 1000 }])).rejects.toMatchObject({
      code: "DOCUMENT_CONVERSION_INVALID",
    });
  });
});

describe("search", () => {
  it("finds by number, customer, GSTIN, type, status and date range", async () => {
    const s = await setup();
    const quote = await s.documents.finalize(
      (await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)], { documentDate: "2030-05-10" }))).id,
    );
    const draft = await s.documents.createDraft("TAX_INVOICE", await draftFor(s, s.intraCustomerId, [await cutterLine(s)], { documentDate: "2030-06-01" }));

    const ids = async (filters: Partial<Parameters<typeof s.documents.search>[0]>) =>
      (await s.documents.search({ ...emptySearch(), ...filters })).map((row) => row.id);
    expect(await ids({})).toEqual([draft.id, quote.id]);
    expect(await ids({ query: "qtn/2030" })).toEqual([quote.id]);
    expect(await ids({ query: "abc engineering" })).toEqual([draft.id]);
    expect(await ids({ query: CUSTOMER_GSTIN_KA.toLowerCase() })).toEqual([quote.id]);
    expect(await ids({ type: "TAX_INVOICE" })).toEqual([draft.id]);
    expect(await ids({ status: "FINALIZED" })).toEqual([quote.id]);
    expect(await ids({ dateFrom: "2030-05-01", dateTo: "2030-05-31" })).toEqual([quote.id]);
    expect(await ids({ query: "%" })).toEqual([]);
  });
});

const PNG_EN = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_MR = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SAMPLE_BANK = { bankName: "Sample Bank", branch: "Pune", accountName: "Sample Industries", accountNumber: "000000000000", ifsc: ["SAMP", "0", "001234"].join("") };

describe("document appearance and bank details", () => {
  const appearance = {
    ...emptyCompanyInput(),
    legalName: "Sample Industries",
    gstin: COMPANY_GSTIN,
    stateCode: "27",
    termsByType: termsForEveryType("Synthetic terms"),
    logo: { mediaType: "image/png" as const, dataBase64: PNG_EN },
    logoMr: { mediaType: "image/png" as const, dataBase64: PNG_MR },
    bank: SAMPLE_BANK,
  };

  it("captures logos, sizes and the bank choice at finalization and keeps them when the settings change", async () => {
    const s = await setup();
    await s.services.company.save({ ...appearance, logoDisplay: "BOTH", logoHeightMm: 26, fontScalePercent: 115, showBankDetails: true, logoPlacementEn: { xMm: 30, yMm: 0, heightMm: 12 }, descriptionScalePercent: 120, infoGapMm: 9 });
    const rendered: PdfRenderRequest[] = [];
    const renderer: PdfRenderer = {
      render: (request) => {
        rendered.push(request);
        return Promise.resolve({ path: `C:\\TeknicOS\\generated\\${request.fileName}`, exportPath: null, exportError: null });
      },
      open: () => Promise.resolve(),
    };
    const documents = createDocumentService(s.db, { clock: { ulid: createUlid, now: () => s.instant.value } }, renderer);
    const draft = await documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    const finalized = await documents.finalize(draft.id);
    expect(finalized.version.issuerSnapshot).toMatchObject({ logoDisplay: "BOTH", logoHeightMm: 26, fontScalePercent: 115, showBankDetails: true });
    const payload = await documents.pdfPayload(draft.id, "mr");
    expect(payload.layout).toMatchObject({ fontScale: 1.15, logoHeightMm: 26, descriptionScale: 1.2, infoGapMm: 9 });
    expect(payload.layout.logoPlacements[0]).toEqual({ xMm: 30, yMm: 0, heightMm: 12 });
    expect(payload.bank).not.toBeNull();
    await documents.generatePdf(draft.id, "mr");

    await s.services.company.save({ ...appearance, logoMr: null, logoDisplay: "EN", logoHeightMm: 10, fontScalePercent: 85, showBankDetails: false });
    expect((await documents.get(draft.id)).version).toEqual(finalized.version);
    expect(await documents.pdfPayload(draft.id, "mr")).toEqual(payload);
    await documents.generatePdf(draft.id, "mr");
    expect(rendered).toHaveLength(2);
    expect(rendered[1]).toEqual(rendered[0]);
    expect(rendered[0]?.logos.map((logo) => logo.dataBase64)).toEqual([PNG_EN, PNG_MR]);
    expect(rendered[0]?.fileName).toBe("QTN_2030-31_001-mr.pdf");

    // A document finalized after the change uses the new settings.
    const later = await documents.finalize((await documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)]))).id);
    const laterPayload = await documents.pdfPayload(later.id, "en");
    expect(laterPayload.layout).toEqual({ fontScale: 0.85, logoHeightMm: 10, descriptionScale: 1, infoGapMm: 4, logoPlacements: [null] });
    expect(laterPayload.bank).toBeNull();
    expect(laterPayload.totals).toEqual((await documents.pdfPayload(draft.id, "en")).totals);
  });

  it("lets a draft show or hide bank details without changing the company default", async () => {
    const s = await setup();
    await s.services.company.save({ ...appearance, showBankDetails: true });
    const make = async (showBankDetails: string) =>
      s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)], { showBankDetails }));

    const hidden = await make("HIDE");
    expect(hidden.version.showBankDetails).toBe(false);
    const shown = await make("SHOW");
    const byDefault = await make("");
    expect(byDefault.version.showBankDetails).toBeNull();

    await s.documents.finalize(hidden.id);
    expect((await s.documents.pdfPayload(hidden.id, "en")).bank).toBeNull();
    expect((await s.services.company.current())?.showBankDetails).toBe(true);
    await s.documents.finalize(byDefault.id);
    expect((await s.documents.pdfPayload(byDefault.id, "en")).bank).not.toBeNull();

    await s.services.company.save({ ...appearance, showBankDetails: false });
    await s.documents.finalize(shown.id);
    expect((await s.documents.pdfPayload(shown.id, "en")).bank?.rows.map((row) => row.value)).toContain("000000000000");

    // Enabled, but no account: nothing is printed.
    await s.services.company.save({ ...appearance, bank: { ...SAMPLE_BANK, bankName: "", accountName: "", accountNumber: "", ifsc: "", branch: "" } });
    const noAccount = await s.documents.finalize((await make("SHOW")).id);
    expect(noAccount.version.issuerSnapshot?.bankAccount).toBeNull();
    expect((await s.documents.pdfPayload(noAccount.id, "en")).bank).toBeNull();
  });

  it("starts a converted document on the company default and leaves the source's choice alone", async () => {
    const s = await setup();
    await s.services.company.save({ ...appearance, showBankDetails: true });
    const quote = await s.documents.finalize(
      (await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)], { showBankDetails: "HIDE" }))).id,
    );
    const line = quote.version.lines[0];
    if (!line) throw new Error("missing line");
    const pi = await s.documents.convert(quote.id, [{ sourceLineId: line.id, quantityMilli: 1000 }]);
    expect(pi.version.showBankDetails).toBeNull();
    expect((await s.documents.get(quote.id)).version).toEqual(quote.version);
    await s.documents.finalize(pi.id);
    expect((await s.documents.pdfPayload(pi.id, "en")).bank).not.toBeNull();
    expect((await s.documents.pdfPayload(quote.id, "en")).bank).toBeNull();
  });

  it("lists one customer's documents, leaving out Trash and keeping cancelled ones", async () => {
    const s = await setup();
    const issue = async (customerId: string, type: "QUOTATION" | "TAX_INVOICE") =>
      s.documents.finalize((await s.documents.createDraft(type, await draftFor(s, customerId, [await cutterLine(s)]))).id);
    const quote = await issue(s.interCustomerId, "QUOTATION");
    const invoice = await issue(s.interCustomerId, "TAX_INVOICE");
    const trashed = await issue(s.interCustomerId, "QUOTATION");
    const other = await issue(s.intraCustomerId, "QUOTATION");
    await s.documents.cancel(invoice.id, "Synthetic reason");
    await s.documents.moveToTrash(trashed.id);

    const register = await s.documents.search({ ...emptySearch(), customerId: s.interCustomerId });
    expect(register.map((row) => row.id).sort()).toEqual([quote.id, invoice.id].sort());
    expect(register.find((row) => row.id === invoice.id)).toMatchObject({ type: "TAX_INVOICE", status: "CANCELLED", displayNumber: "INV/2030-31/001" });
    expect((await s.documents.search({ ...emptySearch(), customerId: s.intraCustomerId })).map((row) => row.id)).toEqual([other.id]);
    expect((await s.documents.search({ ...emptySearch(), customerId: s.interCustomerId, trashed: true })).map((row) => row.id)).toEqual([trashed.id]);
  });
});

/** The Typst template reads these fixtures in Rust tests; the payload built here must have the same shape. */
const pdfFixtures = import.meta.glob<unknown>("/src-tauri/pdf/fixtures/*.json", { eager: true, import: "default" });

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.length === 0 ? [] : [shape(value[0])];
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, shape(item)]),
    );
  }
  return value === null ? "nullable" : typeof value;
}

function compatible(actual: unknown, expected: unknown): boolean {
  if (actual === "nullable" || expected === "nullable") return true;
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return actual.length === 0 || expected.length === 0 || compatible(actual[0], expected[0]);
  }
  if (actual !== null && typeof actual === "object" && expected !== null && typeof expected === "object") {
    const a = Object.keys(actual);
    const e = Object.keys(expected);
    return (
      JSON.stringify(a) === JSON.stringify(e) &&
      a.every((key) => compatible((actual as Record<string, unknown>)[key], (expected as Record<string, unknown>)[key]))
    );
  }
  return actual === expected;
}

describe("PDF payload", () => {
  it("has the shape the Typst template and its Rust fixtures expect", async () => {
    const s = await setup();
    const document = await s.documents.finalize(
      (
        await s.documents.createDraft(
          "PROFORMA_INVOICE",
          await draftFor(s, s.interCustomerId, [await cutterLine(s)], {
            advances: [{ receivedOn: "2030-04-01", amount: "1,50,000", reference: "Synthetic" }],
          }),
        )
      ).id,
    );
    const payload = await s.documents.pdfPayload(document.id, "en");
    const fixtures = Object.values(pdfFixtures);
    expect(fixtures).toHaveLength(2);
    for (const fixture of fixtures) expect(compatible(shape(payload), shape(fixture))).toBe(true);
  });

  it("prints the stored totals and amount in words in English and Marathi", async () => {
    const s = await setup();
    const document = await s.documents.finalize(
      (
        await s.documents.createDraft(
          "PROFORMA_INVOICE",
          await draftFor(s, s.interCustomerId, [await cutterLine(s)], {
            advances: [
              { receivedOn: "2030-04-01", amount: "1,50,000", reference: "Synthetic 1" },
              { receivedOn: "2030-04-05", amount: "2,50,000", reference: "Synthetic 2" },
            ],
          }),
        )
      ).id,
    );
    const en = await s.documents.pdfPayload(document.id, "en");
    expect(en.title).toBe("PROFORMA INVOICE");
    expect(en.number).toBe("PI/2030-31/001");
    expect(en.totals).toEqual(
      expect.arrayContaining([
        { label: "IGST", value: "₹1,53,000.00", strong: false },
        { label: "Grand total", value: "₹10,03,000.00", strong: true },
        { label: "Balance payable", value: "₹6,03,000.00", strong: true },
      ]),
    );
    expect(en.amountInWords.value).toBe("Rupees Ten Lakh Three Thousand Only");
    expect(en.taxSummary.words.value).toBe("Rupees One Lakh Fifty Three Thousand Only");
    expect(en.signatory.forCompany).toBe("For Sample Industries");

    const mr = await s.documents.pdfPayload(document.id, "mr");
    expect(mr.title).toBe("प्रोफॉर्मा इनव्हॉइस");
    expect(mr.amountInWords.value).toBe("दहा लाख तीन हजार रुपये फक्त");
    expect(mr.billTo.name).toBe("Sample Customer");
    expect(mr.totals.find((row) => row.strong)?.value).toBe("₹10,03,000.00");

    const draft = await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s)]));
    await expect(s.documents.pdfPayload(draft.id, "en")).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
  });
});

describe("Spiral Machinery layout", () => {
  const spiral = {
    rows: [
      { description: "Main Spiral\nMin. Dia. 75 mm", type: "10 HP x 2 Nos AC Motor" },
      { description: "  ", type: "" },
      { description: "Cascade glue tank", type: "304SS x 1.5 thick" },
    ],
    note: "Raw material in your scope.",
    kindAttn: "Mr. Sir",
    discussionDate: "2030-03-15",
    basicOnly: true,
  };

  it("keeps the spec rows with the version, prices the machine as an ordinary line, and seals the layout", async () => {
    const s = await setup();
    const input = await draftFor(s, s.interCustomerId, [await cutterLine(s, { productName: "Spiral Machine", unitPrice: "34,00,000" })], { spiral });
    const draft = await s.documents.createDraft("QUOTATION", input);
    expect(draft.version.spiral).toEqual({
      rows: [spiral.rows[0], spiral.rows[2]],
      note: spiral.note,
      kindAttn: spiral.kindAttn,
      discussionDate: spiral.discussionDate,
      basicOnly: true,
    });
    const standard = await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [await cutterLine(s, { unitPrice: "34,00,000" })]));
    // The same priced line gives the same totals in both layouts: the engine is unchanged.
    expect(draft.version.totals).toEqual(standard.version.totals);
    expect(standard.version.spiral).toBeNull();

    const finalized = await s.documents.finalize(draft.id);
    expect(finalized.version.spiral).toEqual(draft.version.spiral);
    const payload = await s.documents.pdfPayload(draft.id, "en");
    expect(payload.spiral).toMatchObject({
      kindAttn: { value: [{ text: "Mr. Sir", mark: null }] },
      rows: [
        { no: "1.", description: [{ text: "Main Spiral\nMin. Dia. 75 mm", mark: null }], type: [{ text: "10 HP x 2 Nos AC Motor", mark: null }] },
        { no: "2.", description: [{ text: "Cascade glue tank", mark: null }], type: [{ text: "304SS x 1.5 thick", mark: null }] },
      ],
      basicCost: { label: "Total Basic cost of Spiral Machine" },
      note: { text: [{ text: "Raw material in your scope.", mark: null }] },
      basicOnly: true,
    });
    expect(payload.spiral?.intro).toContain("Quotation");
    expect((await s.documents.pdfPayload(standard.id, "en").catch(() => null))?.spiral).toBeUndefined();

    // Only Spiral documents in the Spiral filter, and the list marks them.
    const listed = await s.documents.search({ ...emptySearch(), spiral: true });
    expect(listed.map((row) => row.id)).toEqual([draft.id]);
    expect(listed[0]?.spiral).toBe(true);
    expect((await s.documents.search({ ...emptySearch(), spiral: false })).map((row) => row.id)).toEqual([standard.id]);

    // A tax invoice always shows GST: "basic cost only" is dropped on conversion.
    const line = finalized.version.lines[0];
    if (!line) throw new Error("missing line");
    const invoice = await s.documents.convert(finalized.id, [{ sourceLineId: line.id, quantityMilli: 1000 }]);
    expect(invoice.version.spiral?.rows).toHaveLength(2);
    const pi = await s.documents.finalize(invoice.id);
    expect((await s.documents.pdfPayload(pi.id, "en")).spiral?.basicOnly).toBe(pi.type === "TAX_INVOICE" ? false : true);
  });

  it("never prints basic cost only on a tax invoice", async () => {
    const s = await setup();
    const base = await s.documents.newDraft("TAX_INVOICE");
    const draft = await s.documents.createDraft("TAX_INVOICE", {
      ...base,
      customerId: s.interCustomerId,
      lines: [await cutterLine(s)],
      spiral,
    });
    await s.documents.finalize(draft.id);
    const payload = await s.documents.pdfPayload(draft.id, "en");
    expect(payload.spiral?.basicOnly).toBe(false);
    expect(payload.taxSummary.rows.length).toBeGreaterThan(0);
  });

  it("refuses an invalid discussion date", async () => {
    const s = await setup();
    const input = await draftFor(s, s.interCustomerId, [await cutterLine(s)], { spiral: { ...spiral, discussionDate: "15-03-2030" } });
    await expect(s.documents.createDraft("QUOTATION", input)).rejects.toBeInstanceOf(DocumentValidationError);
  });
});

describe("Slicer layout (mirrors Spiral Machinery)", () => {
  const slicer = {
    rows: [{ description: "Slitting unit", type: "Servo drive" }],
    note: "Blades in your scope.",
    kindAttn: "Mr. Sir",
    discussionDate: "2030-03-15",
    basicOnly: true,
    machine: "SLICER" as const,
  };

  it("stores the machine, prints Machine Details, files and filters apart from Spiral, and converts like Spiral", async () => {
    const s = await setup();
    const line = await cutterLine(s, { productName: "Slicer Machine", unitPrice: "12,00,000" });
    const draft = await s.documents.createDraft("QUOTATION", await draftFor(s, s.interCustomerId, [line], { spiral: slicer }));
    expect(draft.version.spiral).toEqual({ ...slicer });
    const spiralDraft = await s.documents.createDraft(
      "QUOTATION",
      await draftFor(s, s.interCustomerId, [await cutterLine(s, { unitPrice: "12,00,000" })], { spiral: { ...slicer, machine: undefined } }),
    );
    // A Spiral document keeps its JSON exactly as before: no machine key.
    expect(spiralDraft.version.spiral).not.toHaveProperty("machine");
    expect(draft.version.totals).toEqual(spiralDraft.version.totals);

    const finalized = await s.documents.finalize(draft.id);
    expect(finalized.version.spiral?.machine).toBe("SLICER");
    const en = await s.documents.pdfPayload(draft.id, "en");
    expect(en.spiral).toMatchObject({
      heading: "Machine Details",
      basicCost: { label: "Total Basic cost of Slicer Machine" },
      rows: [{ no: "1.", description: [{ text: "Slitting unit", mark: null }], type: [{ text: "Servo drive", mark: null }] }],
      basicOnly: true,
    });
    const mr = await s.documents.pdfPayload(draft.id, "mr");
    expect(mr.spiral?.heading).toBe("यंत्राचा तपशील");
    expect(mr.spiral?.basicCost.label).toBe("स्लायसर मशीनची एकूण मूळ किंमत");
    await s.documents.finalize(spiralDraft.id);
    expect((await s.documents.pdfPayload(spiralDraft.id, "en")).spiral?.heading).toBe("Only Spiral Machinery Details");

    const slicers = await s.documents.search({ ...emptySearch(), layout: "SLICER" });
    expect(slicers.map((row) => [row.id, row.slicer, row.spiral])).toEqual([[draft.id, true, false]]);
    expect((await s.documents.search({ ...emptySearch(), spiral: true })).map((row) => row.id)).toEqual([spiralDraft.id]);
    expect((await s.documents.search({ ...emptySearch(), layout: "STANDARD" })).map((row) => row.id)).toEqual([]);
    const duplicates = await s.documents.checkNumber({ type: "QUOTATION", documentId: null, documentDate: finalized.version.documentDate, number: String(finalized.sequenceNumber) });
    expect(duplicates.duplicates.find((item) => item.id === draft.id)).toMatchObject({ slicer: true, spiral: false });

    const source = finalized.version.lines[0];
    if (!source) throw new Error("missing line");
    const invoice = await s.documents.convert(finalized.id, [{ sourceLineId: source.id, quantityMilli: 1000 }]);
    expect(invoice.version.spiral?.machine).toBe("SLICER");
  });

  it("records the layout when a revision switches between standard, Spiral and Slicer", async () => {
    const s = await setup();
    const base = await draftFor(s, s.interCustomerId, [await cutterLine(s)], { spiral: { ...slicer, machine: undefined } });
    const issued = await s.documents.finalize((await s.documents.createDraft("QUOTATION", base)).id);
    const layouts: [string, typeof slicer | null][] = [["SLICER", slicer], ["STANDARD", null], ["SPIRAL", { ...slicer, machine: undefined } as never]];
    let previous = "SPIRAL";
    for (const [layout, details] of layouts) {
      const opened = await s.documents.startRevision(issued.id);
      const input = versionToInput(opened.customerId, opened.revision ?? opened.version);
      await s.documents.updateDraft(issued.id, { ...input, spiral: details });
      const revised = await s.documents.finalize(issued.id);
      expect(revised.version.spiral?.machine ?? (revised.version.spiral ? "SPIRAL" : "STANDARD")).toBe(layout);
      const audits = await selectRows(
        s.db,
        z.object({ old_value: column.text(), new_value: column.text() }),
        "SELECT old_value, new_value FROM audit_logs WHERE action = 'document.revised' AND entity_id = ? ORDER BY rowid DESC LIMIT 1",
        [issued.id],
      );
      expect(JSON.parse(audits[0]?.old_value ?? "{}")).toMatchObject({ layout: previous });
      expect(JSON.parse(audits[0]?.new_value ?? "{}")).toMatchObject({ layout });
      previous = layout;
    }
  });
});

