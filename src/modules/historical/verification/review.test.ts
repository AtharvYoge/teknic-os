import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { column, selectRows } from "@/core/database";
import { createUlid } from "@/core/ids";
import { createI18n } from "@/i18n";
import { en } from "@/i18n/locales/en";
import { createCustomerService, emptyCustomerInput } from "@/modules/customers";
import { createProductService, emptyProductInput } from "@/modules/products";
import { createMigratedDatabase, createTestDatabase, migrationSql } from "@/test/database";
import { nodeFileSource } from "@/test/historical-files";
import type { EvidenceDocument } from "../domain/model";
import { reviewQueue } from "../review/queue";
import { createHistoricalService } from "../services/historical-service";
import { presentField } from "./present";
import { suggestLinks } from "./review";

function sample(overrides: Partial<EvidenceDocument> & Pick<EvidenceDocument, "id" | "filename" | "status" | "extraction" | "importedAt">): EvidenceDocument {
  return {
    sourcePath: `C:\\records\\${overrides.filename}`,
    sha256: "a".repeat(64),
    classification: "QUOTATION",
    classificationConfidence: 9800,
    documentNumber: null,
    documentDate: null,
    previousDocumentId: null,
    fields: [],
    ...overrides,
    authoritative: false,
  };
}

describe("historical review queue", () => {
  const rows = [
    sample({ id: "new", filename: "b.txt", status: "IMPORTED", extraction: "native", importedAt: "2025-08-12T00:00:00.000Z", documentDate: "2025-08-01", documentNumber: "QTN-2", classificationConfidence: 9800 }),
    sample({
      id: "old",
      filename: "a.txt",
      status: "REVIEW_REQUIRED",
      extraction: "failed",
      importedAt: "2025-08-01T00:00:00.000Z",
      documentDate: "2025-08-20",
      fields: [{ id: "f", key: "customer_gstin", value: "27SAMPLE", originalValue: null, confidence: 3000, page: 1, sourceSpan: null, fieldStatus: "NEEDS_REVIEW" }],
    }),
    sample({ id: "mid", filename: "c.txt", status: "VERIFIED", extraction: "unreadable", importedAt: "2025-08-05T00:00:00.000Z", documentDate: null }),
    sample({ id: "no", filename: "d.txt", status: "REJECTED", extraction: "ocr", importedAt: "2025-08-06T00:00:00.000Z" }),
  ];

  it("filters review state, OCR failure and unreadable text", () => {
    expect(reviewQueue(rows, { filter: "REVIEW_REQUIRED", sort: "newest", query: "" }).map((row) => row.id)).toEqual(["old"]);
    expect(reviewQueue(rows, { filter: "IMPORTED", sort: "newest", query: "" }).map((row) => row.id)).toEqual(["new"]);
    expect(reviewQueue(rows, { filter: "VERIFIED", sort: "newest", query: "" }).map((row) => row.id)).toEqual(["mid"]);
    expect(reviewQueue(rows, { filter: "REJECTED", sort: "newest", query: "" }).map((row) => row.id)).toEqual(["no"]);
    expect(reviewQueue(rows, { filter: "failed", sort: "newest", query: "" }).map((row) => row.id)).toEqual(["old"]);
    expect(reviewQueue(rows, { filter: "unreadable", sort: "newest", query: "" }).map((row) => row.id)).toEqual(["mid"]);
  });

  it("sorts by age, confidence, document date and filename, and finds a field", () => {
    expect(reviewQueue(rows, { filter: "all", sort: "newest", query: "" }).map((row) => row.id)).toEqual(["new", "no", "mid", "old"]);
    expect(reviewQueue(rows, { filter: "all", sort: "oldest", query: "" }).map((row) => row.id)).toEqual(["old", "mid", "no", "new"]);
    expect(reviewQueue(rows, { filter: "all", sort: "confidence", query: "" }).map((row) => row.id)[0]).toBe("old");
    expect(reviewQueue(rows, { filter: "all", sort: "documentDate", query: "" }).map((row) => row.id)).toEqual(["old", "new", "mid", "no"]);
    expect(reviewQueue(rows, { filter: "all", sort: "filename", query: "" }).map((row) => row.filename)).toEqual(["a.txt", "b.txt", "c.txt", "d.txt"]);
    expect(reviewQueue(rows, { filter: "all", sort: "newest", query: "27sample" }).map((row) => row.id)).toEqual(["old"]);
    expect(reviewQueue(rows, { filter: "all", sort: "newest", query: "qtn-2" }).map((row) => row.id)).toEqual(["new"]);
  });
});

