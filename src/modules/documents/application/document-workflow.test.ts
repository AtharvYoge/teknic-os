import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import { column, selectRows, createSqlDatabase, type SqlDatabase } from "@/core/database";
import { createNodeDriver, type NodeDriver } from "@/core/database/node-driver";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { calculateDocument, type DocumentCalculationResult } from "@/core/money";
import { recordAudit, type NewAuditRecord } from "@/modules/audit";
import { createCompanyService, emptyCompanyInput, type CompanyService, termsForEveryType } from "@/modules/company";
import { createCustomerService, emptyCustomerInput, type CustomerService } from "@/modules/customers";
import { createProductService, emptyProductInput, type ProductService } from "@/modules/products";
import { migrationSql } from "@/test/database";
import { createDocumentRepository } from "../data/document-repository";
import { emptySearch, type CommercialDocument, type DocumentDraftInput, type DraftLineInput } from "../domain/model";
import { paiseToInput } from "../domain/text";
import { DocumentValidationError } from "../domain/validation";
import type { DocumentClock } from "./context";
import { createDocumentService, type DocumentService } from "./document-service";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const COMPANY_GSTIN = gstin(["27", "SAMPL", "0000", "A", "1Z"]);
const CUSTOMER_GSTIN = gstin(["27", "XYZZZ", "0000", "B", "1Z"]);
const CUSTOMER_GSTIN_LATER = gstin(["27", "XYZZZ", "0000", "C", "1Z"]);
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const NOW = "2030-04-01T04:30:00.000Z";
const clock: DocumentClock = { ulid: createUlid, now: () => NOW };

const address = {
  line1: "Sample Plot 1",
  line2: "",
  line3: "",
  city: "Sample City",
  state: "Maharashtra",
  stateCode: "27",
  pincode: "999999",
};

interface Office {
  driver: NodeDriver;
  db: SqlDatabase;
  documents: DocumentService;
  company: CompanyService;
  customers: CustomerService;
  products: ProductService;
}

function openOffice(path: string, applySchema: boolean): Office {
  const driver = createNodeDriver(path);
  if (applySchema) {
    for (const sql of migrationSql) driver.exec(sql);
  }
  const db = createSqlDatabase(driver);
  return {
    driver,
    db,
    documents: createDocumentService(db, { clock }),
    company: createCompanyService(db),
    customers: createCustomerService(db),
    products: createProductService(db),
  };
}

async function count(db: SqlDatabase, table: string): Promise<number> {
  const rows = await selectRows(db, z.object({ n: column.integer() }), `SELECT count(*) AS n FROM ${table}`);
  return rows[0]?.n ?? 0;
}

async function actions(db: SqlDatabase, entityId: string): Promise<string[]> {
  const rows = await selectRows(
    db,
    z.object({ action: column.text() }),
    "SELECT action FROM audit_logs WHERE entity_type = 'document' AND entity_id = ? ORDER BY rowid",
    [entityId],
  );
  return rows.map((row) => row.action);
}

async function nextSequence(db: SqlDatabase, type: string): Promise<number | null> {
  const rows = await selectRows(
    db,
    z.object({ next_sequence: column.integer() }),
    "SELECT next_sequence FROM document_sequences WHERE document_type = ? AND fiscal_year = '2030-31'",
    [type],
  );
  return rows[0]?.next_sequence ?? null;
}

function engineFor(lines: { quantityMilli: number; unitPricePaise: number; discountBp: number }[], advancesPaise: number[]): DocumentCalculationResult {
  return calculateDocument({
    lines: lines.map((line) => ({
      quantityMilli: line.quantityMilli,
      unitPricePaise: line.unitPricePaise,
      discount: line.discountBp === 0 ? { kind: "none" } : { kind: "percent", basisPoints: line.discountBp },
      gstRateBp: 1800,
    })),
    taxContext: { companyStateCode: "27", customerStateCode: "27", taxType: "INTRA" },
    advancesPaise,
  });
}

