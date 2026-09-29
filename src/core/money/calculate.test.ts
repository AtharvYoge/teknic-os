import { describe, expect, it } from "vitest";
import { toProductSnapshot, type Product } from "@/modules/products/domain/model";
import { calculateDocument, lineInputFromCommercial, type Discount, type DocumentCalculationResult, type LineInput } from "./calculate";
import { resolveTaxContext, type TaxContext } from "./tax-context";

const INTER: TaxContext = { companyStateCode: "27", customerStateCode: "29", taxType: "INTER" };
const INTRA: TaxContext = { companyStateCode: "27", customerStateCode: "27", taxType: "INTRA" };
const NONE: Discount = { kind: "none" };

function line(overrides: Partial<LineInput> = {}): LineInput {
  return {
    quantityMilli: 1000,
    unitPricePaise: 85_000_000,
    discount: NONE,
    gstRateBp: 1800,
    ...overrides,
  };
}

function document(lines: readonly LineInput[], extra: Partial<Parameters<typeof calculateDocument>[0]> = {}) {
  return calculateDocument({ lines, taxContext: INTER, ...extra });
}

function invariants(result: DocumentCalculationResult): void {
  expect(result.grandTotalPaise).toBeGreaterThanOrEqual(0);
  expect(result.taxablePaise).toBeGreaterThanOrEqual(0);
  expect(result.balanceDuePaise).toBe(result.grandTotalPaise - result.totalAdvancePaise);
  expect(result.totalTaxPaise).toBe(result.cgstPaise + result.sgstPaise + result.igstPaise);
  expect(result.discountPaise).toBeLessThanOrEqual(result.subtotalPaise);
  expect(result.totalAdvancePaise).toBeLessThanOrEqual(result.grandTotalPaise);
  expect(result.subtotalPaise - result.discountPaise).toBe(result.taxablePaise);
  expect(result.grandTotalPaise).toBe(result.taxablePaise + result.totalTaxPaise + result.roundingAdjustmentPaise);
  for (const item of result.lines) {
    expect(item.discountPaise).toBeLessThanOrEqual(item.grossPaise);
    expect(item.taxablePaise).toBe(item.grossPaise - item.discountPaise);
    expect(item.taxPaise).toBe(item.cgstPaise + item.sgstPaise + item.igstPaise);
    expect(item.lineTotalPaise).toBe(item.taxablePaise + item.taxPaise);
  }
}

