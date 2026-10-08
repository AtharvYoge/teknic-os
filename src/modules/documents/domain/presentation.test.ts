import { describe, expect, it } from "vitest";
import type { IssuerSnapshot } from "@/modules/company";
import { DEFAULT_PRESENTATION, issuerAddressKind, issuerHeader, issuerLogo } from "./presentation";

const logo = { mediaType: "image/png" as const, dataBase64: "AAAA" };
const logoMr = { mediaType: "image/png" as const, dataBase64: "BBBB" };

const v1: IssuerSnapshot = {
  schemaVersion: 1,
  capturedAt: "2030-04-01T04:30:00.000Z",
  companyId: "01ARZ3NDEKTSV4RRFFQ69G5FD4",
  legalName: "Sample Industries Private Limited",
  tradeName: "Sample Machines",
  gstin: null,
  pan: null,
  udyamNumber: null,
  stateCode: "27",
  tagline: null,
  signatoryName: null,
  signatoryDesignation: null,
  logo,
  registeredAddress: null,
  plantAddress: null,
  phone: null,
  email: null,
  bankAccount: null,
  terms: null,
  declaration: null,
  notes: null,
  jurisdiction: null,
};
const v2: IssuerSnapshot = { ...v1, schemaVersion: 2, addressKind: "PLANT", logoMr };

describe("document presentation", () => {
  it("keeps the original legal-name-then-trade-name header on documents finalized before this change", () => {
    expect(issuerHeader(v1, "TAX_INVOICE")).toEqual({ name: v1.legalName, tradeName: "Sample Machines", legalName: null });
    expect(issuerAddressKind(v1)).toBeNull();
  });

  it("uses the display name and the address chosen at finalization on newer documents", () => {
    expect(issuerHeader(v2, "QUOTATION")).toEqual({ name: "Sample Machines", tradeName: null, legalName: null });
    expect(issuerHeader(v2, "TAX_INVOICE")).toEqual({ name: "Sample Machines", tradeName: null, legalName: v1.legalName });
    expect(issuerHeader(v2, "QUOTATION", { ...DEFAULT_PRESENTATION, header: { name: "legal", legalNameLine: "always" } })).toEqual({
      name: v1.legalName,
      tradeName: null,
      legalName: null,
    });
    expect(issuerAddressKind(v2)).toBe("PLANT");
  });

  it("chooses the logo by language without inventing one", () => {
    expect(issuerLogo(v2, "mr")).toBe(logoMr);
    expect(issuerLogo(v2, "en")).toBe(logo);
    expect(issuerLogo(v1, "mr")).toBe(logo);
    expect(issuerLogo(v2, "mr", { ...DEFAULT_PRESENTATION, logo: "primary" })).toBe(logo);
    expect(issuerLogo(v2, "en", { ...DEFAULT_PRESENTATION, logo: "none" })).toBeNull();
  });
});