function asDraft(document: CommercialDocument): DocumentDraftInput {
  const version = document.version;
  return {
    customerId: document.customerId,
    documentDate: version.documentDate,
    validUntil: version.validUntil ?? "",
    dueDate: version.dueDate ?? "",
    paymentTerms: version.paymentTerms ?? "",
    customerReference: version.customerReference ?? "",
    customerReferenceDate: version.customerReferenceDate ?? "",
    internalReference: version.internalReference ?? "",
    placeOfSupplyStateCode: version.placeOfSupplyStateCode ?? "",
    terms: version.terms ?? "",
    declaration: version.declaration ?? "",
    notes: version.notes ?? "",
    jurisdiction: version.jurisdiction ?? "",
    issuerAddressKind: version.issuerAddressKind ?? "",
    showBankDetails: "",
    termsPresentation: "",
    roundingAdjustment: "",
    lines: version.lines.map((line) => ({
      productId: line.productId,
      sourceLineId: line.sourceLineId,
      productName: line.productName,
      description: line.description,
      hsnSac: line.hsnSac,
      unit: line.unit,
      approvedPricePaise: line.approvedPricePaise,
      gstRateBp: line.gstRateBp,
      quantity: String(line.quantityMilli / 1000),
      unitPrice: paiseToInput(line.unitPricePaise),
      discountKind: line.discount.kind === "percent" ? "PERCENT" : line.discount.kind === "fixed" ? "FIXED" : "NONE",
      discountValue:
        line.discount.kind === "percent" ? String(line.discount.basisPoints / 100) : line.discount.kind === "fixed" ? paiseToInput(line.discount.paise) : "",
    })),
    advances: version.advances.map((advance) => ({
      receivedOn: advance.receivedOn,
      amount: paiseToInput(advance.amountPaise),
      reference: advance.reference ?? "",
    })),
  };
}

function expectStored(document: CommercialDocument, result: DocumentCalculationResult): void {
  const totals = document.version.totals;
  expect(totals).toMatchObject({
    subtotalPaise: result.subtotalPaise,
    discountPaise: result.discountPaise,
    taxablePaise: result.taxablePaise,
    cgstPaise: result.cgstPaise,
    sgstPaise: result.sgstPaise,
    igstPaise: result.igstPaise,
    totalTaxPaise: result.totalTaxPaise,
    grandTotalPaise: result.grandTotalPaise,
    totalAdvancePaise: result.totalAdvancePaise,
    balanceDuePaise: result.balanceDuePaise,
  });
  document.version.lines.forEach((line, index) => {
    const calculated = result.lines[index];
    expect(line.amounts?.taxablePaise).toBe(calculated?.taxablePaise);
    expect(line.amounts?.taxPaise).toBe(calculated?.taxPaise);
    expect(line.amounts?.lineTotalPaise).toBe(calculated?.lineTotalPaise);
  });
}