describe("field presentation", () => {
  it("shows confidence inputs: printed text, a compact search value, and both conflict candidates", () => {
    expect(presentField({ value: "27SAMPLE", originalValue: null, sourceSpan: "27 SAMPLE" })).toEqual({
      printed: "27 SAMPLE",
      corrected: null,
      searchValue: "27SAMPLE",
      candidates: [],
    });
    expect(presentField({ value: "8,20,000", originalValue: null, sourceSpan: "8,20,000 | 8,50,000" })).toEqual({
      printed: "8,20,000",
      corrected: null,
      searchValue: null,
      candidates: ["8,20,000", "8,50,000"],
    });
    expect(presentField({ value: "7,50,000", originalValue: "8,20,000", sourceSpan: "8,20,000 | 8,50,000" })).toMatchObject({
      printed: "8,20,000",
      corrected: "7,50,000",
      candidates: ["8,20,000", "8,50,000"],
    });
  });
});

describe("historical review actions", () => {
  it("keeps suggestions as a list and does not choose one", () => {
    const hits = suggestLinks("ABC Industries", [
      { id: "1", name: "ABC Industries" },
      { id: "2", name: "ABC Industries Pvt. Ltd." },
      { id: "3", name: "ABC Industries Maharashtra" },
      { id: "4", name: "Other Mills" },
    ]);
    expect(hits.map((hit) => hit.id)).toEqual(["1", "2", "3"]);
  });

  it("reviews fields explicitly, writes an audit, and leaves the source and masters alone", async () => {
    const db = createMigratedDatabase();
    const customers = createCustomerService(db);
    const customer = await customers.create({ ...emptyCustomerInput(), name: "ABC Paper Industries Pvt Ltd" });
    const products = createProductService(db);
    const product = await products.create({ ...emptyProductInput(), name: "NC Cutter", hsnSac: "0000", gstRate: "1800", unit: "NOS", price: "9,00,000" });
    const historical = createHistoricalService(db);
    const root = mkdtempSync(join(tmpdir(), "teknic-review-"));
    const text = "Type: Proforma Invoice\nNumber: PI-102\nDate: 10/08/2025\nCustomer: ABC Paper Industries\nMachine: NC Cutter\nUnit price: 8,20,000\n";
    const path = join(root, "PI-102.txt");
    writeFileSync(path, text);
    await historical.importFolder(root, nodeFileSource());
    const before = readFileSync(path);
    const [imported] = await historical.list();
    if (!imported) throw new Error("missing evidence");
    const bodyBefore = await db.select("SELECT body FROM historical_document_bodies WHERE document_id = ?", [imported.id]);
    const sha = imported.sha256;
    const sourcePath = imported.sourcePath;
    const priceField = imported.fields.find((field) => field.key === "unit_price");
    if (!priceField) throw new Error("missing fields");

    await historical.acceptField(imported.id, "customer_name");
    let document = await historical.get(imported.id);
    expect(document?.status).toBe("IMPORTED");
    expect(document?.fields.find((field) => field.key === "customer_name")).toMatchObject({ fieldStatus: "CONFIRMED", value: "ABC Paper Industries", confidence: 10000 });
    expect(document?.fields.find((field) => field.key === "unit_price")?.fieldStatus).toBe("AUTO");

    await historical.rejectField(imported.id, "product_name");
    document = await historical.get(imported.id);
    expect(document?.status).toBe("IMPORTED");
    expect(document?.fields.find((field) => field.key === "product_name")).toMatchObject({ fieldStatus: "REJECTED", value: "NC Cutter" });

    await historical.correct(imported.id, "unit_price", "Rs. 8,10,000");
    await historical.correct(imported.id, "document_date", "11/08/2025");
    document = await historical.get(imported.id);
    expect(document?.fields.find((field) => field.key === "unit_price")).toMatchObject({
      value: "Rs. 8,10,000",
      originalValue: "8,20,000",
      fieldStatus: "CORRECTED",
      page: priceField.page,
      sourceSpan: priceField.sourceSpan,
    });
    expect(document?.fields.find((field) => field.key === "document_date")?.value).toBe("11/08/2025");
    expect(document?.documentDate).toBe("2025-08-11");
    expect(document?.sha256).toBe(sha);
    expect(document?.sourcePath).toBe(sourcePath);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(await db.select("SELECT body FROM historical_document_bodies WHERE document_id = ?", [imported.id])).toEqual(bodyBefore);

    expect((await historical.prices("NC Cutter"))[0]?.pricePaise).toBe(81_000_000);
    expect(await products.resolveCurrentApprovedPrice(product.id)).toBe(90_000_000);
    const priceRows = await db.select("SELECT price_paise FROM product_prices WHERE product_id = ?", [product.id]);
    expect(priceRows).toEqual([{ price_paise: 90_000_000 }]);

    await historical.verify(imported.id, "2030-06-15T04:30:00.000Z");
    document = await historical.get(imported.id);
    expect(document?.status).toBe("VERIFIED");
    expect(document?.fields.find((field) => field.key === "unit_price")?.fieldStatus).toBe("CORRECTED");
    expect(document?.fields.find((field) => field.key === "product_name")?.fieldStatus).toBe("REJECTED");
    expect(document?.fields.find((field) => field.key === "document_type")?.fieldStatus).toBe("AUTO");
    expect(await db.select("SELECT count(*) AS n FROM documents")).toEqual([{ n: 0 }]);
    expect(await db.select("SELECT count(*) AS n FROM customers")).toEqual([{ n: 1 }]);

    await historical.link(imported.id, "customer", customer.id, "2030-06-15T04:31:00.000Z", createUlid());
    await historical.link(imported.id, "product", product.id, "2030-06-15T04:31:00.000Z", createUlid());
    expect(await historical.links(imported.id)).toHaveLength(2);
    const linkedPrice = await db.select("SELECT product_id, price_paise FROM historical_price_observations WHERE document_id = ?", [imported.id]);
    expect(linkedPrice).toEqual([{ product_id: product.id, price_paise: 81_000_000 }]);
    expect(await products.resolveCurrentApprovedPrice(product.id)).toBe(90_000_000);

    await historical.unlink(imported.id, "product");
    await historical.unlink(imported.id, "customer");
    expect(await historical.links(imported.id)).toEqual([]);
    expect(await db.select("SELECT product_id, price_paise FROM historical_price_observations WHERE document_id = ?", [imported.id])).toEqual([
      { product_id: null, price_paise: 81_000_000 },
    ]);
    expect(await products.resolveCurrentApprovedPrice(product.id)).toBe(90_000_000);

    const created = await customers.create({ ...emptyCustomerInput(), name: "ABC Paper Industries" });
    await historical.link(imported.id, "customer", created.id, "2030-06-15T04:32:00.000Z", createUlid());
    expect((await historical.links(imported.id)).map((link) => link.entityId)).toEqual([created.id]);
    expect((await customers.get(customer.id)).name).toBe("ABC Paper Industries Pvt Ltd");
    expect(await products.resolveCurrentApprovedPrice(product.id)).toBe(90_000_000);
    expect((await historical.get(imported.id))?.authoritative).toBe(false);

    await historical.reject(imported.id, "2030-06-15T04:33:00.000Z");
    document = await historical.get(imported.id);
    expect(document?.status).toBe("REJECTED");
    expect(document?.fields.find((field) => field.key === "customer_name")?.fieldStatus).toBe("CONFIRMED");

    const audits = await selectRows(
      db,
      z.object({
        action: column.text(),
        old_value: column.text().nullable(),
        new_value: column.text().nullable(),
        user_id: column.text().nullable(),
        occurred_at: column.text(),
      }),
      "SELECT action, old_value, new_value, user_id, occurred_at FROM audit_logs WHERE entity_type = 'historical_document' AND entity_id = ? ORDER BY rowid",
      [imported.id],
    );
    expect(audits.map((row) => row.action)).toEqual([
      "historical.field_accept",
      "historical.field_reject",
      "historical.correct",
      "historical.correct",
      "historical.verify",
      "historical.link",
      "historical.link",
      "historical.unlink",
      "historical.unlink",
      "historical.link",
      "historical.reject",
    ]);
    for (const row of audits) {
      expect(row.user_id).toBeNull();
      expect(row.occurred_at.length).toBeGreaterThan(0);
      expect(row.old_value ?? "").not.toContain("Proforma Invoice");
      expect(row.new_value ?? "").not.toContain("Proforma Invoice");
    }
    const correction = audits.find((row) => row.action === "historical.correct" && row.new_value?.includes("8,10,000"));
    expect(JSON.parse(correction?.old_value ?? "{}")).toMatchObject({ field: "unit_price", value: "8,20,000" });
    expect(JSON.parse(correction?.new_value ?? "{}")).toMatchObject({ field: "unit_price", value: "Rs. 8,10,000" });

    const byStatus = await historical.search({ mode: "keyword", query: "", type: null, dateFrom: "", dateTo: "", gstin: null, status: "REJECTED", limit: 20, offset: 0 });
    expect(byStatus.map((row) => row.id)).toEqual([imported.id]);
    const byName = await historical.search({ mode: "exact", query: "PI-102.txt", type: null, dateFrom: "", dateTo: "", gstin: null, limit: 20, offset: 0 });
    expect(byName.map((row) => row.filename)).toEqual(["PI-102.txt"]);
    const byPrintedDate = await historical.search({ mode: "exact", query: "10/08/2025", type: null, dateFrom: "", dateTo: "", gstin: null, limit: 20, offset: 0 });
    expect(byPrintedDate.map((row) => row.id)).toEqual([imported.id]);
  });
});

