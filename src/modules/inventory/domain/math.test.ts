import { describe, expect, it } from "vitest";
import { explodeRequirements } from "./planning";
import {
  allocateCompletionCost,
  availableQuantity,
  consumeValue,
  extendedCost,
  manufacturingShortage,
  mulMilli,
  netPurchaseNeed,
  scaledQuantity,
  suggestOrder,
} from "./math";

describe("inventory quantities and cost", () => {
  it("multiplies milli-units without floating point", () => {
    expect(mulMilli(3000, 2000)).toBe(6000);
    expect(scaledQuantity(3000, 8000, 0)).toBe(24000);
    expect(scaledQuantity(1000, 4000, 1000)).toBe(4400);
  });

  it("uses the prompt's purchase example", () => {
    const available = availableQuantity(5000, 3000);
    expect(available).toBe(2000);
    expect(manufacturingShortage(4000, available)).toBe(2000);
    expect(netPurchaseNeed(4000, 2000, available, 1000)).toBe(3000);
    expect(suggestOrder(3000, 0, 1000)).toBe(3000);
    expect(suggestOrder(2500, 0, 1000)).toBe(3000);
    expect(suggestOrder(1000, 5000, 1000)).toBe(5000);
  });

  it("does not count the same available stock twice across orders", () => {
    const uncovered = Math.max(0, 4000 - 0) + Math.max(0, 3000 - 0);
    expect(manufacturingShortage(uncovered, availableQuantity(2000, 0))).toBe(5000);
  });

  it("keeps weighted average and the last unit's remaining value", () => {
    expect(extendedCost(10000, 2500)).toBe(25000);
    expect(consumeValue(10000, 4000, 1000)).toBe(2500);
    expect(consumeValue(10001, 3000, 3000)).toBe(10001);
  });

  it("allocates partial completion cost and gives the remainder to the last machines", () => {
    expect(allocateCompletionCost(30000, 1000, 3000)).toBe(10000);
    expect(allocateCompletionCost(20000, 2000, 2000)).toBe(20000);
  });

  it("explodes a subassembly without counting both the parent and its children", () => {
    const lines = explodeRequirements("machine", 2000, (id) => {
      if (id === "machine") {
        return [
          { itemId: "panel", quantityMilli: 1000, wastageBp: 0, consumeMode: "EXPLODE" },
          { itemId: "bearing", quantityMilli: 4000, wastageBp: 0, consumeMode: "CONSUME" },
        ];
      }
      if (id === "panel") {
        return [
          { itemId: "plc", quantityMilli: 1000, wastageBp: 0, consumeMode: "CONSUME" },
          { itemId: "relay", quantityMilli: 2000, wastageBp: 0, consumeMode: "CONSUME" },
        ];
      }
      return null;
    });
    expect(lines.get("panel")).toBeUndefined();
    expect(lines.get("plc")).toBe(2000);
    expect(lines.get("relay")).toBe(4000);
    expect(lines.get("bearing")).toBe(8000);
  });

  it("rejects a circular bill of materials", () => {
    expect(() =>
      explodeRequirements("a", 1000, (id) =>
        id === "a"
          ? [{ itemId: "b", quantityMilli: 1000, wastageBp: 0, consumeMode: "EXPLODE" }]
          : [{ itemId: "a", quantityMilli: 1000, wastageBp: 0, consumeMode: "EXPLODE" }],
      ),
    ).toThrow(/cycle/);
  });
});