describe("complete document workflow", () => {
  it("does not calculate money in the document screens", () => {
    for (const file of ["../ui/DocumentEditor.tsx", "../ui/DocumentView.tsx", "../ui/DocumentsPage.tsx", "../ui/shared.tsx"]) {
      expect(readFileSync(new URL(file, import.meta.url), "utf8")).not.toContain("calculateDocument");
    }
  });

  it("runs quotation, proforma, invoice, cancellation, search and reopen as one workflow", async () => {
    const root = mkdtempSync(join(tmpdir(), "teknic-workflow-"));
    const path = join(root, "teknic.db");
    let office = openOffice(path, true);
    try {
      await office.company.save({
        ...emptyCompanyInput(),
        legalName: "Sample Engineering Pvt Ltd",
        gstin: COMPANY_GSTIN,
        stateCode: "27",
        signatoryName: "Sample Signatory",
        signatoryDesignation: "Director",
        logo: { mediaType: "image/png", dataBase64: PNG },
        registeredAddress: address,
        termsByType: termsForEveryType("Synthetic terms"),
        declaration: "Synthetic declaration",
        jurisdiction: "Sample City",
      });
      const customer = await office.customers.create({
        ...emptyCustomerInput(),
        name: "Sample Paper Industries",
        gstin: CUSTOMER_GSTIN,
        billingAddress: { ...address, country: "India" },
      });
      const product = await office.products.create({
        ...emptyProductInput(),
        name: "NC Cutter",
        description: "Synthetic cutter",
        hsnSac: "0000",
        gstRate: "1800",
        unit: "NOS",
        price: "8,50,000",
      });

      const base = await office.documents.newDraft("QUOTATION");
      const fromMaster = await office.documents.lineFromProduct(product.id);
      expect(fromMaster.approvedPricePaise).toBe(85_000_000);
      expect(fromMaster.unitPrice).toContain("8,50,000");
      expect(fromMaster.gstRateBp).toBe(1800);
      expect(fromMaster.quantity).toBe("1");

      const quoted: DraftLineInput = {
        ...fromMaster,
        quantity: "1",
        unitPrice: "8,20,000",
        discountKind: "PERCENT",
        discountValue: "5",
      };
      let input: DocumentDraftInput = {
        ...base,
        customerId: customer.id,
        lines: [quoted],
        advances: [{ receivedOn: "2030-04-02", amount: "1,00,000", reference: "Synthetic advance" }],
      };

      const firstCut = engineFor([{ quantityMilli: 1000, unitPricePaise: 82_000_000, discountBp: 500 }], [10_000_000]);
      expect(firstCut).toMatchObject({
        discountPaise: 4_100_000,
        taxablePaise: 77_900_000,
        cgstPaise: 7_011_000,
        sgstPaise: 7_011_000,
        igstPaise: 0,
        grandTotalPaise: 91_922_000,
        balanceDuePaise: 81_922_000,
      });
      const preview = await office.documents.preview(input);
      expect(preview.taxContext?.taxType).toBe("INTRA");
      expect(preview.calculation).toMatchObject({
        discountPaise: firstCut.discountPaise,
        taxablePaise: firstCut.taxablePaise,
        cgstPaise: firstCut.cgstPaise,
        sgstPaise: firstCut.sgstPaise,
        igstPaise: firstCut.igstPaise,
        grandTotalPaise: firstCut.grandTotalPaise,
        balanceDuePaise: firstCut.balanceDuePaise,
      });
      expect(preview.calculation?.lines[0]).toMatchObject({
        taxablePaise: firstCut.lines[0]?.taxablePaise,
        cgstPaise: firstCut.lines[0]?.cgstPaise,
        sgstPaise: firstCut.lines[0]?.sgstPaise,
        lineTotalPaise: firstCut.lines[0]?.lineTotalPaise,
      });

      const draft = await office.documents.createDraft("QUOTATION", input);
      expect(draft.status).toBe("DRAFT");
      expect(draft.displayNumber).toBeNull();
      expect(draft.version.taxType).toBe("INTRA");
      expectStored(draft, firstCut);
      expect(draft.version.lines[0]).toMatchObject({
        productName: "NC Cutter",
        hsnSac: "0000",
        approvedPricePaise: 85_000_000,
        unitPricePaise: 82_000_000,
        quantityMilli: 1000,
      });
      expect(draft.version.issuerSnapshot).toBeNull();

      const saved = await office.documents.get(draft.id);
      office.driver.close();
      office = openOffice(path, false);
      const reopened = await office.documents.get(draft.id);
      expect(reopened).toEqual(saved);
      expect(reopened.version.totals).toEqual(draft.version.totals);

      input = {
        ...input,
        lines: [{ ...quoted, quantity: "2", unitPrice: "8,00,000", discountValue: "10" }],
        advances: [{ receivedOn: "2030-04-03", amount: "2,00,000", reference: "Revised synthetic advance" }],
        terms: "Revised synthetic terms",
      };
      const revised = engineFor([{ quantityMilli: 2000, unitPricePaise: 80_000_000, discountBp: 1000 }], [20_000_000]);
      const edited = await office.documents.updateDraft(draft.id, input);
      expect((await office.documents.preview(input)).calculation?.grandTotalPaise).toBe(revised.grandTotalPaise);
      expect((await office.documents.preview(input)).calculation?.balanceDuePaise).toBe(revised.balanceDuePaise);
      expectStored(edited, revised);
      expect(edited.version.terms).toBe("Revised synthetic terms");
      expect((await office.products.findProduct(product.id)).currentPricePaise).toBe(85_000_000);
      expect((await office.products.findProduct(product.id)).name).toBe("NC Cutter");
      expect((await office.customers.get(customer.id)).name).toBe("Sample Paper Industries");
      expect((await office.customers.get(customer.id)).gstin).toBe(CUSTOMER_GSTIN);
      expect(await actions(office.db, draft.id)).toEqual(
        expect.arrayContaining([
          "document.created",
          "document.price_changed",
          "document.lines_changed",
          "document.terms_changed",
          "document.advances_changed",
          "document.updated",
        ]),
      );

      const finalized = await office.documents.finalize(draft.id);
      expect(finalized.status).toBe("FINALIZED");
      expect(finalized.fiscalYear).toBe("2030-31");
      expect(finalized.sequenceNumber).toBe(1);
      expect(finalized.displayNumber).toBe("QTN/2030-31/001");
      expect(finalized.version.isFinal).toBe(true);
      expect(finalized.version.issuerSnapshot?.legalName).toBe("Sample Engineering Pvt Ltd");
      expect(finalized.version.issuerSnapshot?.logo?.dataBase64).toBe(PNG);
      expect(finalized.version.customerSnapshot?.name).toBe("Sample Paper Industries");
      expect(finalized.version.customerSnapshot?.gstin).toBe(CUSTOMER_GSTIN);
      expect(finalized.version.customerSnapshot?.billingAddress?.line1).toBe("Sample Plot 1");
      expect(finalized.version.lines[0]?.productName).toBe("NC Cutter");
      expect(finalized.version.lines[0]?.gstRateBp).toBe(1800);
      expect(finalized.version.terms).toBe("Revised synthetic terms");
      expect(finalized.version.declaration).toBe("Synthetic declaration");
      expectStored(finalized, revised);
      expect(await actions(office.db, draft.id)).toEqual(
        expect.arrayContaining(["document.number_allocated", "document.finalized"]),
      );

      const quotedLine = input.lines[0];
      if (!quotedLine) throw new Error("missing line");
      const changed: DocumentDraftInput = { ...input, terms: "Must not stick", lines: [{ ...quotedLine, unitPrice: "1" }] };
      await expect(office.documents.updateDraft(draft.id, { ...input, customerId: null })).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
      await expect(office.documents.updateDraft(draft.id, changed)).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
      await expect(office.documents.updateDraft(draft.id, { ...input, placeOfSupplyStateCode: "29" })).rejects.toMatchObject({
        code: "DOCUMENT_NOT_EDITABLE",
      });
      await expect(office.documents.updateDraft(draft.id, { ...input, advances: [] })).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
      await expect(office.db.execute("UPDATE document_versions SET terms = 'changed' WHERE id = ?", [finalized.version.id])).rejects.toMatchObject({
        code: "DB_FAILURE",
      });
      await expect(office.db.execute("UPDATE document_lines SET unit_price_paise = 1 WHERE version_id = ?", [finalized.version.id])).rejects.toMatchObject({
        code: "DB_FAILURE",
      });

      const english = await office.documents.pdfPayload(finalized.id, "en");
      const englishAgain = await office.documents.pdfPayload(finalized.id, "en");
      expect(englishAgain).toEqual(english);
      expect(english.title).toBe("QUOTATION");
      expect(english.number).toBe("QTN/2030-31/001");
      expect(english.issuer.name).toBe("Sample Engineering Pvt Ltd");
      expect(english.issuer.hasLogo).toBe(true);
      expect(english.billTo.name).toBe("Sample Paper Industries");
      expect(english.lines[0]).toMatchObject({
        name: "NC Cutter",
        hsn: "0000",
        quantity: "2",
        rate: "₹8,00,000.00",
      });
      expect(english.lines[0]?.discount).toContain("10%");
      expect(english.totals.map((row) => row.label)).toEqual(
        expect.arrayContaining(["Taxable value", "CGST", "SGST", "Grand total", "Advance received", "Balance payable"]),
      );
      expect(english.amountInWords.value.startsWith("Rupees ")).toBe(true);
      expect(english.amountInWords.value.endsWith(" Only")).toBe(true);
      expect(english.terms?.title).toBe("Terms and conditions");
      expect(english.sections.map((section) => section.title)).not.toContain("Terms and conditions");
      expect(english.signatory.label).toBe("Authorised signatory");
      expect(english.signatory.forCompany).toBe("For Sample Engineering Pvt Ltd");

      const marathi = await office.documents.pdfPayload(finalized.id, "mr");
      expect(marathi.title).toBe("कोटेशन");
      expect(marathi.billTo.name).toBe("Sample Paper Industries");
      expect(marathi.lines[0]?.name).toBe("NC Cutter");
      expect(marathi.lines[0]?.rate).toBe(english.lines[0]?.rate);
      expect(marathi.totals.find((row) => row.strong)?.value).toBe(english.totals.find((row) => row.strong)?.value);
      expect(JSON.stringify(marathi.totals)).not.toMatch(/[०-९]/);
      expect(marathi.amountInWords.value).not.toMatch(/[०-९]/);
      expect(marathi.signatory.label).not.toBe(english.signatory.label);

      await office.company.save({
        ...emptyCompanyInput(),
        legalName: "Renamed Sample Engineering",
        gstin: COMPANY_GSTIN,
        stateCode: "27",
        signatoryName: "Other Signatory",
        logo: null,
        termsByType: termsForEveryType("Replacement terms"),
        registeredAddress: { ...address, line1: "Other Plot" },
      });
      await office.customers.update(customer.id, {
        ...emptyCustomerInput(),
        name: "Sample Paper Industries",
        gstin: CUSTOMER_GSTIN_LATER,
        billingAddress: { ...address, line1: "Other Plot", country: "India" },
      });
      await office.products.update(product.id, {
        ...emptyProductInput(),
        name: "NC Cutter",
        description: "Revised synthetic description",
        hsnSac: "0000",
        gstRate: "1200",
        unit: "NOS",
        price: "9,10,000",
        priceReason: "Synthetic price change",
      });

      const afterMasters = await office.documents.get(finalized.id);
      expect(afterMasters.version).toEqual(finalized.version);
      expect(await office.documents.pdfPayload(finalized.id, "en")).toEqual(english);
      expect(await office.documents.pdfPayload(finalized.id, "mr")).toEqual(marathi);
      expect((await office.products.findProduct(product.id)).currentPricePaise).toBe(91_000_000);
      expect((await office.products.findProduct(product.id)).gstRateBp).toBe(1200);

      const quoteLine = finalized.version.lines[0];
      if (!quoteLine) throw new Error("missing line");
      const pi = await office.documents.convert(finalized.id, [{ sourceLineId: quoteLine.id, quantityMilli: quoteLine.quantityMilli }]);
      expect(pi.id).not.toBe(finalized.id);
      expect(pi.type).toBe("PROFORMA_INVOICE");
      expect(pi.status).toBe("DRAFT");
      expect(pi.displayNumber).toBeNull();
      expect(pi.version.id).not.toBe(finalized.version.id);
      expect(pi.sources.map((source) => source.id)).toEqual([finalized.id]);
      expect(pi.version.lines[0]).toMatchObject({
        sourceLineId: quoteLine.id,
        productName: "NC Cutter",
        unitPricePaise: quoteLine.unitPricePaise,
        quantityMilli: quoteLine.quantityMilli,
        gstRateBp: 1800,
        approvedPricePaise: 85_000_000,
      });
      expect(pi.version.terms).toBe("Replacement terms");
      expect(pi.version.advances).toHaveLength(1);
      expect(pi.version.issuerSnapshot).toBeNull();
      expect((await office.documents.get(finalized.id)).version).toEqual(finalized.version);
      const piEdited = await office.documents.updateDraft(pi.id, { ...asDraft(pi), terms: "PI draft terms" });
      expect(piEdited.version.terms).toBe("PI draft terms");
      expect(piEdited.version.lines[0]?.sourceLineId).toBe(quoteLine.id);

      const finalPi = await office.documents.finalize(pi.id);
      expect(finalPi.displayNumber).toBe("PI/2030-31/001");
      expect(finalPi.version.issuerSnapshot?.legalName).toBe("Renamed Sample Engineering");
      expect(finalPi.version.customerSnapshot?.gstin).toBe(CUSTOMER_GSTIN_LATER);
      expect(finalPi.version.lines[0]?.productName).toBe("NC Cutter");
      expect(finalPi.version.lines[0]?.gstRateBp).toBe(1800);
      expect((await office.documents.get(finalized.id)).version).toEqual(finalized.version);
      expect(await actions(office.db, finalized.id)).toContain("document.converted");

      const piLine = finalPi.version.lines[0];
      if (!piLine) throw new Error("missing line");
      const invoiceDraft = await office.documents.convert(finalPi.id, [{ sourceLineId: piLine.id, quantityMilli: piLine.quantityMilli }]);
      expect(invoiceDraft.type).toBe("TAX_INVOICE");
      expect(invoiceDraft.displayNumber).toBeNull();
      expect(invoiceDraft.sources.map((source) => source.id)).toEqual([finalPi.id]);
      expect(invoiceDraft.version.lines[0]?.unitPricePaise).toBe(piLine.unitPricePaise);
      const invoice = await office.documents.finalize(invoiceDraft.id);
      expect(invoice.displayNumber).toBe("INV/2030-31/001");
      expect(invoice.version.totals?.grandTotalPaise).toBe(finalPi.version.totals?.grandTotalPaise);
      expect((await office.documents.get(finalPi.id)).version).toEqual(finalPi.version);
      const invoicePdf = await office.documents.pdfPayload(invoice.id, "en");
      expect(invoicePdf.title).toBe("TAX INVOICE");
      expect(invoicePdf.number).toBe("INV/2030-31/001");
      expect(await office.documents.pdfPayload(invoice.id, "en")).toEqual(invoicePdf);

      const cancelled = await office.documents.cancel(invoice.id, "Synthetic cancellation");
      expect(cancelled.status).toBe("CANCELLED");
      expect(cancelled.displayNumber).toBe("INV/2030-31/001");
      expect(cancelled.cancellationReason).toBe("Synthetic cancellation");
      expect(cancelled.version).toEqual(invoice.version);
      expect(await actions(office.db, invoice.id)).toContain("document.cancelled");
      await expect(office.documents.updateDraft(invoice.id, input)).rejects.toMatchObject({ code: "DOCUMENT_NOT_EDITABLE" });
      await expect(office.documents.cancel(invoice.id, "again")).rejects.toMatchObject({ code: "DOCUMENT_CANNOT_BE_CANCELLED" });
      const nextInvoice = await office.documents.finalize(
        (
          await office.documents.createDraft(
            "TAX_INVOICE",
            { ...input, terms: "Another synthetic invoice" },
          )
        ).id,
      );
      expect(nextInvoice.displayNumber).toBe("INV/2030-31/002");

      const chain = await office.documents.get(finalized.id);
      expect(chain.targets.map((target) => target.id)).toEqual([pi.id]);
      expect((await office.documents.get(finalPi.id)).targets.map((target) => target.id)).toEqual([invoice.id]);
      expect((await office.documents.get(invoice.id)).sources.map((source) => source.id)).toEqual([finalPi.id]);

      const found = async (filters: Partial<Parameters<DocumentService["search"]>[0]>) =>
        (await office.documents.search({ ...emptySearch(), ...filters })).map((row) => row.id);
      expect(await found({ query: "QTN/2030-31/001" })).toEqual([finalized.id]);
      expect(await found({ query: "Sample Paper" })).toEqual(expect.arrayContaining([finalized.id, finalPi.id, invoice.id]));
      expect(await found({ query: CUSTOMER_GSTIN })).toEqual([finalized.id]);
      expect(await found({ type: "TAX_INVOICE", status: "CANCELLED" })).toEqual([invoice.id]);
      expect(await found({ status: "FINALIZED", type: "QUOTATION" })).toContain(finalized.id);

      const bulk = await office.documents.finalize(
        (
          await office.documents.createDraft("QUOTATION", {
            ...input,
            lines: [{ ...quoted, quantity: "5", unitPrice: "8,50,000", discountKind: "NONE", discountValue: "" }],
            advances: [{ receivedOn: "2030-04-02", amount: "1,00,000", reference: "Not copied" }],
          })
        ).id,
      );
      expect(bulk.displayNumber).toBe("QTN/2030-31/002");
      const bulkLine = bulk.version.lines[0];
      if (!bulkLine) throw new Error("missing line");
      const partial = await office.documents.convert(bulk.id, [{ sourceLineId: bulkLine.id, quantityMilli: 2000 }]);
      expect(partial.version.lines[0]?.quantityMilli).toBe(2000);
      expect(partial.version.advances).toEqual([]);
      expect((await office.documents.get(bulk.id)).version).toEqual(bulk.version);
      expect((await office.documents.convertibleLines(bulk.id))[0]).toMatchObject({ convertedMilli: 0, remainingMilli: 5000 });
      const partialFinal = await office.documents.finalize(partial.id);
      expect(partialFinal.displayNumber).toBe("PI/2030-31/002");
      expect((await office.documents.convertibleLines(bulk.id))[0]).toMatchObject({ convertedMilli: 2000, remainingMilli: 3000 });
      await expect(office.documents.convert(bulk.id, [{ sourceLineId: bulkLine.id, quantityMilli: 4000 }])).rejects.toSatisfy(
        (error) => error instanceof DocumentValidationError && error.fields[0]?.code === "overConverted",
      );
      await office.documents.cancel(partialFinal.id, "Synthetic release");
      expect((await office.documents.convertibleLines(bulk.id))[0]).toMatchObject({ convertedMilli: 0, remainingMilli: 5000 });
      expect((await office.documents.convert(bulk.id, [{ sourceLineId: bulkLine.id, quantityMilli: 4000 }])).status).toBe("DRAFT");

      const documentsBefore = await count(office.db, "documents");
      const versionsBefore = await count(office.db, "document_versions");
      const relationsBefore = await count(office.db, "document_relations");
      office.driver.close();
      office = openOffice(path, false);
      expect(await count(office.db, "documents")).toBe(documentsBefore);
      expect(await count(office.db, "document_versions")).toBe(versionsBefore);
      expect(await count(office.db, "document_relations")).toBe(relationsBefore);
      expect((await office.documents.get(finalized.id)).displayNumber).toBe("QTN/2030-31/001");
      expect((await office.documents.get(invoice.id)).status).toBe("CANCELLED");
      expect(await office.documents.pdfPayload(finalized.id, "en")).toEqual(english);
      expect(await found({ status: "CANCELLED" })).toContain(invoice.id);

      const quoteSequence = await nextSequence(office.db, "QUOTATION");
      const failingFinalize = createDocumentService(office.db, {
        clock,
        audit: async (tx, record: NewAuditRecord) => {
          if (record.action === "document.finalized") throw new Error("audit failed");
          await recordAudit(tx, record);
        },
      });
      const rollbackDraft = await failingFinalize.createDraft("QUOTATION", input);
      await expect(failingFinalize.finalize(rollbackDraft.id)).rejects.toThrow("audit failed");
      expect((await office.documents.get(rollbackDraft.id)).status).toBe("DRAFT");
      expect((await office.documents.get(rollbackDraft.id)).displayNumber).toBeNull();
      expect(await nextSequence(office.db, "QUOTATION")).toBe(quoteSequence);
      expect(await count(office.db, "document_versions")).toBe(versionsBefore + 1);

      const failingSnapshot = createDocumentService(office.db, {
        clock,
        repositoryFor: (tx) => ({
          ...createDocumentRepository(tx),
          sealVersion: () => Promise.reject(new Error("snapshot failed")),
        }),
      });
      await expect(failingSnapshot.finalize(rollbackDraft.id)).rejects.toThrow("snapshot failed");
      expect((await office.documents.get(rollbackDraft.id)).displayNumber).toBeNull();
      expect(await nextSequence(office.db, "QUOTATION")).toBe(quoteSequence);

      const failingConvert = createDocumentService(office.db, {
        clock,
        audit: async (tx, record: NewAuditRecord) => {
          if (record.action === "document.converted") throw new Error("convert failed");
          await recordAudit(tx, record);
        },
      });
      const relationsNow = await count(office.db, "document_relations");
      await expect(failingConvert.convert(bulk.id, [{ sourceLineId: bulkLine.id, quantityMilli: 1000 }])).rejects.toThrow("convert failed");
      expect(await count(office.db, "document_relations")).toBe(relationsNow);
      expect((await office.documents.get(bulk.id)).version).toEqual(bulk.version);

      const resumed = await office.documents.finalize(rollbackDraft.id);
      expect(resumed.displayNumber).toBe("QTN/2030-31/003");
    } finally {
      office.driver.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("allocates separate gap-free numbers under concurrent finalization", async () => {
    const root = mkdtempSync(join(tmpdir(), "teknic-numbers-"));
    const path = join(root, "teknic.db");
    const office = openOffice(path, true);
    try {
      await office.company.save({ ...emptyCompanyInput(), legalName: "Sample Engineering Pvt Ltd", gstin: COMPANY_GSTIN, stateCode: "27" });
      const customer = await office.customers.create({ ...emptyCustomerInput(), name: "Sample Paper Industries", gstin: CUSTOMER_GSTIN });
      const product = await office.products.create({
        ...emptyProductInput(),
        name: "NC Cutter",
        hsnSac: "0000",
        gstRate: "1800",
        unit: "NOS",
        price: "8,50,000",
      });
      const line = await office.documents.lineFromProduct(product.id);
      const make = async (type: "QUOTATION" | "PROFORMA_INVOICE" | "TAX_INVOICE", date = "2030-04-01") => {
        const base = await office.documents.newDraft(type);
        return office.documents.createDraft(type, { ...base, customerId: customer.id, documentDate: date, lines: [line] });
      };
      const quotes = await Promise.all(Array.from({ length: 5 }, () => make("QUOTATION")));
      const numbered = await Promise.all(quotes.map((draft) => office.documents.finalize(draft.id)));
      expect(numbered.map((document) => document.displayNumber).sort()).toEqual([
        "QTN/2030-31/001",
        "QTN/2030-31/002",
        "QTN/2030-31/003",
        "QTN/2030-31/004",
        "QTN/2030-31/005",
      ]);
      expect(new Set(numbered.map((document) => document.sequenceNumber)).size).toBe(5);
      expect((await office.documents.finalize((await make("PROFORMA_INVOICE")).id)).displayNumber).toBe("PI/2030-31/001");
      expect((await office.documents.finalize((await make("TAX_INVOICE")).id)).displayNumber).toBe("INV/2030-31/001");
      const cancelled = numbered[0];
      if (!cancelled) throw new Error("missing quotation");
      await office.documents.cancel(cancelled.id, "Synthetic cancellation");
      expect((await office.documents.finalize((await make("QUOTATION")).id)).displayNumber).toBe("QTN/2030-31/006");
      expect((await office.documents.finalize((await make("QUOTATION", "2031-04-01")).id)).displayNumber).toBe("QTN/2031-32/001");
      expect((await office.documents.finalize((await make("QUOTATION", "2031-03-31")).id)).displayNumber).toBe("QTN/2030-31/007");
    } finally {
      office.driver.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("revises a finalized document in place under the same number and keeps the old version sealed", async () => {
    const root = mkdtempSync(join(tmpdir(), "teknic-revise-"));
    const office = openOffice(join(root, "teknic.db"), true);
    try {
      await office.company.save({ ...emptyCompanyInput(), legalName: "Sample Engineering Pvt Ltd", gstin: COMPANY_GSTIN, stateCode: "27" });
      const customer = await office.customers.create({ ...emptyCustomerInput(), name: "Sample Paper Industries", gstin: CUSTOMER_GSTIN });
      const other = await office.customers.create({ ...emptyCustomerInput(), name: "Other Sample Mills", gstin: CUSTOMER_GSTIN_LATER });
      const product = await office.products.create({
        ...emptyProductInput(),
        name: "NC Cutter",
        hsnSac: "0000",
        gstRate: "1800",
        unit: "NOS",
        price: "8,50,000",
      });
      const line = await office.documents.lineFromProduct(product.id);
      const base = await office.documents.newDraft("TAX_INVOICE");
      const draft = await office.documents.createDraft("TAX_INVOICE", { ...base, customerId: customer.id, lines: [line] });
      const issued = await office.documents.finalize(draft.id);
      expect(issued.displayNumber).toBe("INV/2030-31/001");

      const opened = await office.documents.startRevision(issued.id);
      expect(opened.revision?.versionNo).toBe(2);
      expect(opened.version.id).toBe(issued.version.id);
      expect((await office.documents.startRevision(issued.id)).revision?.id).toBe(opened.revision?.id);
      const revisionInput = asDraft({ ...opened, version: opened.revision ?? opened.version });
      // A revision may name another customer. The document keeps the old one until it is finalized.
      const pending = await office.documents.updateDraft(issued.id, {
        ...revisionInput,
        customerId: other.id,
        lines: revisionInput.lines.map((item) => ({ ...item, quantity: "2" })),
      });
      expect(pending.customerId).toBe(customer.id);
      expect(pending.revisionCustomerId).toBe(other.id);
      expect((await office.documents.get(issued.id)).version.customerSnapshot?.name).toBe("Sample Paper Industries");
      const revised = await office.documents.finalize(issued.id);
      expect(revised.id).toBe(issued.id);
      expect(revised.customerId).toBe(other.id);
      expect(revised.version.customerSnapshot?.name).toBe("Other Sample Mills");
      expect(revised.version.customerName).toBe("Other Sample Mills");
      const revisedAudit = await selectRows(
        office.db,
        z.object({ old_value: column.text(), new_value: column.text() }),
        "SELECT old_value, new_value FROM audit_logs WHERE action = 'document.revised' AND entity_id = ?",
        [issued.id],
      );
      expect(JSON.parse(revisedAudit[0]?.old_value ?? "{}")).toMatchObject({ customerId: customer.id, spiral: false, layout: "STANDARD" });
      expect(JSON.parse(revisedAudit[0]?.new_value ?? "{}")).toMatchObject({ customerId: other.id, spiral: false, layout: "STANDARD" });
      expect(revised.displayNumber).toBe("INV/2030-31/001");
      expect(revised.version.versionNo).toBe(2);
      expect(revised.version.lines[0]?.quantityMilli).toBe(2000);
      expect(revised.revision).toBeNull();
      expect(await nextSequence(office.db, "TAX_INVOICE")).toBe(2);
      expect(await count(office.db, "document_versions")).toBe(2);
      expect(await actions(office.db, issued.id)).toContain("document.revised");

      // Discarding a revision leaves the finalized version alone.
      await office.documents.startRevision(issued.id);
      const discarded = await office.documents.discardRevision(issued.id);
      expect(discarded.revision).toBeNull();
      expect(discarded.version.id).toBe(revised.version.id);

      // A filed tax invoice cannot be revised; a cancelled one cannot either.
      const filed = await office.documents.markGstFiled(issued.id);
      expect(filed.gstFiledAt).toBe(NOW);
      await expect(office.documents.startRevision(issued.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_REVISABLE" });
      await office.documents.cancel(issued.id, "Synthetic cancellation");
      await expect(office.documents.startRevision(issued.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_REVISABLE" });
    } finally {
      office.driver.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
