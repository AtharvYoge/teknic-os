import { describe, expect, it } from "vitest";
import { sha256Hex } from "@/core/hash";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { resources } from "@/i18n";
import { createCompanyService, emptyCompanyInput, type CompanyInput, type IssuerSnapshot, termsForEveryType } from "@/modules/company";
import { createCustomerService, emptyCustomerInput } from "@/modules/customers";
import { createProductService, emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import type { DocumentType } from "../domain/model";
import { joinedAddress } from "../domain/pdf-payload";
import { issuerHeader, signatureCompanyName } from "../domain/presentation";
import { versionToInput } from "../domain/text";
import { TERMS_QR_LABELS } from "../domain/terms-qr";
import type { PdfRenderRequest } from "./pdf";
import { createDocumentService } from "./document-service";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const COMPANY_GSTIN = gstin(["27", "SAMPL", "0000", "A", "1Z"]);
const COMPANY_PAN = ["SAMPL", "0000", "A"].join("");
const PNG_EN = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_MR = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const EN = resources.en.translation.documents.pdf;
const MR = resources.mr.translation.documents.pdf;

const companyInput = (over: Partial<CompanyInput> = {}): CompanyInput => ({
  ...emptyCompanyInput(),
  legalName: "Sample Industries Private Limited",
  tradeName: "Sample Machines",
  gstin: COMPANY_GSTIN,
  pan: COMPANY_PAN,
  stateCode: "27",
  signatoryName: "Sample Signatory",
  signatoryDesignation: "Director",
  termsByType: termsForEveryType("1. Synthetic term."),
  jurisdiction: "Pune",
  registeredAddress: { line1: "Office 1, Synthetic Tower", line2: "", line3: "", city: "Pune", state: "Maharashtra", stateCode: "27", pincode: "411001" },
  plantAddress: { line1: "Plot 7, Synthetic MIDC", line2: "", line3: "", city: "Chakan", state: "Maharashtra", stateCode: "27", pincode: "410501" },
  logo: { mediaType: "image/png", dataBase64: PNG_EN },
  logoMr: { mediaType: "image/png", dataBase64: PNG_MR },
  ...over,
});

async function setup(company: Partial<CompanyInput> = {}) {
  const db = createMigratedDatabase();
  const companies = createCompanyService(db);
  const customers = createCustomerService(db);
  const products = createProductService(db);
  await companies.save(companyInput(company));
  const intra = await customers.create({
    ...emptyCustomerInput(),
    name: "Sample Paper Mills",
    gstin: gstin(["27", "XYZZZ", "0000", "B", "1Z"]),
    billingAddress: { line1: "Plot 2", line2: "", line3: "", city: "Nashik", state: "Maharashtra", stateCode: "27", pincode: "422001", country: "India" },
  });
  const inter = await customers.create({
    ...emptyCustomerInput(),
    name: "Sample Board Co",
    gstin: gstin(["29", "XYZZZ", "0000", "B", "1Z"]),
    billingAddress: { line1: "Plot 3", line2: "", line3: "", city: "Bengaluru", state: "Karnataka", stateCode: "29", pincode: "560001", country: "India" },
  });
  const product = await products.create({ ...emptyProductInput(), name: "NC Cutter", hsnSac: "8441", gstRate: "1800", unit: "NOS", price: "8,50,000" });
  const rendered: PdfRenderRequest[] = [];
  const documents = createDocumentService(
    db,
    { clock: { ulid: createUlid, now: () => "2030-04-01T04:30:00.000Z" } },
    {
      render: (request) => {
        rendered.push(request);
        return Promise.resolve({ path: `C:\\generated\\${request.fileName}`, exportPath: null, exportError: null });
      },
      open: () => Promise.resolve(),
    },
  );

  async function finalized(type: DocumentType, customerId: string, issuerAddressKind = "") {
    const base = await documents.newDraft(type);
    const line = await documents.lineFromProduct(product.id);
    const draft = await documents.createDraft(type, { ...base, customerId, issuerAddressKind, lines: [line] });
    return documents.finalize(draft.id);
  }

  return { db, companies, documents, finalized, rendered, intraId: intra.id, interId: inter.id, productId: product.id };
}

describe("issuer address on documents", () => {
  it("defaults each draft to the company's chosen address and records it in the finalized snapshot", async () => {
    const s = await setup({ defaultAddressKind: "PLANT" });
    expect((await s.documents.newDraft("QUOTATION")).issuerAddressKind).toBe("PLANT");
    const quote = await s.finalized("QUOTATION", s.intraId);
    expect(quote.version.issuerSnapshot?.addressKind).toBe("PLANT");
    const payload = await s.documents.pdfPayload(quote.id, "en");
    expect(payload.issuer.lines[0]).toBe("Plant: Plot 7, Synthetic MIDC, Chakan - 410501, Maharashtra (27)");
    expect(payload.issuer.lines.join("\n")).not.toContain("Synthetic Tower");
  });

  it("prints the registered or plant address the user chose, labelled from the language file", async () => {
    const s = await setup();
    const registered = await s.finalized("QUOTATION", s.intraId, "REGISTERED");
    const plant = await s.finalized("QUOTATION", s.intraId, "PLANT");
    expect((await s.documents.pdfPayload(registered.id, "en")).issuer.lines[0]).toBe(
      `${EN.addressKinds.REGISTERED}: Office 1, Synthetic Tower, Pune - 411001, Maharashtra (27)`,
    );
    expect((await s.documents.pdfPayload(plant.id, "mr")).issuer.lines[0]).toBe(
      `${MR.addressKinds.PLANT}: Plot 7, Synthetic MIDC, Chakan - 410501, Maharashtra (27)`,
    );
  });

  it("falls back to the address that exists when the chosen one is blank", async () => {
    const s = await setup({ plantAddress: { line1: "", line2: "", line3: "", city: "", state: "", stateCode: "", pincode: "" } });
    const quote = await s.finalized("QUOTATION", s.intraId, "PLANT");
    expect(quote.version.issuerSnapshot?.addressKind).toBe("REGISTERED");
  });

  it("keeps the address through quotation, proforma and invoice", async () => {
    const s = await setup();
    const quote = await s.finalized("QUOTATION", s.intraId, "PLANT");
    const quoteLine = quote.version.lines[0];
    if (!quoteLine) throw new Error("missing line");
    const pi = await s.documents.convert(quote.id, [{ sourceLineId: quoteLine.id, quantityMilli: 1000 }]);
    expect(pi.version.issuerAddressKind).toBe("PLANT");
    const finalPi = await s.documents.finalize(pi.id);
    const piLine = finalPi.version.lines[0];
    if (!piLine) throw new Error("missing line");
    const invoice = await s.documents.finalize((await s.documents.convert(finalPi.id, [{ sourceLineId: piLine.id, quantityMilli: 1000 }])).id);
    for (const document of [quote, finalPi, invoice]) {
      expect(document.version.issuerSnapshot?.addressKind).toBe("PLANT");
      expect((await s.documents.pdfPayload(document.id, "en")).issuer.lines[0]).toBe("Plant: Plot 7, Synthetic MIDC, Chakan - 410501, Maharashtra (27)");
    }
  });

  it("does not change a finalized document when the company master changes later", async () => {
    const s = await setup();
    const invoice = await s.finalized("TAX_INVOICE", s.intraId, "PLANT");
    const before = await s.documents.pdfPayload(invoice.id, "en");
    await s.companies.save(
      companyInput({
        tradeName: "Renamed Machines",
        plantAddress: { line1: "Moved Plot", line2: "", line3: "", city: "Satara", state: "Maharashtra", stateCode: "27", pincode: "415001" },
        defaultAddressKind: "REGISTERED",
        logoMr: null,
      }),
    );
    expect(await s.documents.pdfPayload(invoice.id, "en")).toEqual(before);
    expect((await s.documents.get(invoice.id)).version.issuerSnapshot?.logoMr?.dataBase64).toBe(PNG_MR);
  });
});

describe("display name and logos", () => {
  it("heads every document type with the display name and prints the legal name line when enabled", async () => {
    const s = await setup();
    for (const type of ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"] as const) {
      const payload = await s.documents.pdfPayload((await s.finalized(type, s.intraId)).id, "en");
      expect(payload.issuer).toMatchObject({ name: "Sample Machines", tradeName: null, legalName: "Sample Industries Private Limited" });
      expect(payload.signatory.forCompany).toBe("For Sample Industries Private Limited");
    }
  });

  it("leaves the legal name out when disabled, and still prints the display name, GSTIN and PAN", async () => {
    const s = await setup({ showLegalName: false });
    for (const type of ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"] as const) {
      const id = (await s.finalized(type, s.intraId)).id;
      for (const language of ["en", "mr"] as const) {
        const payload = await s.documents.pdfPayload(id, language);
        expect(payload.issuer).toMatchObject({ name: "Sample Machines", legalName: null });
        expect(JSON.stringify(payload)).not.toContain("Sample Industries Private Limited");
        expect(payload.issuer.lines.join("\n")).toContain(COMPANY_GSTIN);
        expect(payload.issuer.lines.join("\n")).toContain(COMPANY_PAN);
      }
    }
    const stored = await s.companies.current();
    expect(stored).toMatchObject({ legalName: "Sample Industries Private Limited", showLegalName: false });
  });

  it("keeps the legal-name choice a document was finalized with", async () => {
    const s = await setup();
    const quote = await s.finalized("QUOTATION", s.intraId);
    const before = await s.documents.pdfPayload(quote.id, "en");
    await s.companies.save(companyInput({ showLegalName: false }));
    expect(await s.documents.pdfPayload(quote.id, "en")).toEqual(before);
    expect(before.issuer.legalName).toBe("Sample Industries Private Limited");
    const later = await s.documents.pdfPayload((await s.finalized("QUOTATION", s.intraId)).id, "en");
    expect(later.issuer.legalName).toBeNull();
  });

  it("renders older snapshots without the setting as they were issued: legal name on tax invoices only", async () => {
    const s = await setup();
    const quote = await s.finalized("QUOTATION", s.intraId);
    const snapshot = quote.version.issuerSnapshot;
    if (!snapshot) throw new Error("snapshot missing");
    const legacy: IssuerSnapshot = { ...snapshot };
    delete legacy.showLegalName;
    delete legacy.signatureName;
    const quoteHeader = issuerHeader(legacy, "QUOTATION");
    expect(quoteHeader).toEqual({ name: "Sample Machines", tradeName: null, legalName: null });
    expect(signatureCompanyName(legacy, quoteHeader)).toBe("Sample Machines");
    const invoiceHeader = issuerHeader(legacy, "TAX_INVOICE");
    expect(invoiceHeader.legalName).toBe("Sample Industries Private Limited");
    expect(signatureCompanyName(legacy, invoiceHeader)).toBe("Sample Industries Private Limited");
  });

  it("uses the legal name when there is no display name", async () => {
    const s = await setup({ tradeName: "" });
    const invoice = await s.documents.pdfPayload((await s.finalized("TAX_INVOICE", s.intraId)).id, "en");
    expect(invoice.issuer).toMatchObject({ name: "Sample Industries Private Limited", legalName: null });
  });

  it("sends the Marathi logo for Marathi PDFs and the main logo otherwise", async () => {
    const s = await setup();
    const quote = await s.finalized("QUOTATION", s.intraId);
    await s.documents.generatePdf(quote.id, "mr");
    await s.documents.generatePdf(quote.id, "en");
    expect(s.rendered.map((request) => request.logos.map((logo) => logo.dataBase64))).toEqual([[PNG_MR], [PNG_EN]]);
  });

  it("falls back to the main logo for Marathi when there is no Marathi logo", async () => {
    const s = await setup({ logoMr: null });
    const quote = await s.finalized("QUOTATION", s.intraId);
    await s.documents.generatePdf(quote.id, "mr");
    expect(s.rendered[0]?.logos.map((logo) => logo.dataBase64)).toEqual([PNG_EN]);
    expect((await s.documents.pdfPayload(quote.id, "mr")).issuer.hasLogo).toBe(true);
  });
});

describe("PDF regression", () => {
  it("prints every required part of an intra-state invoice in English", async () => {
    const s = await setup();
    const invoice = await s.finalized("TAX_INVOICE", s.intraId);
    const payload = await s.documents.pdfPayload(invoice.id, "en");

    expect(payload.title).toBe(EN.titles.TAX_INVOICE);
    expect(payload.number).toBe(invoice.displayNumber);
    expect(payload.issuer.lines).toContain(`${EN.gstin}: ${COMPANY_GSTIN}`);
    expect(payload.issuer.lines).toContain(`${EN.pan}: ${COMPANY_PAN}`);
    expect(payload.billTo.name).toBe("Sample Paper Mills");
    expect(payload.billTo.lines[0]).toBe("Plot 2");
    expect(payload.lines).toEqual([
      expect.objectContaining({ no: "1", name: "NC Cutter", hsn: "8441", quantity: "1", unit: expect.any(String) as string, gst: "18%" }),
    ]);
    expect(payload.totals.map((row) => row.label)).toEqual([EN.subtotal, EN.taxable, EN.cgst, EN.sgst, EN.grandTotal]);
    expect(payload.totals.at(-1)?.value).toBe("₹10,03,000.00");
    expect(payload.taxSummary.headers).toContain(EN.cgst);
    expect(payload.taxSummary.rows[0]?.[0]).toBe("8441");
    expect(payload.amountInWords.value).toMatch(/Ten Lakh Three Thousand/);
    expect(payload.terms).toEqual({ title: EN.terms, text: "1. Synthetic term." });
    expect(payload.sections.map((section) => section.title)).not.toContain(EN.terms);
    expect(payload.signatory).toMatchObject({ name: "Sample Signatory", designation: "Director", label: EN.signatory });
    expect(payload.footer).toBe(EN.footer);
  });

  it("prints IGST for an inter-state customer and Marathi labels for a Marathi PDF", async () => {
    const s = await setup();
    const invoice = await s.finalized("TAX_INVOICE", s.interId);
    const payload = await s.documents.pdfPayload(invoice.id, "mr");
    expect(payload.language).toBe("mr");
    expect(payload.title).toBe(MR.titles.TAX_INVOICE);
    expect(payload.totals.map((row) => row.label)).toEqual([MR.subtotal, MR.taxable, MR.igst, MR.grandTotal]);
    expect(payload.taxSummary.headers).toContain(MR.igst);
    expect(payload.taxSummary.headers).not.toContain(MR.cgst);
    expect(payload.footer).toBe(MR.footer);
    expect(payload.issuer.name).toBe("Sample Machines");
  });

  it("is byte-for-byte the same every time for the same finalized document", async () => {
    const s = await setup();
    const invoice = await s.finalized("TAX_INVOICE", s.intraId);
    for (const language of ["en", "mr"] as const) {
      const first = JSON.stringify(await s.documents.pdfPayload(invoice.id, language));
      expect(JSON.stringify(await s.documents.pdfPayload(invoice.id, language))).toBe(first);
    }
    await s.documents.generatePdf(invoice.id, "en");
    await s.documents.generatePdf(invoice.id, "en");
    expect(s.rendered[0]).toEqual(s.rendered[1]);
  });
});

describe("issuer address and contact lines", () => {
  it("joins the company address lines with commas, trimming spaces and stray commas", () => {
    expect(
      joinedAddress({
        line1: " Shop No. 3, Deepjyot Building, DC Nagar, ",
        line2: "Near Jain Mandir,\nShilphata",
        line3: null,
        city: "Khopoli",
        state: "Maharashtra",
        stateCode: "27",
        pincode: "410203",
      }),
    ).toBe("Shop No. 3, Deepjyot Building, DC Nagar, Near Jain Mandir, Shilphata, Khopoli - 410203, Maharashtra (27)");
  });

  it("prints the address on one line, then phones and e-mail, and leaves the customer address as it was", async () => {
    const s = await setup({ phone: "020-4000-0000", phone2: "020-4000-0002", email: "accounts@example.com", gstin: "", pan: "" });
    const payload = await s.documents.pdfPayload((await s.finalized("QUOTATION", s.intraId, "REGISTERED")).id, "en");
    expect(payload.issuer.lines).toEqual([
      "Regd. office: Office 1, Synthetic Tower, Pune - 411001, Maharashtra (27)",
      "Phone: 020-4000-0000, 020-4000-0002  ·  Email: accounts@example.com",
    ]);
    expect(payload.billTo.lines.slice(0, 3)).toEqual(["Plot 2", "Nashik - 422001", "Maharashtra (27)"]);
    expect(payload.shipTo.lines).toEqual(["Plot 2", "Nashik - 422001", "Maharashtra (27)"]);
  });

  it("prints one phone, or none, without empty labels", async () => {
    const one = await setup({ phone: "020-4000-0000", phone2: "", email: "" });
    const onePayload = await one.documents.pdfPayload((await one.finalized("QUOTATION", one.intraId)).id, "en");
    expect(onePayload.issuer.lines[1]).toBe("Phone: 020-4000-0000");

    const none = await setup({ phone: "", phone2: "", email: "accounts@example.com" });
    const nonePayload = await none.documents.pdfPayload((await none.finalized("QUOTATION", none.intraId)).id, "en");
    expect(nonePayload.issuer.lines[1]).toBe("Email: accounts@example.com");
    expect(nonePayload.issuer.lines.join("\n")).not.toContain("Phone");
  });

  it("stores two phones once each, keeps them after reopening, and snapshots them", async () => {
    const s = await setup({ phone: "", phone2: "020-4000-0001" });
    expect(await s.companies.current()).toMatchObject({ phone: "020-4000-0001", phone2: null });
    const saved = await s.companies.save(companyInput({ phone: "020-4000-0000", phone2: "020-4000-0000" }));
    expect(saved).toMatchObject({ phone: "020-4000-0000", phone2: null });
    await s.companies.save(companyInput({ phone: "020-4000-0000", phone2: "020-4000-0001" }));
    expect(await s.companies.current()).toMatchObject({ phone: "020-4000-0000", phone2: "020-4000-0001" });

    const quote = await s.finalized("QUOTATION", s.intraId);
    expect(quote.version.issuerSnapshot).toMatchObject({ phone: "020-4000-0000", phone2: "020-4000-0001" });
    await s.companies.save(companyInput({ phone: "020-4000-0009", phone2: "" }));
    expect((await s.documents.pdfPayload(quote.id, "en")).issuer.lines[1]).toContain("020-4000-0000, 020-4000-0001");
  });

  it("leaves out the terms page data when a document has no terms", async () => {
    const s = await setup({ termsByType: termsForEveryType("") });
    const payload = await s.documents.pdfPayload((await s.finalized("QUOTATION", s.intraId)).id, "en");
    expect(payload.terms).toBeNull();
  });
});

describe("signature block", () => {
  it("prints the configured name after For and a different authorized signatory, in English and Marathi", async () => {
    const s = await setup({ signatureName: "Sample Machines Works", signatoryName: "R. Sample", signatoryDesignation: "Partner" });
    for (const type of ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"] as const) {
      const id = (await s.finalized(type, s.intraId)).id;
      const english = await s.documents.pdfPayload(id, "en");
      expect(english.signatory).toEqual({ forCompany: "For Sample Machines Works", name: "R. Sample", designation: "Partner", label: EN.signatory });
      const marathi = await s.documents.pdfPayload(id, "mr");
      expect(marathi.signatory).toEqual({ forCompany: "Sample Machines Works करिता", name: "R. Sample", designation: "Partner", label: MR.signatory });
    }
  });

  it("falls back to the printed company name and leaves out an empty signatory", async () => {
    const shown = await setup({ signatureName: "", signatoryName: "", signatoryDesignation: "" });
    const withLegal = await shown.documents.pdfPayload((await shown.finalized("QUOTATION", shown.intraId)).id, "en");
    expect(withLegal.signatory).toEqual({ forCompany: "For Sample Industries Private Limited", name: null, designation: null, label: EN.signatory });

    const hidden = await setup({ signatureName: "  ", showLegalName: false, signatoryName: "" });
    const withoutLegal = await hidden.documents.pdfPayload((await hidden.finalized("TAX_INVOICE", hidden.intraId)).id, "mr");
    expect(withoutLegal.signatory.forCompany).toBe("Sample Machines करिता");
    expect(withoutLegal.signatory.name).toBeNull();
    expect(JSON.stringify(withoutLegal.signatory)).not.toContain("undefined");
  });

  it("keeps both names a document was finalized with after the settings change", async () => {
    const s = await setup({ signatureName: "Sample Machines Works", signatoryName: "R. Sample" });
    const invoice = await s.finalized("TAX_INVOICE", s.intraId);
    const before = await s.documents.pdfPayload(invoice.id, "en");
    await s.companies.save(companyInput({ signatureName: "Another Name", signatoryName: "Another Person" }));
    expect(await s.documents.pdfPayload(invoice.id, "en")).toEqual(before);
    expect(invoice.version.issuerSnapshot).toMatchObject({ signatureName: "Sample Machines Works", signatoryName: "R. Sample" });
    const reopened = await s.companies.current();
    expect(reopened).toMatchObject({ signatureName: "Another Name", signatoryName: "Another Person" });
  });
});

describe("terms and conditions per document type", () => {
  const perType = {
    QUOTATION: "1. Quotation valid for 30 days.\n2. Prices ex-works.",
    PROFORMA_INVOICE: "1. 50% advance with order.",
    TAX_INVOICE: "1. Payment within 15 days.\n\nInterest at 18% after the due date.",
  };

  it("gives each new document its own type's terms, and one type's edit leaves the others alone", async () => {
    const s = await setup({ termsByType: perType });
    expect((await s.documents.newDraft("QUOTATION")).terms).toBe(perType.QUOTATION);
    expect((await s.documents.newDraft("PROFORMA_INVOICE")).terms).toBe(perType.PROFORMA_INVOICE);
    expect((await s.documents.newDraft("TAX_INVOICE")).terms).toBe(perType.TAX_INVOICE);

    await s.companies.save(companyInput({ termsByType: { ...perType, PROFORMA_INVOICE: "1. Full advance." } }));
    expect((await s.companies.current())?.termsByType).toEqual({ ...perType, PROFORMA_INVOICE: "1. Full advance." });
    expect((await s.documents.newDraft("QUOTATION")).terms).toBe(perType.QUOTATION);
    expect((await s.documents.newDraft("TAX_INVOICE")).terms).toBe(perType.TAX_INVOICE);
  });

  it("lets a draft change or clear its terms without touching the defaults, and keeps an empty draft empty", async () => {
    const s = await setup({ termsByType: perType });
    const base = await s.documents.newDraft("TAX_INVOICE");
    const draft = await s.documents.createDraft("TAX_INVOICE", { ...base, customerId: s.intraId, terms: "Only for this invoice" });
    expect(draft.version.terms).toBe("Only for this invoice");
    expect((await s.companies.current())?.termsByType.TAX_INVOICE).toBe(perType.TAX_INVOICE);

    const cleared = await s.documents.updateDraft(draft.id, { ...versionToInput(draft.customerId, draft.version), terms: "" });
    expect(cleared.version.terms).toBeNull();
    const reopened = await s.documents.get(draft.id);
    expect(versionToInput(reopened.customerId, reopened.version).terms).toBe("");
    const saved = await s.documents.updateDraft(draft.id, versionToInput(reopened.customerId, reopened.version));
    expect(saved.version.terms).toBeNull();

    await s.companies.save(companyInput({ termsByType: { ...perType, TAX_INVOICE: "Changed default" } }));
    expect((await s.documents.get(draft.id)).version.terms).toBeNull();
  });

  it("gives a converted draft the target type's defaults, not the source's terms", async () => {
    const s = await setup({ termsByType: perType });
    const base = await s.documents.newDraft("QUOTATION");
    const line = await s.documents.lineFromProduct(s.productId);
    const quoteDraft = await s.documents.createDraft("QUOTATION", { ...base, customerId: s.intraId, terms: "Edited quotation terms", lines: [line] });
    const quote = await s.documents.finalize(quoteDraft.id);
    expect(quote.version.terms).toBe("Edited quotation terms");
    const [quoteLine] = quote.version.lines;
    if (!quoteLine) throw new Error("line missing");
    const proforma = await s.documents.convert(quote.id, [{ sourceLineId: quoteLine.id, quantityMilli: quoteLine.quantityMilli }]);
    expect(proforma.version.terms).toBe(perType.PROFORMA_INVOICE);

    const issuedProforma = await s.documents.finalize(proforma.id);
    const [proformaLine] = issuedProforma.version.lines;
    if (!proformaLine) throw new Error("line missing");
    await s.companies.save(companyInput({ termsByType: { ...perType, TAX_INVOICE: "" } }));
    const invoice = await s.documents.convert(issuedProforma.id, [{ sourceLineId: proformaLine.id, quantityMilli: proformaLine.quantityMilli }]);
    expect(invoice.version.terms).toBeNull();
  });

  it("freezes the printed terms on finalize, per type, in English and Marathi", async () => {
    const s = await setup({ termsByType: perType });
    const invoice = await s.finalized("TAX_INVOICE", s.intraId);
    expect(invoice.version.terms).toBe(perType.TAX_INVOICE);
    expect(invoice.version.issuerSnapshot?.terms).toBe(perType.TAX_INVOICE);
    const english = await s.documents.pdfPayload(invoice.id, "en");
    const marathi = await s.documents.pdfPayload(invoice.id, "mr");
    expect(english.terms).toEqual({ title: EN.terms, text: perType.TAX_INVOICE });
    expect(marathi.terms).toEqual({ title: MR.terms, text: perType.TAX_INVOICE });

    await s.companies.save(companyInput({ termsByType: termsForEveryType("Replaced everywhere") }));
    expect((await s.documents.get(invoice.id)).version).toEqual(invoice.version);
    expect(await s.documents.pdfPayload(invoice.id, "en")).toEqual(english);
  });
});

describe("terms as a QR code", () => {
  const perType = {
    QUOTATION: "1. Quotation valid for 30 days.\n2. Prices ex-works.",
    PROFORMA_INVOICE: "1. 50% advance with order.",
    TAX_INVOICE: "1. Payment within 15 days.\r\n\r\nInterest at 18% after the due date.",
  };
  const links = {
    QUOTATION: "https://teknic.example/terms/quotation-v1",
    PROFORMA_INVOICE: "https://teknic.example/terms/proforma-v1",
    TAX_INVOICE: "https://teknic.example/terms/invoice-v1",
  };
  const canonical = (terms: string) => terms.replace(/\r\n/g, "\n");

  it("keeps the full terms page by default, as before", async () => {
    const s = await setup({ termsByType: perType, termsUrlByType: links });
    expect((await s.companies.current())?.termsPresentation).toBe("PAGE");
    const quote = await s.finalized("QUOTATION", s.intraId);
    expect(quote.version.issuerSnapshot?.termsPresentation).toBe("PAGE");
    expect(quote.version.termsQr).toBeNull();
    const payload = await s.documents.pdfPayload(quote.id, "en");
    expect(payload.terms).toEqual({ title: EN.terms, text: perType.QUOTATION });
    expect(payload.termsQr).toBeNull();
  });

  it("captures each type's own link, exact terms and their SHA-256, and prints only the QR", async () => {
    const s = await setup({ termsByType: perType, termsUrlByType: links, termsPresentation: "QR" });
    for (const type of ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"] as const) {
      const document = await s.finalized(type, s.intraId);
      expect(document.version.issuerSnapshot?.termsPresentation).toBe("QR");
      expect(document.version.termsQr).toBe(links[type]);
      expect(document.version.issuerSnapshot?.termsUrl).toBe(links[type]);
      expect(document.version.terms).toBe(perType[type]);
      expect(document.version.issuerSnapshot?.termsSha256).toBe(sha256Hex(canonical(perType[type])));
      const english = await s.documents.pdfPayload(document.id, "en");
      const marathi = await s.documents.pdfPayload(document.id, "mr");
      expect(english.terms).toBeNull();
      expect(english.termsQr).toEqual({ text: links[type], above: "Scan the QR", below: "For T&C*" });
      expect(marathi.terms).toBeNull();
      expect(marathi.termsQr).toEqual(english.termsQr);
    }
    expect(TERMS_QR_LABELS).toEqual({ above: "Scan the QR", below: "For T&C*" });
  });

  it("captures the draft's own terms and choice, not the company defaults", async () => {
    const s = await setup({ termsByType: perType, termsUrlByType: links });
    const base = await s.documents.newDraft("TAX_INVOICE");
    expect(base.termsPresentation).toBe("");
    const line = await s.documents.lineFromProduct(s.productId);
    const draft = await s.documents.createDraft("TAX_INVOICE", {
      ...base,
      customerId: s.intraId,
      terms: "१. फक्त या बीजकासाठी अट.",
      termsPresentation: "QR",
      lines: [line],
    });
    expect(versionToInput(draft.customerId, draft.version).termsPresentation).toBe("QR");
    const invoice = await s.documents.finalize(draft.id);
    expect(invoice.version.termsQr).toBe(links.TAX_INVOICE);
    expect(invoice.version.terms).toBe("१. फक्त या बीजकासाठी अट.");
    expect(invoice.version.issuerSnapshot?.termsSha256).toBe(sha256Hex("१. फक्त या बीजकासाठी अट."));

    // A draft may also keep the full page while the company uses QR codes.
    await s.companies.save(companyInput({ termsByType: perType, termsUrlByType: links, termsPresentation: "QR" }));
    const pageBase = await s.documents.newDraft("QUOTATION");
    const pageDraft = await s.documents.createDraft("QUOTATION", { ...pageBase, customerId: s.intraId, termsPresentation: "PAGE", lines: [line] });
    const quote = await s.documents.finalize(pageDraft.id);
    expect(quote.version.issuerSnapshot?.termsPresentation).toBe("PAGE");
    expect(quote.version.termsQr).toBeNull();
    expect((await s.documents.pdfPayload(quote.id, "en")).terms?.text).toBe(perType.QUOTATION);
    await expect(
      s.documents.createDraft("QUOTATION", { ...pageBase, customerId: s.intraId, termsPresentation: "LINK" }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("never changes a finalized QR when links, terms, the mode or drafts change, and regenerates it identically", async () => {
    const s = await setup({ termsByType: perType, termsUrlByType: links, termsPresentation: "QR" });
    const quote = await s.finalized("QUOTATION", s.intraId);
    await s.documents.generatePdf(quote.id, "en");
    await s.documents.generatePdf(quote.id, "mr");
    const qrOf = (index: number) => (JSON.parse(s.rendered[index]?.data ?? "{}") as { termsQr: unknown }).termsQr;
    const first = qrOf(0);
    expect(first).toEqual({ text: links.QUOTATION, ...TERMS_QR_LABELS });
    expect(qrOf(1)).toEqual(first);

    await s.companies.save(
      companyInput({
        termsByType: termsForEveryType("1. Replaced everywhere."),
        termsUrlByType: { ...links, QUOTATION: "https://teknic.example/terms/quotation-v2" },
        termsPresentation: "PAGE",
      }),
    );
    const later = await s.finalized("QUOTATION", s.intraId);
    expect(later.version.termsQr).toBeNull();
    expect((await s.documents.get(quote.id)).version).toEqual(quote.version);
    await s.documents.generatePdf(quote.id, "en");
    expect(qrOf(2)).toEqual(first);
    expect(s.rendered[2]?.data).toBe(s.rendered[0]?.data);
  });

  it("prints the full terms page when QR mode has no link, without blocking finalization", async () => {
    const long = Array.from({ length: 60 }, (_, index) => `${String(index + 1)}. Synthetic condition number ${String(index + 1)}.`).join("\n");
    const s = await setup({ termsByType: termsForEveryType(long), termsPresentation: "QR" });
    const issued = await s.finalized("QUOTATION", s.intraId);
    expect(issued.displayNumber).toBe("QTN/2030-31/001");
    expect(issued.version.termsQr).toBeNull();
    expect(issued.version.issuerSnapshot?.termsPresentation).toBe("PAGE");
    expect(issued.version.issuerSnapshot?.termsSha256).toBe(sha256Hex(long));
    const payload = await s.documents.pdfPayload(issued.id, "en");
    expect(payload.termsQr).toBeNull();
    expect(payload.terms?.text).toBe(long);
  });

  it("links long terms without any size limit on the text", async () => {
    const long = "१. ".concat("कृत्रिम अट ".repeat(400)).trimEnd();
    const s = await setup({ termsByType: termsForEveryType(long), termsUrlByType: links, termsPresentation: "QR" });
    const issued = await s.finalized("TAX_INVOICE", s.intraId);
    expect(issued.version.termsQr).toBe(links.TAX_INVOICE);
    expect(issued.version.terms).toBe(long);
    expect((await s.documents.pdfPayload(issued.id, "en")).terms).toBeNull();
  });

  it("prints neither a QR nor a page without terms", async () => {
    const s = await setup({ termsByType: termsForEveryType(""), termsUrlByType: links, termsPresentation: "QR" });
    const empty = await s.finalized("QUOTATION", s.intraId);
    expect(empty.version.termsQr).toBeNull();
    expect(empty.version.issuerSnapshot?.termsSha256).toBeNull();
    const payload = await s.documents.pdfPayload(empty.id, "en");
    expect(payload.termsQr).toBeNull();
    expect(payload.terms).toBeNull();
  });

  it("refuses links that are not short https addresses in Company settings", async () => {
    for (const bad of ["http://teknic.example/terms", "https://teknic.example/my terms", `https://teknic.example/${"a".repeat(100)}`]) {
      const db = createMigratedDatabase();
      await expect(
        createCompanyService(db).save(companyInput({ termsUrlByType: { ...links, PROFORMA_INVOICE: bad } })),
      ).rejects.toMatchObject({ fields: [{ path: "termsUrlByType.PROFORMA_INVOICE", code: "termsUrl" }] });
    }
    const s = await setup({ termsUrlByType: { ...links, QUOTATION: "  " } });
    expect((await s.companies.current())?.termsUrlByType).toEqual({ ...links, QUOTATION: null });
  });

  it("keeps the captured link out of drafts and away from later edits, at the database", async () => {
    const s = await setup({ termsByType: perType, termsUrlByType: links, termsPresentation: "QR" });
    const quote = await s.finalized("QUOTATION", s.intraId);
    await expect(s.db.execute("UPDATE document_versions SET terms_qr = 'https://x.example/t' WHERE id = ?", [quote.version.id])).rejects.toThrow();
    const base = await s.documents.newDraft("QUOTATION");
    const draft = await s.documents.createDraft("QUOTATION", { ...base, customerId: s.intraId });
    await expect(s.db.execute("UPDATE document_versions SET terms_qr = ? WHERE id = ?", [quote.version.termsQr, draft.version.id])).rejects.toThrow();
    expect((await s.documents.get(draft.id)).version.termsQr).toBeNull();
    await expect(s.db.execute("UPDATE company_document_defaults SET terms_url = 'http://insecure.example/t'")).rejects.toThrow();
  });
});
