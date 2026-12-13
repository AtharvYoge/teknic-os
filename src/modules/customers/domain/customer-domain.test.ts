import { describe, expect, it } from "vitest";
import { gstinChecksum } from "@/core/india";
import { customerAuditValue, emptyCustomerInput, toCustomerSnapshot, type Customer } from "./model";
import { parseCustomerInput, CustomerValidationError } from "./validation";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const SAMPLE_GSTIN = gstin(["27", "SAMPL", "0000", "A", "1Z"]);
const SAMPLE_PAN = ["SAMPL", "0000", "A"].join("");
const SAMPLE_UDYAM = ["UDYAM-MH-", "00-", "0000001"].join("");

function codes(input: Parameters<typeof parseCustomerInput>[0]): string[] {
  try {
    parseCustomerInput(input);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(CustomerValidationError);
    return (error as CustomerValidationError).fields.map((field) => `${field.path}:${field.code}`);
  }
}

describe("customer validation", () => {
  it("accepts a name on its own and normalizes a valid GSTIN", () => {
    const parsed = parseCustomerInput({
      ...emptyCustomerInput(),
      name: "  ABC Engineering Pvt Ltd  ",
      gstin: ` ${SAMPLE_GSTIN.toLowerCase()} `,
      pan: SAMPLE_PAN.toLowerCase(),
      udyamNumber: SAMPLE_UDYAM.toLowerCase(),
    });
    expect(parsed.name).toBe("ABC Engineering Pvt Ltd");
    expect(parsed.nameNormalized).toBe("abc engineering pvt ltd");
    expect(parsed.gstin).toBe(SAMPLE_GSTIN);
    expect(parsed.pan).toBe(SAMPLE_PAN);
    expect(parsed.udyamNumber).toBe(SAMPLE_UDYAM);
    expect(parsed.stateCode).toBe("27");
    expect(parsed.billingAddress).toBeNull();
    expect(parsed.shippingAddress).toBeNull();
    expect(parsed.contact).toBeNull();
  });

  it("rejects a missing name", () => {
    expect(codes(emptyCustomerInput())).toContain("name:required");
  });

  it("rejects a GSTIN that is not in the GSTIN shape", () => {
    expect(codes({ ...emptyCustomerInput(), name: "Sample Customer", gstin: "not-a-gstin" })).toContain("gstin:gstin");
  });

  it("rejects a GSTIN whose checksum is wrong", () => {
    const last = SAMPLE_GSTIN.slice(14);
    const wrong = SAMPLE_GSTIN.slice(0, 14) + (last === "2" ? "3" : "2");
    expect(codes({ ...emptyCustomerInput(), name: "Sample Customer", gstin: wrong })).toContain("gstin:gstin");
  });

  it("rejects a PAN that is not a PAN", () => {
    expect(codes({ ...emptyCustomerInput(), name: "Sample Customer", pan: "NOTAPAN" })).toContain("pan:pan");
  });

  it("rejects an email and a pincode that are not valid", () => {
    const input = {
      ...emptyCustomerInput(),
      name: "Sample Customer",
      email: "not-an-email",
      billingAddress: {
        ...emptyCustomerInput().billingAddress,
        line1: "Plot 1",
        city: "Pune",
        state: "Maharashtra",
        stateCode: "27",
        pincode: "1234",
      },
    };
    const problems = codes(input);
    expect(problems).toContain("email:email");
    expect(problems).toContain("billingAddress.pincode:pincode");
  });

  it("rejects a billing state that disagrees with the GSTIN", () => {
    const problems = codes({
      ...emptyCustomerInput(),
      name: "Sample Customer",
      gstin: SAMPLE_GSTIN,
      billingAddress: {
        ...emptyCustomerInput().billingAddress,
        line1: "Plot 1",
        city: "Bengaluru",
        state: "Karnataka",
        stateCode: "29",
        pincode: "560001",
      },
    });
    expect(problems).toContain("billingAddress.stateCode:gstinState");
  });

  it("fills a blank billing state from the GSTIN and lets shipping differ", () => {
    const parsed = parseCustomerInput({
      ...emptyCustomerInput(),
      name: "Sample Customer",
      gstin: SAMPLE_GSTIN,
      shippingSameAsBilling: false,
      billingAddress: {
        ...emptyCustomerInput().billingAddress,
        line1: "Plot 1",
        city: "Pune",
        pincode: "411000",
      },
      shippingAddress: {
        ...emptyCustomerInput().billingAddress,
        line1: "Shed 2",
        city: "Ahmedabad",
        state: "Gujarat",
        stateCode: "24",
        pincode: "380001",
      },
    });
    expect(parsed.stateCode).toBe("27");
    expect(parsed.billingAddress?.stateCode).toBe("27");
    expect(parsed.billingAddress?.state).toBe("Maharashtra");
    expect(parsed.shippingAddress?.stateCode).toBe("24");
    expect(parsed.shippingSameAsBilling).toBe(false);
  });

  it("does not store a shipping address when it is the same as billing", () => {
    const parsed = parseCustomerInput({
      ...emptyCustomerInput(),
      name: "Sample Customer",
      shippingSameAsBilling: true,
      shippingAddress: {
        ...emptyCustomerInput().shippingAddress,
        line1: "Ignored",
        pincode: "bad",
      },
    });
    expect(parsed.shippingAddress).toBeNull();
    expect(parsed.shippingSameAsBilling).toBe(true);
  });

  it("rejects a duplicate alias and an alias that repeats the customer name", () => {
    expect(
      codes({ ...emptyCustomerInput(), name: "ABC Engineering", aliases: ["ABC", "abc"] }),
    ).toContain("aliases:duplicateAlias");
    expect(
      codes({ ...emptyCustomerInput(), name: "ABC Engineering", aliases: ["abc engineering"] }),
    ).toContain("aliases:aliasIsName");
  });
});

