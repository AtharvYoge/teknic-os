import { describe, expect, it } from "vitest";
import { gstinChecksum } from "@/core/india";
import { inspectLogo } from "./logo";
import {
  companyAuditValue,
  emptyCompanyInput,
  profileToInput,
  resolveAddressKind,
  toIssuerSnapshot,
  type CompanyProfile,
  type PostalAddress,
} from "./model";
import { CompanyValidationError, parseCompanyInput } from "./validation";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const SAMPLE_GSTIN = gstin(["27", "SAMPL", "0000", "A", "1Z"]);
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const address: PostalAddress = {
  line1: "Plot 1",
  line2: null,
  line3: null,
  city: "Pune",
  state: "Maharashtra",
  stateCode: "27",
  pincode: "411000",
};

function profile(over: Partial<CompanyProfile> = {}): CompanyProfile {
  return {
    id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    legalName: "Sample Industries",
    tradeName: null,
    gstin: SAMPLE_GSTIN,
    pan: ["SAMPL", "0000", "A"].join(""),
    udyamNumber: null,
    stateCode: "27",
    tagline: null,
    showLegalName: true,
    signatureName: null,
    signatoryName: "A. Sample",
    signatoryDesignation: "Director",
    logo: { mediaType: "image/png", dataBase64: PNG },
    logoMr: null,
    logoDisplay: "AUTO",
    logoHeightMm: 18,
    fontScalePercent: 100,
    logoPlacementEn: null,
    logoPlacementMr: null,
    descriptionScalePercent: 100,
    infoGapMm: 4,
    logoSource: null,
    logoMrSource: null,
    logoCrop: null,
    logoMrCrop: null,
    showBankDetails: true,
    termsPresentation: "PAGE",
    registeredAddress: address,
    plantAddress: null,
    defaultAddressKind: null,
    phone: "020-4000-0000",
    phone2: null,
    email: "accounts@example.com",
    bankAccount: null,
    documentText: { declaration: null, notes: null, jurisdiction: null },
    termsByType: { QUOTATION: "Payment in 30 days.", PROFORMA_INVOICE: null, TAX_INVOICE: null },
    termsUrlByType: { QUOTATION: null, PROFORMA_INVOICE: null, TAX_INVOICE: null },
    createdAt: "2030-04-01T00:00:00.000Z",
    updatedAt: "2030-04-01T00:00:00.000Z",
    ...over,
  };
}

