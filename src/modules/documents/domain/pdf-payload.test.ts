import { describe, expect, it } from "vitest";
import english from "../../../../src-tauri/pdf/fixtures/payload-en.json";
import marathi from "../../../../src-tauri/pdf/fixtures/payload-mr.json";
import { resources } from "@/i18n";
import { FONT_SCALE_PERCENT, LOGO_HEIGHT_MM, type IssuerSnapshot } from "@/modules/company";
import { fileNameFor } from "../application/pdf";
import type { CommercialDocument } from "./model";
import { buildPdfPayload, cityPincode, joinedAddress, markRuns } from "./pdf-payload";
import { documentLayout, issuerLogos, showsBankDetails } from "./presentation";
import { LEGACY_TERMS_QR_FORMAT, isTermsUrl, termsSha256 } from "./terms-qr";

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
    termsPresentation: null,
    termsQr: null,
    roundingAdjustmentPaise: 0,
    spiral: null,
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
    // A current snapshot carries every layout value the template reads.
    const current = withIssuer({ infoGapMm: 4 });
    const payload = buildPdfPayload(current, "en", labels.documents.pdf, labels.products.units, (code) => code);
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
    expect(build(document).layout).toEqual({ fontScale: 1, logoHeightMm: LOGO_HEIGHT_MM.default, descriptionScale: 1, logoPlacements: [] });
    for (const [fontScalePercent, logoHeightMm] of [
      [FONT_SCALE_PERCENT.min, LOGO_HEIGHT_MM.min],
      [FONT_SCALE_PERCENT.default, LOGO_HEIGHT_MM.default],
      [FONT_SCALE_PERCENT.max, LOGO_HEIGHT_MM.max],
    ] as const) {
      const doc = withIssuer({ fontScalePercent, logoHeightMm });
      expect(documentLayout(issuer({ fontScalePercent, logoHeightMm }))).toEqual({ fontScale: fontScalePercent / 100, logoHeightMm, descriptionScale: 1 });
      expect(build(doc, "en").layout).toEqual(build(doc, "mr").layout);
      // The scale changes how text is drawn, never what it says.
      expect(build(doc).totals).toEqual(build(document).totals);
      expect(build(doc).amountInWords).toEqual(build(document).amountInWords);
    }
  });

  it("carries the captured logo placements in print order and the description scale", () => {
    const en = { xMm: 30, yMm: 2, heightMm: 12 };
    const mr = { xMm: 0, yMm: 20, heightMm: 15 };
    const both = withIssuer({ logo: EN_LOGO, logoMr: MR_LOGO, logoDisplay: "BOTH", logoPlacementEn: en, logoPlacementMr: mr, descriptionScalePercent: 130 });
    expect(build(both).layout.logoPlacements).toEqual([en, mr]);
    expect(build(both).layout.descriptionScale).toBe(1.3);
    // Only the Marathi logo prints: only its placement goes along.
    const mrOnly = withIssuer({ logo: EN_LOGO, logoMr: MR_LOGO, logoDisplay: "MR", logoPlacementEn: en, logoPlacementMr: mr });
    expect(build(mrOnly).layout.logoPlacements).toEqual([mr]);
    // Older snapshots have none: the stacked layout applies.
    const older = withIssuer({ logo: EN_LOGO, logoMr: MR_LOGO, logoDisplay: "BOTH" });
    // The gap goes along when captured; older snapshots leave it out and keep their header.
    expect(build(withIssuer({ infoGapMm: 6 })).layout.infoGapMm).toBe(6);
    expect("infoGapMm" in build(older).layout).toBe(false);
    expect(build(older).layout.logoPlacements).toEqual([null, null]);
    expect(build(both).totals).toEqual(build(document).totals);
  });

  it("prints the terms page for snapshots taken before the QR option, and a QR only for the captured link", () => {
    // The fixture snapshot has no terms choice: the full page, as issued.
    expect(document.version.issuerSnapshot?.termsPresentation).toBeUndefined();
    expect(build(document).terms?.text).toBe("1. Synthetic term one.");
    expect(build(document).termsQr).toBeNull();

    const link = "https://teknic.example/terms/proforma-v1";
    const qr = (termsQr: string | null, termsUrl: string | null = link): CommercialDocument => ({
      ...document,
      version: { ...document.version, issuerSnapshot: issuer({ termsPresentation: "QR", termsUrl }), termsQr },
    });
    expect(build(qr(link)).termsQr).toEqual({ text: link, above: "Scan the QR", below: "For T&C*" });
    expect(build(qr(link)).terms).toBeNull();
    expect(build(qr(link), "mr").termsQr).toEqual(build(qr(link)).termsQr);
    // No captured link: the full page, never a QR without a link.
    expect(build(qr(null)).termsQr).toBeNull();
    expect(build(qr(null)).terms?.text).toBe("1. Synthetic term one.");
    // A link that differs from the snapshot is refused, never redrawn from live data.
    expect(() => build(qr(link, "https://teknic.example/terms/other"))).toThrow(RangeError);
  });

  it("prints a document finalized with the old text QR on its full terms page, unchanged", () => {
    const legacy = `${LEGACY_TERMS_QR_FORMAT}\nDocument: PI/2030-31/001\nSHA-256: ${termsSha256("1. Synthetic term one.")}\n\n1. Synthetic term one.`;
    const old: CommercialDocument = {
      ...document,
      version: { ...document.version, issuerSnapshot: issuer({ termsPresentation: "QR" }), termsQr: legacy },
    };
    expect(build(old).termsQr).toBeNull();
    expect(build(old).terms?.text).toBe("1. Synthetic term one.");
  });

  it("accepts only short https terms links and hashes the canonical terms", () => {
    expect(isTermsUrl("https://teknic.example/terms/q-v1")).toBe(true);
    for (const bad of ["http://teknic.example/t", "https://teknic.example/a b", "https://localhost/t", `https://e.x/${"a".repeat(100)}`, "javascript:alert(1)", "https://user:pw@example.com/t"]) {
      expect(isTermsUrl(bad)).toBe(false);
    }
    expect(termsSha256("1. Synthetic term.\r\n२. कृत्रिम अट.")).toBe("e58c512cc25028972989b536187fbbe34f03e149e0d22efacbe52cf202c4c76e");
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

describe("addresses with missing parts", () => {
  it("leaves no stray dash, comma or empty line", () => {
    expect(cityPincode("Pune", "411001")).toBe("Pune - 411001");
    expect(cityPincode("Pune", null)).toBe("Pune");
    expect(cityPincode(null, "411001")).toBe("411001");
    expect(cityPincode(null, null)).toBe("");
    const stateOnly = { line1: null, line2: null, line3: null, city: null, state: "Maharashtra", stateCode: "27", pincode: null };
    expect(joinedAddress(stateOnly)).toBe("Maharashtra (27)");
    expect(joinedAddress({ ...stateOnly, city: "Pune" })).toBe("Pune, Maharashtra (27)");
  });
});

describe("Spiral/Slicer highlight marks", () => {
  it("marks every occurrence, longest phrase first, keeping the printed case", () => {
    expect(
      markRuns("Speed 000 rpm; SPEED max", [
        { text: "speed", style: "BOLD" },
        { text: "000 rpm", style: "HIGHLIGHT" },
      ]),
    ).toEqual([
      { text: "Speed", mark: "bold" },
      { text: " ", mark: null },
      { text: "000 rpm", mark: "highlight" },
      { text: "; ", mark: null },
      { text: "SPEED", mark: "bold" },
      { text: " max", mark: null },
    ]);
    expect(markRuns("plain", [])).toEqual([{ text: "plain", mark: null }]);
  });
});