describe("customer snapshot", () => {
  const customer: Customer = {
    id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    name: "ABC Engineering Pvt Ltd",
    gstin: SAMPLE_GSTIN,
    pan: SAMPLE_PAN,
    udyamNumber: null,
    foreign: null,
    stateCode: "27",
    billingAddress: {
      line1: "Plot 1",
      line2: null,
      line3: null,
      city: "Pune",
      state: "Maharashtra",
      stateCode: "27",
      pincode: "411000",
      country: "India",
    },
    shippingSameAsBilling: true,
    shippingAddress: null,
    contactName: "Sample Contact",
    phone: "020-4000-0000",
    email: "accounts@example.com",
    aliases: ["ABC"],
    notes: null,
    isActive: true,
    trashedAt: null,
    createdAt: "2030-04-01T09:30:00.000Z",
    updatedAt: "2030-04-01T09:30:00.000Z",
  };

  it("copies billing into shipping and stays detached from the live customer", () => {
    const snapshot = toCustomerSnapshot(customer, "2030-04-01T09:30:00.000Z");
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.shippingSameAsBilling).toBe(true);
    expect(snapshot.shippingAddress).toEqual(snapshot.billingAddress);
    expect(snapshot.shippingAddress).not.toBe(snapshot.billingAddress);
    expect(snapshot.billingAddress).not.toBe(customer.billingAddress);
    if (snapshot.billingAddress) snapshot.billingAddress.line1 = "Changed";
    expect(customer.billingAddress?.line1).toBe("Plot 1");
    expect(snapshot.shippingAddress?.line1).toBe("Plot 1");
    expect(JSON.stringify(customerAuditValue(customer))).not.toContain("Changed");
  });
});

describe("optional address parts", () => {
  it("accepts a billing address with only the state", () => {
    const parsed = parseCustomerInput({
      ...emptyCustomerInput(),
      name: "Sample Customer",
      billingAddress: { ...emptyCustomerInput().billingAddress, state: "Maharashtra", stateCode: "27" },
    });
    expect(parsed.billingAddress).toMatchObject({ line1: null, city: null, pincode: null, stateCode: "27" });
  });

  it("still requires the state once an address is started, and checks a supplied pincode", () => {
    const problems = codes({
      ...emptyCustomerInput(),
      name: "Sample Customer",
      billingAddress: { ...emptyCustomerInput().billingAddress, city: "Pune", pincode: "12" },
    });
    // The state code is optional from schema 27; the state name is still required.
    expect(problems).toContain("billingAddress.state:required");
    expect(problems).not.toContain("billingAddress.stateCode:required");
    expect(problems).toContain("billingAddress.pincode:pincode");
    expect(problems).not.toContain("billingAddress.line1:required");
    expect(problems).not.toContain("billingAddress.city:required");
  });
});

describe("foreign customers (UAE)", () => {
  const uae = {
    ...emptyCustomerInput(),
    name: "Sample Gulf Buyer",
    billingAddress: { ...emptyCustomerInput().billingAddress, city: "Sample City", state: "Sample Emirate", country: "UAE", pincode: "00000" },
  };

  it("needs no state code or GSTIN and keeps an optional 15-digit TRN and export notes", () => {
    const parsed = parseCustomerInput({ ...uae, foreignTaxNumber: "000000000000000", exportDestination: "Sample Port" });
    expect(parsed.billingAddress).toMatchObject({ stateCode: null, pincode: "00000", country: "UAE" });
    expect(parsed.gstin).toBeNull();
    expect(parsed.stateCode).toBeNull();
    expect(parsed.foreign).toEqual({ taxLabel: "TRN", taxNumber: "000000000000000", destination: "Sample Port", currencyNote: null });
    expect(parseCustomerInput(uae).foreign).toBeNull();
  });

  it("checks the TRN only for the UAE", () => {
    expect(codes({ ...uae, foreignTaxNumber: "0000" })).toContain("foreignTaxNumber:trn");
    const elsewhere = { ...uae, billingAddress: { ...uae.billingAddress, country: "Oman" }, foreignTaxLabel: "VAT", foreignTaxNumber: "0000" };
    expect(codes(elsewhere)).not.toContain("foreignTaxNumber:trn");
  });
});
