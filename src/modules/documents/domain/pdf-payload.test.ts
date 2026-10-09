import { describe, expect, it } from "vitest";
import english from "../../../../src-tauri/pdf/fixtures/payload-en.json";
import marathi from "../../../../src-tauri/pdf/fixtures/payload-mr.json";
import { resources } from "@/i18n";
import type { CommercialDocument } from "./model";
import { buildPdfPayload } from "./pdf-payload";

/** Key structure only: the Rust template tests render these fixtures, so they must match what TypeScript sends. */
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.length === 0 ? [] : [shape(value[0])];
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, key === "advances" || key === "bank" || key === "terms" ? "optional" : shape(item)]),
    );
  }
  return value === null || typeof value === "string" ? "text or null" : typeof value;
}

const document: CommercialDocument = {
  id: "01ARZ3NDEKTSV4RRFFQ69G5FD0",
  type: "PROFORMA_INVOICE",
  status: "FINALIZED",
  customerId: "01ARZ3NDEKTSV4RRFFQ69G5FD2",
  fiscalYear: "2030-31",
  sequenceNumber: 1,
  displayNumber: "PI/2030-31/001",
  cancelledAt: null,
  cancellationReason: null,
  trashedAt: null,
  createdAt: "2030-04-01T04:30:00.000Z",
  updatedAt: "2030-04-01T04:30:00.000Z",
  sources: [],
  targets: [],
  version: {
    id: "01ARZ3NDEKTSV4RRFFQ69G5FD3",
    versionNo: 1,
    isFinal: true,
    documentDate: "2030-04-01",
    validUntil: null,
    dueDate: null,
    paymentTerms: null,
    customerReference: null,
    customerReferenceDate: null,
    internalReference: null,
    placeOfSupplyStateCode: "29",
    companyStateCode: "27",
    taxType: "INTER",
    customerName: "Sample Customer",
    customerGstin: null,
    issuerSnapshot: {
      schemaVersion: 1,
      capturedAt: "2030-04-01T04:30:00.000Z",
      companyId: "01ARZ3NDEKTSV4RRFFQ69G5FD4",
      legalName: "Sample Industries",
      tradeName: null,
      gstin: null,
      pan: null,
      udyamNumber: null,
      stateCode: "27",
      tagline: "Synthetic tagline",
      signatoryName: "Sample Signatory",
      signatoryDesignation: "Director",
      logo: null,
      registeredAddress: { line1: "Plot 1", line2: null, line3: null, city: "Pune", state: "Maharashtra", stateCode: "27", pincode: "411000" },
      plantAddress: null,
      phone: null,
      email: "accounts@example.com",
      bankAccount: { bankName: "Sample Bank", branch: "Pune", accountName: "Sample Industries", accountNumber: "000000000000", ifsc: "SYNTHETIC" },
      terms: null,
      declaration: null,
      notes: null,
      jurisdiction: null,
    },
    customerSnapshot: {
      schemaVersion: 1,
      capturedAt: "2030-04-01T04:30:00.000Z",
      customerId: "01ARZ3NDEKTSV4RRFFQ69G5FD2",
      name: "Sample Customer",
      gstin: null,
      pan: null,
      udyamNumber: null,
      stateCode: "29",
      billingAddress: { line1: "Plot 2", line2: null, line3: null, city: "Bengaluru", state: "Karnataka", stateCode: "29", pincode: "560000", country: "India" },
      shippingAddress: null,
      shippingSameAsBilling: true,
      contactName: null,
      phone: null,
      email: null,
    },
    terms: "1. Synthetic term one.",
    declaration: null,
    notes: null,
    jurisdiction: "Pune",
    issuerAddressKind: null,
    roundingAdjustmentPaise: 0,
    totals: {
      subtotalPaise: 85_000_000,
      discountPaise: 0,
      taxablePaise: 85_000_000,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 15_300_000,
      totalTaxPaise: 15_300_000,
      roundingAdjustmentPaise: 0,
      grandTotalPaise: 100_300_000,
      totalAdvancePaise: 40_000_000,
      balanceDuePaise: 60_300_000,
    },
    finalizedAt: "2030-04-01T04:30:00.000Z",
    lines: [
      {
        id: "01ARZ3NDEKTSV4RRFFQ69G5FD5",
        lineNo: 1,
        productId: null,
        sourceLineId: null,
        productName: "NC Cutter",
        description: "Synthetic machine description",
        hsnSac: "0000",
        unit: "NOS",
        approvedPricePaise: 85_000_000,
        gstRateBp: 1800,
        quantityMilli: 1000,
        unitPricePaise: 85_000_000,
        discount: { kind: "none" },
        amounts: {
          grossPaise: 85_000_000,
          discountPaise: 0,
          taxablePaise: 85_000_000,
          cgstPaise: 0,
          sgstPaise: 0,
          igstPaise: 15_300_000,
          taxPaise: 15_300_000,
          lineTotalPaise: 100_300_000,
        },
      },
    ],
    advances: [
      { id: "01ARZ3NDEKTSV4RRFFQ69G5FD6", sortOrder: 1, receivedOn: "2030-04-01", amountPaise: 15_000_000, reference: "Synthetic 1" },
      { id: "01ARZ3NDEKTSV4RRFFQ69G5FD7", sortOrder: 2, receivedOn: "2030-04-05", amountPaise: 25_000_000, reference: "Synthetic 2" },
    ],
  },
};

describe("PDF payload", () => {
  it("has the shape the Typst template and its Rust fixtures expect", () => {
    const labels = resources.en.translation;
    const payload = buildPdfPayload(document, "en", labels.documents.pdf, labels.products.units, (code) => code);
    expect(shape(payload)).toEqual(shape(english));
    expect(shape(payload)).toEqual(shape(marathi));
  });

  it("matches the English fixture's stored totals and words", () => {
    const labels = resources.en.translation;
    const payload = buildPdfPayload(document, "en", labels.documents.pdf, labels.products.units, (code) =>
      code === "29" ? "Karnataka" : code,
    );
    expect(payload.totals).toEqual(english.totals);
    expect(payload.amountInWords).toEqual(english.amountInWords);
    expect(payload.taxSummary).toEqual(english.taxSummary);
    expect(payload.advances).toEqual(english.advances);
    expect(payload.lines).toEqual(english.lines);
  });

  it("refuses to build from a draft", () => {
    const labels = resources.en.translation;
    const draft: CommercialDocument = { ...document, status: "DRAFT", version: { ...document.version, isFinal: false } };
    expect(() => buildPdfPayload(draft, "en", labels.documents.pdf, labels.products.units, (code) => code)).toThrow(RangeError);
  });
});
