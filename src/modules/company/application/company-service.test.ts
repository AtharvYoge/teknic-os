import { describe, expect, it } from "vitest";
import { z } from "zod";
import { column, selectRows } from "@/core/database";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { createMigratedDatabase } from "@/test/database";
import { emptyCompanyInput, issuerSnapshotSchema, profileToInput, type CompanyInput, termsForEveryType } from "../domain/model";
import { CompanyValidationError } from "../domain/validation";
import { createCompanyService } from "./company-service";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const SAMPLE_GSTIN = gstin(["27", "SAMPL", "0000", "A", "1Z"]);
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function input(over: Partial<CompanyInput> = {}): CompanyInput {
  return { ...emptyCompanyInput(), legalName: "Sample Industries", ...over };
}

function setup(audit?: Parameters<typeof createCompanyService>[2]) {
  const db = createMigratedDatabase();
  return { db, company: createCompanyService(db, undefined, audit, { ulid: createUlid, now: () => "2030-04-01T09:30:00.000Z" }) };
}

const auditRow = z.object({
  action: column.text(),
  entity_type: column.text(),
  old_value: column.text().nullable(),
  new_value: column.text(),
  summary: column.text(),
});

describe("CompanyService", () => {
  it("stores the logo choice, logo height, text size and bank default, and refuses values outside the limits", async () => {
    const { db, company } = setup();
    const fresh = await company.save(input());
    expect(fresh).toMatchObject({ logoDisplay: "AUTO", logoHeightMm: 18, fontScalePercent: 100, showBankDetails: true });

    for (const [logoHeightMm, fontScalePercent] of [
      [10, 85],
      [30, 125],
    ]) {
      const saved = await company.save(input({ logoDisplay: "BOTH", logoHeightMm, fontScalePercent, showBankDetails: false }));
      expect(saved).toMatchObject({ logoDisplay: "BOTH", logoHeightMm, fontScalePercent, showBankDetails: false });
      expect(profileToInput(saved)).toMatchObject({ logoDisplay: "BOTH", logoHeightMm, fontScalePercent, showBankDetails: false });
      expect(await company.issuerSnapshot()).toMatchObject({ logoDisplay: "BOTH", logoHeightMm, fontScalePercent, showBankDetails: false });
    }

    const paths = async (over: Partial<CompanyInput>) =>
      company.save(input(over)).then(
        () => [],
        (error: unknown) => (error instanceof CompanyValidationError ? error.fields.map((field) => `${field.path}:${field.code}`) : ["unexpected"]),
      );
    expect(await paths({ logoHeightMm: 9 })).toEqual(["logoHeightMm:range"]);
    expect(await paths({ logoHeightMm: 31 })).toEqual(["logoHeightMm:range"]);
    expect(await paths({ logoHeightMm: 18.5 })).toEqual(["logoHeightMm:range"]);
    expect(await paths({ fontScalePercent: 80 })).toEqual(["fontScalePercent:range"]);
    expect(await paths({ fontScalePercent: 130 })).toEqual(["fontScalePercent:range"]);
    expect(await paths({ logoDisplay: "SIDE" as CompanyInput["logoDisplay"] })).toEqual(["logoDisplay:required"]);
    expect(await company.current()).toMatchObject({ logoHeightMm: 30, fontScalePercent: 125 });

    // The database refuses out-of-range values even without the service.
    await expect(db.execute("UPDATE companies SET font_scale_percent = 200")).rejects.toThrow();
    await expect(db.execute("UPDATE companies SET logo_display = 'SIDE'")).rejects.toThrow();
  });

  it("starts with no company", async () => {
    const { company } = setup();
    expect(await company.current()).toBeNull();
    expect(await company.issuerSnapshot()).toBeNull();
  });

  it("saves a profile, writes every document type, and audits the create in the same transaction", async () => {
    const { db, company } = setup();
    const saved = await company.save(
      input({
        gstin: SAMPLE_GSTIN,
        phone: "020-4000-0000",
        email: "accounts@example.com",
        termsByType: termsForEveryType("Payment in 30 days."),
        signatoryName: "A. Sample",
        registeredAddress: {
          line1: "Plot 1",
          line2: "",
          line3: "",
          city: "Pune",
          state: "Maharashtra",
          stateCode: "27",
          pincode: "411000",
        },
        bank: {
          bankName: "Sample Bank",
          branch: "Pune",
          accountName: "Sample Industries",
          accountNumber: "123456789012",
          ifsc: ["SAMP", "0", "001234"].join(""),
        },
        logo: { mediaType: "image/png", dataBase64: PNG },
      }),
    );

    expect(saved.gstin).toBe(SAMPLE_GSTIN);
    expect(saved.stateCode).toBe("27");
    expect(saved.registeredAddress?.city).toBe("Pune");
    expect(saved.bankAccount?.ifsc).toBe(["SAMP", "0", "001234"].join(""));
    expect(saved.logo?.dataBase64).toBe(PNG);
    expect(saved.termsByType).toEqual(termsForEveryType("Payment in 30 days."));

    const defaults = await selectRows(
      db,
      z.object({ document_type: column.text(), terms: column.text().nullable() }),
      "SELECT document_type, terms FROM company_document_defaults ORDER BY document_type",
    );
    expect(defaults.map((row) => row.document_type)).toEqual(["PROFORMA_INVOICE", "QUOTATION", "TAX_INVOICE"]);
    expect(defaults.every((row) => row.terms === "Payment in 30 days.")).toBe(true);

    const audit = await selectRows(db, auditRow, "SELECT action, entity_type, old_value, new_value, summary FROM audit_logs");
    expect(audit).toEqual([
      expect.objectContaining({ action: "company.created", entity_type: "company", old_value: null, summary: "Created company profile" }),
    ]);
    expect(audit[0]?.new_value).not.toContain(PNG);
  });

  it("keeps a captured snapshot stable after the profile changes", async () => {
    const { company } = setup();
    await company.save(input({ legalName: "Sample Industries", termsByType: termsForEveryType("Original terms") }));
    const snapshot = await company.issuerSnapshot();
    await company.save(input({ legalName: "Sample Industries Renamed", termsByType: termsForEveryType("New terms") }));

    expect(snapshot?.legalName).toBe("Sample Industries");
    expect(snapshot?.terms).toBe("Original terms");
    expect(snapshot?.capturedAt).toBe("2030-04-01T09:30:00.000Z");
    expect((await company.current())?.legalName).toBe("Sample Industries Renamed");
  });

  it("does not write when validation fails, and an audit failure rolls the save back", async () => {
    const { db, company } = setup();
    const saved = await company.save(input());
    await expect(company.save({ ...profileToInput(saved), gstin: "not-a-gstin" })).rejects.toBeInstanceOf(CompanyValidationError);
    expect((await company.current())?.gstin).toBeNull();
    expect((await company.current())?.updatedAt).toBe(saved.updatedAt);

    expect(await selectRows(db, z.object({ n: column.integer() }), "SELECT COUNT(*) AS n FROM companies")).toEqual([{ n: 1 }]);

    const failing = setup(() => Promise.reject(new Error("audit failed")));
    await expect(failing.company.save(input())).rejects.toMatchObject({ code: "DB_FAILURE" });
    expect(await failing.company.current()).toBeNull();
    expect(await selectRows(failing.db, z.object({ n: column.integer() }), "SELECT COUNT(*) AS n FROM companies")).toEqual([{ n: 0 }]);
  });

  it("refuses a second current company, a bad GSTIN, and any change to the audit log", async () => {
    const { db, company } = setup();
    await company.save(input());

    await expect(
      db.execute("INSERT INTO companies (id, legal_name) VALUES (?, 'Other Industries')", [createUlid()]),
    ).rejects.toMatchObject({ code: "DB_UNIQUE_VIOLATION" });
    await expect(
      db.execute("INSERT INTO companies (id, legal_name, gstin) VALUES (?, 'Other', 'BAD')", [createUlid()]),
    ).rejects.toMatchObject({ code: "DB_CHECK_VIOLATION" });
    await expect(db.execute("UPDATE audit_logs SET summary = 'changed'")).rejects.toMatchObject({ code: "DB_FAILURE" });
    await expect(db.execute("DELETE FROM audit_logs")).rejects.toMatchObject({ code: "DB_FAILURE" });

    const audit = await selectRows(db, z.object({ summary: column.text() }), "SELECT summary FROM audit_logs");
    expect(audit).toEqual([{ summary: "Created company profile" }]);
  });

  it("clears the logo and bank account when the form removes them", async () => {
    const { company } = setup();
    const saved = await company.save(
      input({
        logo: { mediaType: "image/png", dataBase64: PNG },
        bank: {
          bankName: "Sample Bank",
          branch: "",
          accountName: "Sample Industries",
          accountNumber: "123456789012",
          ifsc: ["SAMP", "0", "001234"].join(""),
        },
      }),
    );
    const cleared = await company.save({ ...profileToInput(saved), logo: null, bank: emptyCompanyInput().bank });
    expect(cleared.logo).toBeNull();
    expect(cleared.bankAccount).toBeNull();
  });

  it("stores and reloads the Marathi logo and default address, and removes the Marathi logo on request", async () => {
    const { company } = setup();
    const plant = { line1: "Plot 7", line2: "", line3: "", city: "Chakan", state: "Maharashtra", stateCode: "27", pincode: "410501" };
    const saved = await company.save(input({ plantAddress: plant, defaultAddressKind: "PLANT", logoMr: { mediaType: "image/png", dataBase64: PNG } }));
    expect(saved).toMatchObject({ defaultAddressKind: "PLANT", logoMr: { mediaType: "image/png", dataBase64: PNG }, logo: null });
    expect(await company.current()).toEqual(saved);

    const cleared = await company.save({ ...profileToInput(saved), logoMr: null });
    expect(cleared.logoMr).toBeNull();
    expect(cleared.defaultAddressKind).toBe("PLANT");
  });

  it("upgrades a single-phone company to two optional phones that persist across save and reopen", async () => {
    const { db, company } = setup();
    const before = await company.save(input({ phone: "020-4000-0000", email: "accounts@example.com" }));
    expect(before.phone2).toBeNull();
    const oldSnapshot = await company.issuerSnapshot();
    if (!oldSnapshot) throw new Error("snapshot missing");
    const legacySnapshot: Record<string, unknown> = { ...oldSnapshot };
    delete legacySnapshot.phone2;
    expect(issuerSnapshotSchema.parse(legacySnapshot).phone).toBe("020-4000-0000");
    expect(profileToInput(before).phone2).toBe("");

    await expect(company.save({ ...profileToInput(before), phone2: "not a phone" })).rejects.toMatchObject({
      fields: [{ path: "phone2", code: "phone" }],
    });

    await company.save({ ...profileToInput(before), phone2: "020-4000-0001" });
    const reopened = await company.current();
    expect(reopened).toMatchObject({ phone: "020-4000-0000", phone2: "020-4000-0001", email: "accounts@example.com" });
    const rows = await selectRows(
      db,
      z.object({ kind: column.text(), value: column.text(), sort_order: column.integer() }),
      "SELECT kind, value, sort_order FROM company_contacts ORDER BY sort_order",
    );
    expect(rows.map((row) => [row.kind, row.sort_order])).toEqual([
      ["PHONE", 0],
      ["EMAIL", 1],
      ["PHONE", 2],
    ]);

    if (!reopened) throw new Error("company missing");
    const cleared = await company.save({ ...profileToInput(reopened), phone: "", phone2: "" });
    expect(cleared).toMatchObject({ phone: null, phone2: null, email: "accounts@example.com" });
  });

  it("loads a company saved before the identity settings with its shared terms on every type", async () => {
    const { db, company } = setup();
    const id = createUlid();
    await db.execute("INSERT INTO companies (id, legal_name, trade_name, signatory_name) VALUES (?, 'Sample Industries', 'Sample Machines', 'A. Sample')", [id]);
    for (const type of ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"]) {
      await db.execute("INSERT INTO company_document_defaults (id, company_id, document_type, terms, jurisdiction) VALUES (?, ?, ?, 'Shared terms', 'Pune')", [createUlid(), id, type]);
    }
    const loaded = await company.current();
    expect(loaded).toMatchObject({
      showLegalName: true,
      signatureName: null,
      signatoryName: "A. Sample",
      termsByType: termsForEveryType("Shared terms"),
      documentText: { jurisdiction: "Pune" },
    });
    if (!loaded) throw new Error("company missing");
    expect(profileToInput(loaded)).toMatchObject({ showLegalName: true, signatureName: "", termsByType: termsForEveryType("Shared terms") });
  });

  it("stores each type's terms, the legal-name choice and the signature names separately, and audits them", async () => {
    const { db, company } = setup();
    const saved = await company.save(
      input({
        showLegalName: false,
        signatureName: "Sample Machines Works",
        signatoryName: "R. Sample",
        termsByType: { QUOTATION: "Quotation terms", PROFORMA_INVOICE: "", TAX_INVOICE: "Invoice terms" },
        jurisdiction: "Pune",
      }),
    );
    expect(saved).toMatchObject({
      showLegalName: false,
      signatureName: "Sample Machines Works",
      signatoryName: "R. Sample",
      termsByType: { QUOTATION: "Quotation terms", PROFORMA_INVOICE: null, TAX_INVOICE: "Invoice terms" },
    });
    const rows = await selectRows(
      db,
      z.object({ document_type: column.text(), terms: column.text().nullable(), jurisdiction: column.text().nullable() }),
      "SELECT document_type, terms, jurisdiction FROM company_document_defaults ORDER BY document_type",
    );
    expect(rows.map((row) => [row.document_type, row.terms, row.jurisdiction])).toEqual([
      ["PROFORMA_INVOICE", null, "Pune"],
      ["QUOTATION", "Quotation terms", "Pune"],
      ["TAX_INVOICE", "Invoice terms", "Pune"],
    ]);
    const audit = await selectRows(db, auditRow, "SELECT action, entity_type, old_value, new_value, summary FROM audit_logs ORDER BY rowid");
    expect(JSON.parse(audit.at(-1)?.new_value ?? "{}")).toMatchObject({ showLegalName: false, signatureName: "Sample Machines Works" });

    await expect(company.save({ ...profileToInput(saved), signatureName: "x".repeat(201) })).rejects.toMatchObject({
      fields: [{ path: "signatureName", code: "tooLong" }],
    });
    await expect(
      company.save({ ...profileToInput(saved), termsByType: { ...profileToInput(saved).termsByType, TAX_INVOICE: "x".repeat(8001) } }),
    ).rejects.toMatchObject({ fields: [{ path: "termsByType.TAX_INVOICE", code: "tooLong" }] });
    expect((await company.current())?.termsByType.TAX_INVOICE).toBe("Invoice terms");

    const snapshot = await company.issuerSnapshot();
    expect(snapshot).toMatchObject({ showLegalName: false, signatureName: "Sample Machines Works", terms: "Quotation terms" });
  });
});

