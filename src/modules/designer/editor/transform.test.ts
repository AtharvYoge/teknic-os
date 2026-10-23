import { describe, expect, it } from "vitest";
import { centre, rotate } from "./geometry";
import { HANDLES, resizeGroup, resizeRect, rotationFor } from "./transform";

const start = { x: 10, y: 10, w: 40, h: 20 };

describe("resize", () => {
  it("moves only the dragged edges for each of the eight handles", () => {
    const at = { x: 60, y: 40 };
    const expected: Record<(typeof HANDLES)[number], { x: number; y: number; w: number; h: number }> = {
      se: { x: 10, y: 10, w: 50, h: 30 },
      e: { x: 10, y: 10, w: 50, h: 20 },
      s: { x: 10, y: 10, w: 40, h: 30 },
      n: { x: 10, y: 29, w: 40, h: 1 },
      w: { x: 49, y: 10, w: 1, h: 20 },
      nw: { x: 49, y: 29, w: 1, h: 1 },
      ne: { x: 10, y: 29, w: 50, h: 1 },
      sw: { x: 49, y: 10, w: 1, h: 30 },
    };
    for (const handle of HANDLES) {
      const r = resizeRect(start, 0, handle, at, { keepAspect: false });
      expect([handle, r.x, r.y, r.w, r.h].map((v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v))).toEqual([
        handle,
        expected[handle].x,
        expected[handle].y,
        expected[handle].w,
        expected[handle].h,
      ]);
    }
  });

  it("keeps the aspect with Shift on corners and edges", () => {
    const corner = resizeRect(start, 0, "se", { x: 90, y: 35 }, { keepAspect: true });
    expect(corner.w / corner.h).toBeCloseTo(2);
    expect(corner.w).toBeCloseTo(80);
    expect([corner.x, corner.y]).toEqual([10, 10]);
    const edge = resizeRect(start, 0, "e", { x: 70, y: 0 }, { keepAspect: true });
    expect(edge.w).toBeCloseTo(60);
    expect(edge.h).toBeCloseTo(30);
    expect(centre(edge).y).toBeCloseTo(centre(start).y);
  });

  it("keeps the opposite corner fixed on a rotated box", () => {
    const deg = 30;
    const c0 = centre(start);
    const fixed = rotate({ x: start.x, y: start.y }, c0, deg);
    const pointer = rotate({ x: 70, y: 45 }, c0, deg);
    const r = resizeRect(start, deg, "se", pointer, { keepAspect: false });
    const after = rotate({ x: r.x, y: r.y }, centre(r), deg);
    expect(after.x).toBeCloseTo(fixed.x);
    expect(after.y).toBeCloseTo(fixed.y);
  });

  it("never flips or shrinks below the minimum; thin elements may be 0.1 mm", () => {
    const r = resizeRect(start, 0, "se", { x: -100, y: -100 }, { keepAspect: false });
    expect([r.x, r.y, r.w, r.h]).toEqual([10, 10, 1, 1]);
    const line = resizeRect({ x: 0, y: 0, w: 50, h: 0.3 }, 0, "s", { x: 0, y: -5 }, { keepAspect: false, thin: true });
    expect(line.h).toBeCloseTo(0.1);
  });

  it("scales every member of a group with its box", () => {
    const out = resizeGroup({ x: 0, y: 0, w: 100, h: 50 }, { a: { x: 0, y: 0, w: 50, h: 50 }, b: { x: 50, y: 0, w: 50, h: 25 } }, "e", { x: 200, y: 0 }, false);
    expect(out["a"]).toEqual({ x: 0, y: 0, w: 100, h: 50 });
    expect(out["b"]).toEqual({ x: 100, y: 0, w: 100, h: 25 });
  });
});

describe("rotation", () => {
  const box = { x: 0, y: 0, w: 20, h: 20 };
  it("follows the pointer around the centre", () => {
    expect(rotationFor(box, { x: 10, y: -10 }, false)).toBe(0);
    expect(rotationFor(box, { x: 30, y: 10 }, false)).toBe(90);
    expect(rotationFor(box, { x: 10 + Math.sin(0.5), y: 10 - Math.cos(0.5) }, false)).toBeCloseTo((0.5 * 180) / Math.PI, 0);
  });
  it("steps by 15 degrees with Shift and snaps near right angles", () => {
    const at = (deg: number) => {
      const rad = (deg * Math.PI) / 180;
      return { x: 10 + 10 * Math.sin(rad), y: 10 - 10 * Math.cos(rad) };
    };
    expect(rotationFor(box, at(37), true)).toBe(30);
    expect(rotationFor(box, at(88), false)).toBe(90);
    expect(rotationFor(box, at(80), false)).toBe(80);
  });
});