describe("historical review copy", () => {
  it("has the new English and Marathi labels", async () => {
    const english = await createI18n("en");
    const marathi = await createI18n("mr");
    expect(english.t("historical.approve")).toBe(en.historical.approve);
    expect(english.t("historical.notAuthoritative")).toBe("Verified evidence is not master data.");
    expect(marathi.t("historical.approve")).toBe("पुरावा तपासा");
    expect(marathi.t("historical.rejectField")).toBe("क्षेत्र नाकारा");
    expect(marathi.t("historical.filters.failed")).toBe("OCR अयशस्वी");
    expect(marathi.t("historical.approvedPrice")).toBe("सध्याची मंजूर किंमत");
    expect(marathi.t("historical.linkIsNotMaster")).toContain("ऐतिहासिक पुरावा");
  });
});

describe("historical review migration", () => {
  it("keeps existing field rows when the review columns are added", () => {
    const { db, driver } = createTestDatabase();
    const review = migrationSql.findIndex((sql) => sql.includes("historical_document_fields_v2"));
    expect(review).toBeGreaterThan(0);
    for (const sql of migrationSql.slice(0, review)) driver.exec(sql);
    driver.exec(`
      INSERT INTO historical_documents (
        id, sha256, filename, source_path, size_bytes, modified_at, imported_at, media_type,
        classification, classification_confidence, status
      ) VALUES (
        'doc-upgrade-0001',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'old.txt', '/tmp/old.txt', 3, '2025-08-10T00:00:00.000Z', '2025-08-10T00:00:00.000Z', 'text/plain',
        'QUOTATION', 9000, 'REVIEW_REQUIRED'
      );
      INSERT INTO historical_document_fields (
        id, document_id, field_key, value, confidence, page, source_span, field_status
      ) VALUES (
        'field-upgrade-0001', 'doc-upgrade-0001', 'customer_name', 'ABC Industries', 7800, 2, 'ABC Industries', 'NEEDS_REVIEW'
      );
    `);
    for (const sql of migrationSql.slice(review)) driver.exec(sql);
    return db.select(
      "SELECT value, original_value, field_status, page, source_span FROM historical_document_fields WHERE document_id = ?",
      ["doc-upgrade-0001"],
    ).then((rows) => {
      expect(rows).toEqual([{ value: "ABC Industries", original_value: null, field_status: "NEEDS_REVIEW", page: 2, source_span: "ABC Industries" }]);
      driver.exec("UPDATE historical_document_fields SET field_status = 'REJECTED' WHERE id = 'field-upgrade-0001'");
      expect(() => {
        driver.exec("UPDATE historical_document_fields SET field_status = 'NOPE' WHERE id = 'field-upgrade-0001'");
      }).toThrow();
    });
  });
});