describe("line calculation", () => {
  it("multiplies quantity by unit price, then takes a percentage discount from the gross", () => {
    const result = document([
      line({
        quantityMilli: 2000,
        unitPricePaise: 10_000_000,
        discount: { kind: "percent", basisPoints: 1000 },
        gstRateBp: 0,
      }),
    ]);
    const [item] = result.lines;
    expect(item?.grossPaise).toBe(20_000_000);
    expect(item?.discountPaise).toBe(2_000_000);
    expect(item?.taxablePaise).toBe(18_000_000);
    expect(result.totalTaxPaise).toBe(0);
    invariants(result);
  });

  it("supports a fixed discount, a zero discount, and a full discount", () => {
    const fixed = document([line({ unitPricePaise: 10_000_000, discount: { kind: "fixed", paise: 2_500_000 }, gstRateBp: 0 })]);
    expect(fixed.lines[0]?.taxablePaise).toBe(7_500_000);

    const zero = document([line({ discount: { kind: "none" }, gstRateBp: 0 })]);
    expect(zero.discountPaise).toBe(0);
    expect(zero.taxablePaise).toBe(zero.subtotalPaise);

    const full = document([line({ discount: { kind: "percent", basisPoints: 10_000 }, gstRateBp: 1800 })]);
    expect(full.taxablePaise).toBe(0);
    expect(full.totalTaxPaise).toBe(0);
    expect(full.grandTotalPaise).toBe(0);
    invariants(full);
  });

  it("rejects a discount that would make the taxable amount negative", () => {
    expect(() => document([line({ discount: { kind: "fixed", paise: 85_000_001 } })])).toThrow(
      expect.objectContaining({ code: "INVALID_DISCOUNT" }),
    );
    expect(() => document([line({ discount: { kind: "percent", basisPoints: 10_001 } })])).toThrow(
      expect.objectContaining({ code: "INVALID_DISCOUNT" }),
    );
    expect(() => document([line({ discount: { kind: "percent", basisPoints: -1 } })])).toThrow(
      expect.objectContaining({ code: "INVALID_DISCOUNT" }),
    );
    expect(() => document([line({ discount: { kind: "fixed", paise: -1 } })])).toThrow(
      expect.objectContaining({ code: "INVALID_DISCOUNT" }),
    );
  });

  it("rejects a negative quantity or unit price and rounds the gross at the half-paise boundary", () => {
    expect(() => document([line({ quantityMilli: -1 })])).toThrow(expect.objectContaining({ code: "INVALID_QUANTITY" }));
    expect(() => document([line({ quantityMilli: 1.5 })])).toThrow(expect.objectContaining({ code: "INVALID_QUANTITY" }));
    expect(() => document([line({ unitPricePaise: -1 })])).toThrow(expect.objectContaining({ code: "INVALID_UNIT_PRICE" }));

    const up = document([line({ quantityMilli: 500, unitPricePaise: 1, gstRateBp: 0 })]);
    const down = document([line({ quantityMilli: 499, unitPricePaise: 1, gstRateBp: 0 })]);
    expect(up.subtotalPaise).toBe(1);
    expect(down.subtotalPaise).toBe(0);

    const zeroQty = document([line({ quantityMilli: 0, gstRateBp: 1800 })]);
    expect(zeroQty.grandTotalPaise).toBe(0);
  });
});

describe("GST", () => {
  it.each([
    [0, 0],
    [500, 4_250_000],
    [1200, 10_200_000],
    [1800, 15_300_000],
    [2800, 23_800_000],
  ] as const)("charges %i basis points on the taxable amount", (rate, tax) => {
    const result = document([line({ gstRateBp: rate })]);
    expect(result.taxablePaise).toBe(85_000_000);
    expect(result.igstPaise).toBe(tax);
    expect(result.cgstPaise).toBe(0);
    expect(result.sgstPaise).toBe(0);
    invariants(result);
  });

  it("rejects a rate outside the supported set", () => {
    expect(() => document([line({ gstRateBp: 300 })])).toThrow(expect.objectContaining({ code: "INVALID_TAX_RATE" }));
  });

  it("splits an intra-state rate into CGST and SGST, and keeps an odd paise on SGST", () => {
    const even = calculateDocument({
      lines: [line({ unitPricePaise: 10_000_000, gstRateBp: 1800 })],
      taxContext: INTRA,
    });
    expect(even.taxablePaise).toBe(10_000_000);
    expect(even.cgstPaise).toBe(900_000);
    expect(even.sgstPaise).toBe(900_000);
    expect(even.igstPaise).toBe(0);
    expect(even.grandTotalPaise).toBe(11_800_000);

    const odd = calculateDocument({
      lines: [line({ unitPricePaise: 3, quantityMilli: 1000, gstRateBp: 1800 })],
      taxContext: INTRA,
    });
    expect(odd.totalTaxPaise).toBe(1);
    expect(odd.cgstPaise).toBe(0);
    expect(odd.sgstPaise).toBe(1);
    invariants(odd);
  });

  it("rounds tax per line and then adds, so a document total is not rounded a second time", () => {
    const perLine = document([
      line({ unitPricePaise: 3, gstRateBp: 1800 }),
      line({ unitPricePaise: 3, gstRateBp: 1800 }),
    ]);
    expect(perLine.lines.map((item) => item.taxPaise)).toEqual([1, 1]);
    expect(perLine.totalTaxPaise).toBe(2);
  });

  it("sums mixed rates, a zero-tax line, and a discounted line", () => {
    const result = document([
      line({ unitPricePaise: 10_000_000, gstRateBp: 1800 }),
      line({ unitPricePaise: 10_000_000, gstRateBp: 500, discount: { kind: "percent", basisPoints: 1000 } }),
      line({ unitPricePaise: 5_000_000, gstRateBp: 0 }),
    ]);
    expect(result.subtotalPaise).toBe(25_000_000);
    expect(result.discountPaise).toBe(1_000_000);
    expect(result.taxablePaise).toBe(24_000_000);
    expect(result.igstPaise).toBe(1_800_000 + 450_000);
    invariants(result);
  });
});

