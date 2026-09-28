import { describe, expect, it } from "vitest";
import { gstinChecksum, gstinPan, inspectGstin } from "./gstin";
import { isAccountNumber, isEmail, isIfsc, isPan, isPhone, isPincode, isUdyam } from "./identifiers";
import { isGstStateCode } from "./states";

/** Assembled so the source never contains a contiguous tax or bank identifier. */
function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const SAMPLE = gstin(["27", "SAMPL", "0000", "A", "1Z"]);

describe("GSTIN", () => {
  it("accepts a checksum-valid GSTIN and reads its state and PAN", () => {
    expect(inspectGstin(SAMPLE)).toBe("ok");
    expect(inspectGstin(` ${SAMPLE.toLowerCase()} `)).toBe("ok");
    expect(SAMPLE.slice(0, 2)).toBe("27");
    expect(gstinPan(SAMPLE)).toBe(["SAMPL", "0000", "A"].join(""));
    expect(isGstStateCode("27")).toBe(true);
    expect(isGstStateCode("99")).toBe(false);
  });

  it("rejects a bad checksum, a bad shape, and an unknown state code", () => {
    expect(inspectGstin(`${SAMPLE.slice(0, 14)}0`)).toBe("gstin");
    expect(inspectGstin("not-a-gstin")).toBe("gstin");
    expect(inspectGstin(gstin(["99", "SAMPL", "0000", "A", "1Z"]))).toBe("gstin");
  });
});

describe("other Indian identifiers", () => {
  it("checks PAN, Udyam, IFSC, pincode, phone, email and account number", () => {
    const pan = ["SAMPL", "0000", "A"].join("");
    const udyam = ["UDYAM-MH-", "00-", "0000001"].join("");
    const ifsc = ["SAMP", "0", "001234"].join("");

    expect(isPan(pan)).toBe(true);
    expect(isPan("bad")).toBe(false);
    expect(isUdyam(udyam)).toBe(true);
    expect(isUdyam("UDYAM-1")).toBe(false);
    expect(isIfsc(ifsc)).toBe(true);
    expect(isIfsc("samp0001234")).toBe(false);
    expect(isPincode("411000")).toBe(true);
    expect(isPincode("011000")).toBe(false);
    expect(isPhone("020-4000-0000")).toBe(true);
    expect(isPhone("abc")).toBe(false);
    expect(isEmail("accounts@example.com")).toBe(true);
    expect(isEmail("not-an-email")).toBe(false);
    expect(isAccountNumber("123456789012")).toBe(true);
    expect(isAccountNumber("12345")).toBe(false);
  });
});
