import { describe, expect, it } from "vitest";
import { calculateDocument } from "./calculate";
import { summarizeByHsn } from "./hsn-summary";
import { parsePercentBasisPoints, parseRupeesToPaise } from "./parse";

describe("parsing typed amounts", () => {
  it("turns rupee text into paise without floating point", () => {
    expect(parseRupeesToPaise("8,50,000")).toBe(85_000_000);
    expect(parseRupeesToPaise("₹ 850000.5")).toBe(85_000_050);
    expect(parseRupeesToPaise("0")).toBe(0);
    expect(parseRupeesToPaise("-0.40", { signed: true })).toBe(-40);
    expect(() => parseRupeesToPaise("-1")).toThrow(expect.objectContaining({ code: "INVALID_UNIT_PRICE" }));
    expect(() => parseRupeesToPaise("1.234")).toThrow(expect.objectContaining({ code: "INVALID_UNIT_PRICE" }));
    expect(() => parseRupeesToPaise("abc")).toThrow(expect.objectContaining({ code: "INVALID_UNIT_PRICE" }));
  });

  it("turns percent text into basis points from 0 to 100", () => {
    expect(parsePercentBasisPoints("10")).toBe(1000);
    expect(parsePercentBasisPoints("12.5%")).toBe(1250);
    expect(parsePercentBasisPoints("100")).toBe(10_000);
    expect(() => parsePercentBasisPoints("100.01")).toThrow(expect.objectContaining({ code: "INVALID_DISCOUNT" }));
    expect(() => parsePercentBasisPoints("-5")).toThrow(expect.objectContaining({ code: "INVALID_DISCOUNT" }));
  });
});

describe("HSN tax summary", () => {
  it("adds up engine line amounts by HSN and rate, so rows total the document", () => {
    const result = calculateDocument({
      lines: [
        { quantityMilli: 1000, unitPricePaise: 85_000_000, discount: { kind: "none" }, gstRateBp: 1800, hsnSac: "8462" },
        { quantityMilli: 2000, unitPricePaise: 1_000_000, discount: { kind: "none" }, gstRateBp: 1800, hsnSac: "8462" },
        { quantityMilli: 1000, unitPricePaise: 500_000, discount: { kind: "none" }, gstRateBp: 500, hsnSac: "9987" },
      ],
      taxContext: { companyStateCode: "27", customerStateCode: "27", taxType: "INTRA" },
    });
    const rows = summarizeByHsn(result.lines);
    expect(rows.map((row) => [row.hsnSac, row.gstRateBp])).toEqual([
      ["8462", 1800],
      ["9987", 500],
    ]);
    expect(rows.reduce((sum, row) => sum + row.taxablePaise, 0)).toBe(result.taxablePaise);
    expect(rows.reduce((sum, row) => sum + row.taxPaise, 0)).toBe(result.totalTaxPaise);
    expect(rows[0]?.cgstPaise).toBe(rows[0]?.sgstPaise);
  });
});
