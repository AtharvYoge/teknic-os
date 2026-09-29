import { describe, expect, it } from "vitest";
import { GST_RATES_BP } from "@/modules/products/domain/catalog";
import { parseQuantityMilli } from "./quantity";
import { divideRoundHalfUp } from "./rounding";
import { SUPPORTED_GST_RATES_BP } from "./tax-context";

describe("quantity milli-units", () => {
  it("parses whole and 3-decimal quantities without floating point", () => {
    expect(parseQuantityMilli("0")).toBe(0);
    expect(parseQuantityMilli("1")).toBe(1000);
    expect(parseQuantityMilli("2")).toBe(2000);
    expect(parseQuantityMilli("10")).toBe(10_000);
    expect(parseQuantityMilli("0.5")).toBe(500);
    expect(parseQuantityMilli("1.25")).toBe(1250);
    expect(parseQuantityMilli("1.250")).toBe(1250);
  });

  it("rejects a negative quantity, extra precision, and a blank value", () => {
    expect(() => parseQuantityMilli("-1")).toThrow(expect.objectContaining({ code: "INVALID_QUANTITY" }));
    expect(() => parseQuantityMilli("1.0001")).toThrow(expect.objectContaining({ code: "INVALID_QUANTITY" }));
    expect(() => parseQuantityMilli("")).toThrow(expect.objectContaining({ code: "INVALID_QUANTITY" }));
    expect(() => parseQuantityMilli("1.2.5")).toThrow(expect.objectContaining({ code: "INVALID_QUANTITY" }));
  });
});

describe("half-up rounding", () => {
  it("rounds a remainder of half away from zero and leaves an exact split unchanged", () => {
    expect(divideRoundHalfUp(0n, 1000n)).toBe(0n);
    expect(divideRoundHalfUp(499n, 1000n)).toBe(0n);
    expect(divideRoundHalfUp(500n, 1000n)).toBe(1n);
    expect(divideRoundHalfUp(1500n, 1000n)).toBe(2n);
    expect(divideRoundHalfUp(18_000n, 100n)).toBe(180n);
  });

  it("uses the same GST rates as the product master", () => {
    expect(SUPPORTED_GST_RATES_BP).toEqual(GST_RATES_BP);
  });
});
