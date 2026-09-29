import { describe, expect, it } from "vitest";
import { emptyProductInput, productSnapshotSchema, toProductSnapshot, type Product } from "./model";
import { parsePricePaise, parseProductInput, ProductValidationError } from "./validation";

const base = emptyProductInput();

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "01ARZ3NDEKTSV4RRFFQ69G5FC0",
    name: "NC Cutter",
    description: "Synthetic cutter",
    hsnSac: "0000",
    gstRateBp: 1800,
    unit: "NOS",
    currentPricePaise: 85000000,
    aliases: ["NC Cutting Machine"],
    technicalNotes: null,
    isActive: true,
    createdAt: "2030-01-01T00:00:00.000Z",
    updatedAt: "2030-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("product validation", () => {
  it("accepts a product with only a name, and a fully filled one", () => {
    expect(parseProductInput({ ...base, name: "NC Cutter" }).pricePaise).toBeNull();
    const parsed = parseProductInput({
      ...base,
      name: "  NC   Cutter ",
      description: "Synthetic cutter",
      hsnSac: "84 862000",
      gstRate: "1800",
      unit: "NOS",
      price: "8,50,000",
      priceReason: "Initial pricing",
      aliases: ["NC Cutting Machine", "NC Cutter Machine"],
      technicalNotes: "Synthetic note",
    });
    expect(parsed.name).toBe("NC Cutter");
    expect(parsed.nameNormalized).toBe("nc cutter");
    expect(parsed.hsnSac).toBe("84862000");
    expect(parsed.gstRateBp).toBe(1800);
    expect(parsed.pricePaise).toBe(85000000);
    expect(parsed.aliases.map((alias) => alias.normalized)).toEqual(["nc cutting machine", "nc cutter machine"]);
  });

  it("rejects a missing name, a bad price, GST rate, unit and HSN/SAC", () => {
    expect(() => parseProductInput(base)).toThrow(ProductValidationError);
    expect(() => parseProductInput({ ...base, name: "NC Cutter", price: "-1" })).toThrow(ProductValidationError);
    expect(() => parseProductInput({ ...base, name: "NC Cutter", price: "10.999" })).toThrow(ProductValidationError);
    expect(() => parseProductInput({ ...base, name: "NC Cutter", gstRate: "1700" })).toThrow(ProductValidationError);
    expect(() => parseProductInput({ ...base, name: "NC Cutter", unit: "BOX" })).toThrow(ProductValidationError);
    expect(() => parseProductInput({ ...base, name: "NC Cutter", hsnSac: "84" })).toThrow(ProductValidationError);
    const zero = parsePricePaise("0");
    const blank = parsePricePaise("");
    expect(zero.ok && zero.paise).toBe(0);
    expect(blank.ok && blank.paise).toBeNull();
  });

  it("freezes a snapshot that later live edits do not share", () => {
    const live = product();
    const snapshot = toProductSnapshot(live, "2030-04-01T09:30:00.000Z");
    live.name = "Renamed";
    live.currentPricePaise = 90000000;
    expect(snapshot.name).toBe("NC Cutter");
    expect(snapshot.pricePaise).toBe(85000000);
    expect(productSnapshotSchema.parse(snapshot).schemaVersion).toBe(1);
  });
});
