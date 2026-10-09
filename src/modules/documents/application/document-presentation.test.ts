import { describe, expect, it } from "vitest";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { resources } from "@/i18n";
import { createCompanyService, emptyCompanyInput, type CompanyInput } from "@/modules/company";
import { createCustomerService, emptyCustomerInput } from "@/modules/customers";
import { createProductService, emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import type { DocumentType } from "../domain/model";
import { joinedAddress } from "../domain/pdf-payload";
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
  terms: "1. Synthetic term.",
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
        return Promise.resolve(`C:\\generated\\${request.fileName}`);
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

  return { db, companies, documents, finalized, rendered, intraId: intra.id, interId: inter.id };
}

describe("issuer address on documents", () => {
  it("defaults each draft to the company's chosen address and records it in the finalized snapshot", async () => {
    const s = await setup({ defaultAddressKind: "PLANT" });
    expect((await s.documents.newDraft("QUOTATION")).issuerAddressKind).toBe("PLANT");
    const quote = await s.finalized("QUOTATION", s.intraId);
    expect(quote.version.issuerSnapshot?.addressKind).toBe("PLANT");
    const payload = await s.documents.pdfPayload(quote.id, "en");
    expect(payload.issuer.lines[0]).toBe("Works: Plot 7, Synthetic MIDC, Chakan - 410501, Maharashtra (27)");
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
      expect((await s.documents.pdfPayload(document.id, "en")).issuer.lines[0]).toBe("Works: Plot 7, Synthetic MIDC, Chakan - 410501, Maharashtra (27)");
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
  it("heads documents with the display name and adds the legal name only on tax invoices", async () => {
    const s = await setup();
    const quote = await s.documents.pdfPayload((await s.finalized("QUOTATION", s.intraId)).id, "en");
    expect(quote.issuer).toMatchObject({ name: "Sample Machines", tradeName: null, legalName: null });
    expect(quote.signatory.forCompany).toBe("For Sample Machines");

    const invoice = await s.documents.pdfPayload((await s.finalized("TAX_INVOICE", s.intraId)).id, "en");
    expect(invoice.issuer).toMatchObject({ name: "Sample Machines", legalName: "Sample Industries Private Limited" });
    expect(invoice.signatory.forCompany).toBe("For Sample Industries Private Limited");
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
    expect(s.rendered.map((request) => request.logo?.dataBase64)).toEqual([PNG_MR, PNG_EN]);
  });

  it("falls back to the main logo for Marathi when there is no Marathi logo", async () => {
    const s = await setup({ logoMr: null });
    const quote = await s.finalized("QUOTATION", s.intraId);
    await s.documents.generatePdf(quote.id, "mr");
    expect(s.rendered[0]?.logo?.dataBase64).toBe(PNG_EN);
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
    const s = await setup({ terms: "" });
    const payload = await s.documents.pdfPayload((await s.finalized("QUOTATION", s.intraId)).id, "en");
    expect(payload.terms).toBeNull();
  });
});

