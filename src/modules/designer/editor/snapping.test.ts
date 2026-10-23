import { describe, expect, it } from "vitest";
import { CLASSIC_DESIGN, type Design, type DesignElement } from "../domain/design";
import { gapsFor, snapContext, snapMove } from "./snapping";

function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing value");
  return value;
}

const box = (id: string, x: number, y: number, w: number, h: number): DesignElement => ({
  id,
  type: "rectangle",
  name: id,
  xMm: x,
  yMm: y,
  wMm: w,
  hMm: h,
  anchor: "top",
});

const design = (elements: DesignElement[]): Design => ({ ...CLASSIC_DESIGN, base: "free", firstPage: { elements } });

describe("smart snapping", () => {
  it("snaps the centre to the page centre and draws the guide", () => {
    const ctx = snapContext(design([]), new Set());
    const r = snapMove({ x: 94, y: 100, w: 20, h: 10 }, ctx, 2);
    expect(r.dx).toBeCloseTo(1);
    expect(r.guides).toContainEqual({ axis: "x", at: 105, from: 0, to: 297 });
  });

  it("snaps edges to the margins", () => {
    const ctx = snapContext(design([]), new Set());
    const r = snapMove({ x: 14.2, y: 11, w: 30, h: 10 }, ctx, 2);
    expect(r.dx).toBeCloseTo(-1.2);
    expect(r.dy).toBeCloseTo(1);
  });

  it("snaps to other elements' edges and centres, not to itself, and only within the threshold", () => {
    const d = design([box("a", 50, 50, 40, 20), box("me", 0, 0, 10, 10)]);
    const ctx = snapContext(d, new Set(["me"]));
    // My left edge to a's right edge (90).
    expect(snapMove({ x: 91, y: 120, w: 10, h: 10 }, ctx, 2).dx).toBeCloseTo(-1);
    // My centre to a's centre (70).
    expect(snapMove({ x: 64.5, y: 120, w: 10, h: 10 }, ctx, 2).dx).toBeCloseTo(0.5);
    // Too far from any line: no snap.
    expect(snapMove({ x: 120, y: 120, w: 10, h: 10 }, ctx, 0.5).dx).toBe(0);
  });

  it("prefers the nearest candidate", () => {
    const d = design([box("a", 50, 50, 40, 20)]);
    const ctx = snapContext(d, new Set());
    const r = snapMove({ x: 89.7, y: 120, w: 10, h: 10 }, ctx, 3);
    expect(r.dx).toBeCloseTo(0.3);
  });

  it("snaps to equal gaps between neighbours and shows both gaps", () => {
    const d = design([box("l", 30, 100, 20, 10), box("r", 130, 100, 20, 10)]);
    const ctx = snapContext(d, new Set());
    // Equal gaps: (50 + 130 - 20) / 2 = 80.
    const r = snapMove({ x: 78.6, y: 100.3, w: 20, h: 10 }, { ...ctx, xs: [], ys: [] }, 2);
    expect(r.dx).toBeCloseTo(1.4);
    const gaps = r.gaps.filter((g) => g.axis === "x");
    expect(gaps).toHaveLength(2);
    expect(need(gaps[0]).to - need(gaps[0]).from).toBeCloseTo(need(gaps[1]).to - need(gaps[1]).from);
  });

  it("repeats a neighbour's own gap", () => {
    const d = design([box("a", 10, 100, 20, 10), box("b", 40, 100, 20, 10)]);
    const ctx = snapContext(d, new Set());
    // a→b gap is 10; me after b at 60 + 10 = 70.
    const r = snapMove({ x: 71, y: 100, w: 20, h: 10 }, { ...ctx, xs: [], ys: [] }, 2);
    expect(r.dx).toBeCloseTo(-1);
  });

  it("ignores hidden elements", () => {
    const d = design([{ ...box("a", 50, 50, 40, 20), hidden: true }]);
    expect(snapContext(d, new Set()).others).toHaveLength(0);
  });

  it("measures gaps only to neighbours that overlap across and are near", () => {
    const others = [
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 30, y: 50, w: 10, h: 10 },
      { x: 100, y: 0, w: 10, h: 10 },
    ];
    const gaps = gapsFor({ x: 20, y: 0, w: 10, h: 10 }, others);
    expect(gaps.filter((g) => g.axis === "x")).toEqual([{ axis: "x", from: 10, to: 20, at: 5 }]);
    expect(gaps.filter((g) => g.axis === "y")).toEqual([]);
  });
});
