import { PAGE_HEIGHT_MM, PAGE_WIDTH_MM, type DesignElement } from "../domain/design";

/** Millimetres on the page, origin top-left. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** CSS pixels per millimetre at 100 % zoom (96 dpi). */
export const PX_PER_MM = 96 / 25.4;
/** Points per millimetre (font sizes are in points). */
export const PT_PER_MM = 72 / 25.4;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const MIN_SIZE_MM = 1;
/** Lines and dividers may be as thin as this. */
export const MIN_THIN_MM = 0.1;

export const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

export const rectOf = (e: Pick<DesignElement, "xMm" | "yMm" | "wMm" | "hMm">): Rect => ({ x: e.xMm, y: e.yMm, w: e.wMm, h: e.hMm });

export const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Rounds to 0.01 mm so stored designs do not collect float noise. */
export const round = (value: number): number => Math.round(value * 100) / 100;

export function rotate(p: Point, about: Point, degrees: number): Point {
  const rad = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
  const [dx, dy] = [p.x - about.x, p.y - about.y];
  return { x: about.x + dx * cos - dy * sin, y: about.y + dx * sin + dy * cos };
}

/** The corners of a rectangle rotated about its centre, clockwise from top-left. */
export function corners(r: Rect, degrees = 0): Point[] {
  const c = centre(r);
  const raw = [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
  return degrees === 0 ? raw : raw.map((p) => rotate(p, c, degrees));
}

/** Axis-aligned box around the rectangle as drawn (after rotation). */
export function boundsOf(r: Rect, degrees = 0): Rect {
  if (degrees === 0) return r;
  const pts = corners(r, degrees);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export const elementBounds = (e: DesignElement): Rect => boundsOf(rectOf(e), e.rotationDeg ?? 0);

export function union(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const contains = (r: Rect, p: Point): boolean => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

/** Is the point inside the element as drawn (rotation included)? */
export function hits(e: DesignElement, p: Point): boolean {
  const r = rectOf(e);
  const local = rotate(p, centre(r), -(e.rotationDeg ?? 0));
  return contains(r, local);
}

/** Rectangle from two corner points in any order. */
export function spanning(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** Keeps the unrotated box on the page, as the Rust validator clamps it. Size first, then place. */
export function clampToPage(r: Rect, thin = false): Rect {
  const w = Math.min(PAGE_WIDTH_MM, Math.max(MIN_SIZE_MM, r.w));
  const h = Math.min(PAGE_HEIGHT_MM, Math.max(thin ? MIN_THIN_MM : MIN_SIZE_MM, r.h));
  return {
    x: Math.min(PAGE_WIDTH_MM - w, Math.max(0, r.x)),
    y: Math.min(PAGE_HEIGHT_MM - h, Math.max(0, r.y)),
    w,
    h,
  };
}

/** The largest move (dx, dy) not above the requested one that keeps every box on the page. */
export function clampDelta(boxes: readonly Rect[], dx: number, dy: number): Point {
  let [lo, hi, top, bottom] = [-Infinity, Infinity, -Infinity, Infinity];
  for (const r of boxes) {
    lo = Math.max(lo, -r.x);
    hi = Math.min(hi, PAGE_WIDTH_MM - (r.x + r.w));
    top = Math.max(top, -r.y);
    bottom = Math.min(bottom, PAGE_HEIGHT_MM - (r.y + r.h));
  }
  return { x: Math.min(hi, Math.max(lo, dx)), y: Math.min(bottom, Math.max(top, dy)) };
}

/** Angle in degrees normalised to (-180, 180]. */
export function normaliseAngle(degrees: number): number {
  let r = degrees % 360;
  if (r > 180) r -= 360;
  else if (r <= -180) r += 360;
  return Object.is(r, -0) ? 0 : r;
}
