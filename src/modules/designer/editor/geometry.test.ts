import { describe, expect, it } from "vitest";
import { boundsOf, clampDelta, clampToPage, clampZoom, hits, normaliseAngle, spanning, union } from "./geometry";
import { CLASSIC_DESIGN } from "../domain/design";

function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing value");
  return value;
}

describe("geometry", () => {
  it("bounds a rotated box", () => {
    const b = boundsOf({ x: 0, y: 0, w: 20, h: 10 }, 90);
    expect(b.x).toBeCloseTo(5);
    expect(b.y).toBeCloseTo(-5);
    expect(b.w).toBeCloseTo(10);
    expect(b.h).toBeCloseTo(20);
    expect(boundsOf({ x: 1, y: 2, w: 3, h: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 });
  });

  it("hit-tests in the element's own rotation", () => {
    const e = { ...need(CLASSIC_DESIGN.firstPage.elements[0]), xMm: 0, yMm: 0, wMm: 40, hMm: 4, rotationDeg: 90 };
    expect(hits(e, { x: 20, y: 2 })).toBe(true);
    expect(hits(e, { x: 2, y: 2 })).toBe(false);
    expect(hits(e, { x: 20, y: -15 })).toBe(true);
  });

  it("keeps boxes on the A4 page and clamps moves", () => {
    expect(clampToPage({ x: -5, y: 290, w: 300, h: 20 })).toEqual({ x: 0, y: 277, w: 210, h: 20 });
    expect(clampToPage({ x: 0, y: 0, w: 10, h: 0.01 }, true).h).toBe(0.1);
    expect(clampToPage({ x: 0, y: 0, w: 10, h: 0.01 }).h).toBe(1);
    expect(clampDelta([{ x: 5, y: 5, w: 10, h: 10 }, { x: 180, y: 5, w: 20, h: 10 }], 50, -50)).toEqual({ x: 10, y: -5 });
  });

  it("unions, spans and normalises", () => {
    expect(union([])).toBeNull();
    expect(union([{ x: 0, y: 0, w: 1, h: 1 }, { x: 5, y: 5, w: 1, h: 2 }])).toEqual({ x: 0, y: 0, w: 6, h: 7 });
    expect(spanning({ x: 5, y: 1 }, { x: 1, y: 4 })).toEqual({ x: 1, y: 1, w: 4, h: 3 });
    expect(normaliseAngle(270)).toBe(-90);
    expect(normaliseAngle(-180)).toBe(180);
    expect(clampZoom(10)).toBe(4);
    expect(clampZoom(0.1)).toBe(0.25);
  });
});
