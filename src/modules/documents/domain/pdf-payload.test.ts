import { describe, expect, it } from "vitest";
import english from "../../../../src-tauri/pdf/fixtures/payload-en.json";
import marathi from "../../../../src-tauri/pdf/fixtures/payload-mr.json";
import { resources } from "@/i18n";
import { FONT_SCALE_PERCENT, LOGO_HEIGHT_MM, type IssuerSnapshot } from "@/modules/company";
import { fileNameFor } from "../application/pdf";
import type { CommercialDocument } from "./model";
import { buildPdfPayload } from "./pdf-payload";
import { documentLayout, issuerLogos, showsBankDetails } from "./presentation";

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
    showBankDetails: null,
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

  const EN_LOGO = { mediaType: "image/png" as const, dataBase64: "RU5HTElTSA==" };
  const MR_LOGO = { mediaType: "image/png" as const, dataBase64: "TUFSQVRISQ==" };
  const baseIssuer = document.version.issuerSnapshot;
  if (!baseIssuer) throw new Error("fixture needs an issuer");
  const issuer = (partial: Partial<IssuerSnapshot>): IssuerSnapshot => ({ ...baseIssuer, ...partial });
  const withIssuer = (partial: Partial<IssuerSnapshot>): CommercialDocument => ({
    ...document,
    version: { ...document.version, issuerSnapshot: issuer(partial) },
  });
  const build = (doc: CommercialDocument, language: "en" | "mr" = "en") => {
    const labels = resources[language].translation;
    return buildPdfPayload(doc, language, labels.documents.pdf, labels.products.units, (code) => code);
  };

  it("chooses English, Marathi or both logos, English first, and leaves out a logo that was never uploaded", () => {
    const both = issuer({ logo: EN_LOGO, logoMr: MR_LOGO });
    expect(issuerLogos({ ...both, logoDisplay: "EN" }, "mr")).toEqual([EN_LOGO]);
    expect(issuerLogos({ ...both, logoDisplay: "MR" }, "en")).toEqual([MR_LOGO]);
    expect(issuerLogos({ ...both, logoDisplay: "BOTH" }, "en")).toEqual([EN_LOGO, MR_LOGO]);
    expect(issuerLogos({ ...both, logoDisplay: "BOTH" }, "mr")).toEqual([EN_LOGO, MR_LOGO]);
    expect(issuerLogos({ ...both, logoDisplay: "AUTO" }, "mr")).toEqual([MR_LOGO]);
    expect(issuerLogos({ ...both, logoDisplay: "AUTO" }, "en")).toEqual([EN_LOGO]);

    expect(issuerLogos(issuer({ logo: EN_LOGO, logoMr: null, logoDisplay: "BOTH" }), "en")).toEqual([EN_LOGO]);
    expect(issuerLogos(issuer({ logo: null, logoMr: MR_LOGO, logoDisplay: "BOTH" }), "en")).toEqual([MR_LOGO]);
    expect(issuerLogos(issuer({ logo: EN_LOGO, logoMr: null, logoDisplay: "MR" }), "mr")).toEqual([]);
    expect(issuerLogos(issuer({ logo: null, logoMr: null, logoDisplay: "BOTH" }), "en")).toEqual([]);
    // Snapshots from before the choice existed keep the language rule.
    expect(issuerLogos(issuer({ logo: EN_LOGO, logoMr: MR_LOGO }), "mr")).toEqual([MR_LOGO]);

    expect(build(withIssuer({ logo: null, logoMr: null, logoDisplay: "BOTH" })).issuer.hasLogo).toBe(false);
    expect(build(withIssuer({ logo: null, logoMr: MR_LOGO, logoDisplay: "EN" })).issuer.hasLogo).toBe(false);
    expect(build(withIssuer({ logo: EN_LOGO, logoMr: MR_LOGO, logoDisplay: "BOTH" }), "mr").issuer.hasLogo).toBe(true);
  });

  it("carries the captured font scale and logo height, and the original sizes for older snapshots", () => {
    expect(build(document).layout).toEqual({ fontScale: 1, logoHeightMm: LOGO_HEIGHT_MM.default });
    for (const [fontScalePercent, logoHeightMm] of [
      [FONT_SCALE_PERCENT.min, LOGO_HEIGHT_MM.min],
      [FONT_SCALE_PERCENT.default, LOGO_HEIGHT_MM.default],
      [FONT_SCALE_PERCENT.max, LOGO_HEIGHT_MM.max],
    ] as const) {
      const doc = withIssuer({ fontScalePercent, logoHeightMm });
      expect(documentLayout(issuer({ fontScalePercent, logoHeightMm }))).toEqual({ fontScale: fontScalePercent / 100, logoHeightMm });
      expect(build(doc, "en").layout).toEqual(build(doc, "mr").layout);
      // The scale changes how text is drawn, never what it says.
      expect(build(doc).totals).toEqual(build(document).totals);
      expect(build(doc).amountInWords).toEqual(build(document).amountInWords);
    }
  });

  it("prints bank details only when the document allows it and an account was captured", () => {
    const values = (doc: CommercialDocument, language: "en" | "mr" = "en") => build(doc, language).bank?.rows.map((row) => row.value);
    const shown = withIssuer({ showBankDetails: true });
    expect(values(shown)).toEqual(["Sample Bank, Pune", "Sample Industries", "000000000000", "SYNTHETIC"]);
    expect(build(withIssuer({ showBankDetails: false })).bank).toBeNull();
    expect(build(withIssuer({ showBankDetails: true, bankAccount: null })).bank).toBeNull();
    // Older snapshots without the choice keep showing the account they captured.
    expect(build(document).bank).not.toBeNull();
    expect(showsBankDetails(issuer({ showBankDetails: undefined }))).toBe(true);
    expect(values(shown, "mr")).toEqual(values(shown));
    expect(build(shown, "en").bank?.title).toBe(resources.en.translation.documents.pdf.bank);
    expect(build(shown, "mr").bank?.title).toBe(resources.mr.translation.documents.pdf.bank);
    expect(resources.mr.translation.documents.pdf.bank).not.toBe(resources.en.translation.documents.pdf.bank);
  });

  it("names PDF files from the document number, language and cancellation", () => {
    expect(fileNameFor("QTN/2030-31/001", "en")).toBe("QTN_2030-31_001.pdf");
    expect(fileNameFor("QTN/2030-31/001", "mr")).toBe("QTN_2030-31_001-mr.pdf");
    expect(fileNameFor("INV/2030-31/004", "en", true)).toBe("INV_2030-31_004-cancelled.pdf");
    expect(fileNameFor("INV/2030-31/004", "mr", true)).toBe("INV_2030-31_004-mr-cancelled.pdf");
  });
});