describe("company profile validation", () => {
  it("requires a legal name and accepts a blank optional profile", () => {
    expect(() => parseCompanyInput(emptyCompanyInput())).toThrow(CompanyValidationError);
    const parsed = parseCompanyInput({ ...emptyCompanyInput(), legalName: "  Sample Industries  " });
    expect(parsed.legalName).toBe("Sample Industries");
    expect(parsed.gstin).toBeNull();
    expect(parsed.registeredAddress).toBeNull();
    expect(parsed.bankAccount).toBeNull();
  });

  it("checks GSTIN, fills the state from it, and rejects a mismatched PAN", () => {
    const parsed = parseCompanyInput({ ...emptyCompanyInput(), legalName: "Sample Industries", gstin: ` ${SAMPLE_GSTIN.toLowerCase()} ` });
    expect(parsed.gstin).toBe(SAMPLE_GSTIN);
    expect(parsed.stateCode).toBe("27");

    expect(() => parseCompanyInput({ ...emptyCompanyInput(), legalName: "Sample Industries", gstin: "not-a-gstin" })).toThrow(
      CompanyValidationError,
    );
    expect(() =>
      parseCompanyInput({
        ...emptyCompanyInput(),
        legalName: "Sample Industries",
        gstin: SAMPLE_GSTIN,
        pan: ["OTHER", "0000", "B"].join(""),
      }),
    ).toThrow(CompanyValidationError);
  });

  it("rejects a partial address and a partial bank account", () => {
    const addressError = (() => {
      try {
        parseCompanyInput({
          ...emptyCompanyInput(),
          legalName: "Sample Industries",
          registeredAddress: { ...emptyCompanyInput().registeredAddress, city: "Pune" },
        });
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(addressError).toBeInstanceOf(CompanyValidationError);
    expect((addressError as CompanyValidationError).fields.map((field) => field.path)).toContain("registeredAddress.line1");

    expect(() =>
      parseCompanyInput({
        ...emptyCompanyInput(),
        legalName: "Sample Industries",
        bank: { ...emptyCompanyInput().bank, bankName: "Sample Bank" },
      }),
    ).toThrow(CompanyValidationError);
  });

  it("accepts a png and rejects a file that only claims to be one", () => {
    expect(inspectLogo({ mediaType: "image/png", dataBase64: PNG }).ok).toBe(true);
    expect(inspectLogo({ mediaType: "image/png", dataBase64: btoa("hello") }).ok).toBe(false);
    expect(inspectLogo({ mediaType: "image/jpeg", dataBase64: btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0)) }).ok).toBe(true);
  });
});

describe("issuer snapshot", () => {
  it("is a detached copy that later profile edits cannot change", () => {
    const current = profile();
    const snapshot = toIssuerSnapshot(current, "2030-04-02T00:00:00.000Z");
    current.legalName = "Renamed";
    if (current.registeredAddress) current.registeredAddress.line1 = "Somewhere else";
    current.logo = null;

    expect(snapshot.schemaVersion).toBe(2);
    expect(snapshot.capturedAt).toBe("2030-04-02T00:00:00.000Z");
    expect(snapshot.legalName).toBe("Sample Industries");
    expect(snapshot.registeredAddress?.line1).toBe("Plot 1");
    expect(snapshot.logo?.dataBase64).toBe(PNG);
    expect(snapshot.terms).toBe("Payment in 30 days.");
  });

  it("keeps the logo bytes out of the audit payload", () => {
    const audit = companyAuditValue(profile());
    expect(JSON.stringify(audit)).not.toContain(PNG);
    expect(audit.logo?.mediaType).toBe("image/png");
    expect(audit.logo?.byteLength).toBeGreaterThan(0);
  });

  it("keeps the Marathi logo bytes out of the audit payload too", () => {
    const audit = companyAuditValue(profile({ logoMr: { mediaType: "image/png", dataBase64: PNG } }));
    expect(JSON.stringify(audit)).not.toContain(PNG);
    expect(audit.logoMr?.byteLength).toBeGreaterThan(0);
  });
});

describe("issuer address choice", () => {
  const plant: PostalAddress = { ...address, line1: "Plot 7", city: "Chakan" };

  it("uses the chosen address, then the company default, then the registered address", () => {
    const both = profile({ plantAddress: plant });
    expect(resolveAddressKind(both, "PLANT")).toBe("PLANT");
    expect(resolveAddressKind({ ...both, defaultAddressKind: "PLANT" }, null)).toBe("PLANT");
    expect(resolveAddressKind(both, null)).toBe("REGISTERED");
  });

  it("falls back to whichever address exists, or none", () => {
    expect(resolveAddressKind(profile(), "PLANT")).toBe("REGISTERED");
    expect(resolveAddressKind(profile({ registeredAddress: null, plantAddress: plant }), "REGISTERED")).toBe("PLANT");
    expect(resolveAddressKind(profile({ registeredAddress: null }), null)).toBeNull();
  });

  it("records the address and the Marathi logo in a version 2 snapshot", () => {
    const snapshot = toIssuerSnapshot(profile({ plantAddress: plant, logoMr: { mediaType: "image/png", dataBase64: PNG } }), "2030-04-02T00:00:00.000Z", "PLANT");
    expect(snapshot).toMatchObject({ schemaVersion: 2, addressKind: "PLANT", logoMr: { dataBase64: PNG } });
  });

  it("defaults an older profile without a stored choice to the address it has", () => {
    expect(profileToInput(profile()).defaultAddressKind).toBe("REGISTERED");
    expect(profileToInput(profile({ registeredAddress: null, plantAddress: plant })).defaultAddressKind).toBe("PLANT");
  });
});