describe("tax context", () => {
  it("resolves intra-state and inter-state from GST state codes only", () => {
    expect(resolveTaxContext("27", "27").taxType).toBe("INTRA");
    expect(resolveTaxContext("27", "29").taxType).toBe("INTER");
    expect(() => resolveTaxContext("Maharashtra", "27")).toThrow(expect.objectContaining({ code: "INVALID_TAX_CONTEXT" }));
    expect(() => resolveTaxContext("27", "99")).toThrow(expect.objectContaining({ code: "INVALID_TAX_CONTEXT" }));
    expect(() => document([line()], { taxContext: { companyStateCode: "27", customerStateCode: "29", taxType: "INTRA" } })).toThrow(
      expect.objectContaining({ code: "INVALID_TAX_CONTEXT" }),
    );
    expect(() =>
      calculateDocument({
        lines: [line()],
        taxContext: { companyStateCode: "27", customerStateCode: "27", taxType: "INTER" },
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_TAX_CONTEXT" }));
  });
});

describe("advances and rounding adjustment", () => {
  const priced = [line()];

  it("subtracts one advance or several advances from the grand total", () => {
    const none = document(priced);
    expect(none.totalAdvancePaise).toBe(0);
    expect(none.balanceDuePaise).toBe(100_300_000);

    const partial = document(priced, { advancesPaise: [40_000_000] });
    expect(partial.totalAdvancePaise).toBe(40_000_000);
    expect(partial.balanceDuePaise).toBe(60_300_000);

    const several = document(priced, { advancesPaise: [20_000_000, 20_000_000] });
    expect(several.totalAdvancePaise).toBe(40_000_000);
    expect(several.balanceDuePaise).toBe(60_300_000);

    const settled = document(priced, { advancesPaise: [100_300_000] });
    expect(settled.balanceDuePaise).toBe(0);
    invariants(settled);
  });

  it("rejects a negative advance and an advance above the grand total", () => {
    expect(() => document(priced, { advancesPaise: [-1] })).toThrow(expect.objectContaining({ code: "INVALID_ADVANCE" }));
    expect(() => document(priced, { advancesPaise: [100_300_001] })).toThrow(expect.objectContaining({ code: "INVALID_ADVANCE" }));
  });

  it("adds an explicit rounding adjustment and refuses one that would make the total negative", () => {
    const adjusted = document([line({ gstRateBp: 0, unitPricePaise: 100 })], { roundingAdjustmentPaise: -40 });
    expect(adjusted.roundingAdjustmentPaise).toBe(-40);
    expect(adjusted.grandTotalPaise).toBe(60);
    expect(document(priced).roundingAdjustmentPaise).toBe(0);
    expect(() => document([line({ gstRateBp: 0, unitPricePaise: 100 })], { roundingAdjustmentPaise: -101 })).toThrow(
      expect.objectContaining({ code: "NEGATIVE_AMOUNT" }),
    );
  });
});

describe("reference fixture and determinism", () => {
  it("matches the synthetic inter-state document", () => {
    const result = document([line()], { advancesPaise: [15_000_000, 25_000_000] });
    expect(result.subtotalPaise).toBe(85_000_000);
    expect(result.taxablePaise).toBe(85_000_000);
    expect(result.igstPaise).toBe(15_300_000);
    expect(result.roundingAdjustmentPaise).toBe(0);
    expect(result.grandTotalPaise).toBe(100_300_000);
    expect(result.totalAdvancePaise).toBe(40_000_000);
    expect(result.balanceDuePaise).toBe(60_300_000);
    invariants(result);
  });

  it("returns the same frozen result for the same input", () => {
    const input = { lines: [line({ discount: { kind: "percent", basisPoints: 500 } })], taxContext: INTER, advancesPaise: [1_000] };
    const first = calculateDocument(input);
    const second = calculateDocument(input);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.lines)).toBe(true);
    expect(Object.isFrozen(first.lines[0])).toBe(true);
    const captured = input.lines[0];
    if (captured) captured.quantityMilli = 999;
    expect(first.lines[0]?.quantityMilli).toBe(1000);
  });

  it("calculates from a product snapshot and ignores a later live price", () => {
    const product: Product = {
      id: "01ARZ3NDEKTSV4RRFFQ69G5FC0",
      name: "NC Cutter",
      description: null,
      hsnSac: "0000",
      gstRateBp: 1800,
      unit: "NOS",
      currentPricePaise: 85_000_000,
      aliases: [],
      technicalNotes: null,
      isActive: true,
      createdAt: "2030-01-01T00:00:00.000Z",
      updatedAt: "2030-01-01T00:00:00.000Z",
    };
    const snapshot = toProductSnapshot(product, "2030-04-01T00:00:00.000Z");
    const captured = lineInputFromCommercial(snapshot, 1000, NONE);
    product.currentPricePaise = 90_000_000;
    const result = document([captured]);
    expect(result.grandTotalPaise).toBe(100_300_000);
    expect(result.lines[0]?.productId).toBe(product.id);
    expect(result.lines[0]?.unitPricePaise).toBe(85_000_000);

    expect(() => lineInputFromCommercial({ ...snapshot, pricePaise: null }, 1000, NONE)).toThrow(
      expect.objectContaining({ code: "INVALID_UNIT_PRICE" }),
    );
    expect(() => lineInputFromCommercial({ ...snapshot, gstRateBp: null }, 1000, NONE)).toThrow(
      expect.objectContaining({ code: "INVALID_TAX_RATE" }),
    );
  });

  it("keeps the financial invariants across rates, discounts, and tax modes", () => {
    const prices = [0, 1, 99, 100, 85_000_000];
    const quantities = [0, 1, 1000, 1250, 10_000];
    const rates = [0, 500, 1200, 1800, 2800] as const;
    const discounts: Discount[] = [
      { kind: "none" },
      { kind: "percent", basisPoints: 0 },
      { kind: "percent", basisPoints: 1000 },
      { kind: "percent", basisPoints: 10_000 },
    ];
    for (const price of prices) {
      for (const quantity of quantities) {
        for (const rate of rates) {
          for (const discount of discounts) {
            for (const taxContext of [INTRA, INTER]) {
              invariants(calculateDocument({ lines: [line({ unitPricePaise: price, quantityMilli: quantity, gstRateBp: rate, discount })], taxContext }));
            }
          }
        }
      }
    }
  });

  it("calculates a few hundred lines without leaving the process", () => {
    const lines = Array.from({ length: 400 }, () => line({ unitPricePaise: 1000, gstRateBp: 1800 }));
    const result = document(lines);
    expect(result.lines).toHaveLength(400);
    expect(result.taxablePaise).toBe(400_000);
    invariants(result);
  });

  it("refuses a product that overflows a safe integer", () => {
    expect(() => document([line({ unitPricePaise: Number.MAX_SAFE_INTEGER, quantityMilli: 2000 })])).toThrow(
      expect.objectContaining({ code: "ROUNDING_ERROR" }),
    );
  });
});
