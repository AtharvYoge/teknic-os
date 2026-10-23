import { PAGE_HEIGHT_MM, PAGE_WIDTH_MM, type Design } from "../domain/design";
import { elementBounds, type Rect } from "./geometry";

/**
 * Smart snapping. A moving box snaps its left/centre/right (top/middle/bottom) to the page edges
 * and centre, the margins, and the edges and centres of the other visible elements; or to an equal
 * gap between its neighbours. Each axis snaps to the nearest candidate within the threshold.
 */

/** A vertical (axis "x") or horizontal (axis "y") line one can snap to, with its extent. */
export interface SnapLine {
  at: number;
  from: number;
  to: number;
}

export interface SnapContext {
  xs: SnapLine[];
  ys: SnapLine[];
  others: Rect[];
}

/** A drawn alignment guide: axis "x" is a vertical line at x = `at` from y `from` to `to`. */
export interface Guide {
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
}

/** A spacing indicator: axis "x" measures a horizontal gap from x `from` to `to` at y `at`. */
export interface Gap {
  axis: "x" | "y";
  from: number;
  to: number;
  at: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: Guide[];
  gaps: Gap[];
}

const EPS = 0.01;
/** Spacing indicators are drawn for neighbours at most this far away. */
const GAP_RANGE_MM = 40;

export function snapContext(design: Design, exclude: ReadonlySet<string>): SnapContext {
  const m = design.page.marginsMm;
  const [W, H] = [PAGE_WIDTH_MM, PAGE_HEIGHT_MM];
  const xs: SnapLine[] = [0, W / 2, W, m.left, W - m.right].map((at) => ({ at, from: 0, to: H }));
  const ys: SnapLine[] = [0, H / 2, H, m.top, H - m.bottom].map((at) => ({ at, from: 0, to: W }));
  const others: Rect[] = [];
  for (const e of design.firstPage.elements) {
    if (exclude.has(e.id) || e.hidden) continue;
    const r = elementBounds(e);
    others.push(r);
    for (const at of [r.x, r.x + r.w / 2, r.x + r.w]) xs.push({ at, from: r.y, to: r.y + r.h });
    for (const at of [r.y, r.y + r.h / 2, r.y + r.h]) ys.push({ at, from: r.x, to: r.x + r.w });
  }
  return { xs, ys, others };
}

/** The smallest correction that puts one of `values` on one of `lines`, within `threshold`. */
export function snapAxis(values: readonly number[], lines: readonly SnapLine[], threshold: number): number | null {
  let best: number | null = null;
  for (const line of lines) {
    for (const v of values) {
      const d = line.at - v;
      if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
  }
  return best;
}

type Axis = "x" | "y";
const lo = (r: Rect, a: Axis) => (a === "x" ? r.x : r.y);
const size = (r: Rect, a: Axis) => (a === "x" ? r.w : r.h);
const hi = (r: Rect, a: Axis) => lo(r, a) + size(r, a);
const cross = (a: Axis): Axis => (a === "x" ? "y" : "x");
const overlapsAcross = (r: Rect, box: Rect, a: Axis) => lo(r, cross(a)) < hi(box, cross(a)) && lo(box, cross(a)) < hi(r, cross(a));

/** Nearest neighbours before and after the box along `a`, among boxes that overlap it across. */
function neighbours(box: Rect, others: readonly Rect[], a: Axis, slack: number): { before: Rect | null; after: Rect | null } {
  let before: Rect | null = null;
  let after: Rect | null = null;
  for (const r of others) {
    if (!overlapsAcross(r, box, a)) continue;
    if (hi(r, a) <= lo(box, a) + slack && (!before || hi(r, a) > hi(before, a))) before = r;
    if (lo(r, a) >= hi(box, a) - slack && (!after || lo(r, a) < lo(after, a))) after = r;
  }
  return { before, after };
}

/** Corrections that make the gaps on both sides equal, or repeat a neighbour's own gap. */
function gapCandidates(box: Rect, others: readonly Rect[], a: Axis, threshold: number): number[] {
  const { before, after } = neighbours(box, others, a, threshold);
  const out: number[] = [];
  if (before && after) out.push((hi(before, a) + lo(after, a) - size(box, a)) / 2 - lo(box, a));
  if (before) {
    const outer = neighbours(before, others.filter((r) => r !== before), a, 0).before;
    if (outer && overlapsAcross(outer, box, a)) out.push(hi(before, a) + (lo(before, a) - hi(outer, a)) - lo(box, a));
  }
  if (after) {
    const outer = neighbours(after, others.filter((r) => r !== after), a, 0).after;
    if (outer && overlapsAcross(outer, box, a)) out.push(lo(after, a) - (lo(outer, a) - hi(after, a)) - hi(box, a));
  }
  return out;
}

function axisSnap(box: Rect, ctx: SnapContext, a: Axis, threshold: number): number {
  const values = [lo(box, a), lo(box, a) + size(box, a) / 2, hi(box, a)];
  let best = snapAxis(values, a === "x" ? ctx.xs : ctx.ys, threshold);
  for (const d of gapCandidates(box, ctx.others, a, threshold)) {
    if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best) - EPS)) best = d;
  }
  return best ?? 0;
}

/** Guides for every snap line the box now touches. */
export function guidesFor(box: Rect, ctx: SnapContext): Guide[] {
  const out: Guide[] = [];
  const seen = new Set<string>();
  for (const a of ["x", "y"] as const) {
    const values = [lo(box, a), lo(box, a) + size(box, a) / 2, hi(box, a)];
    for (const line of a === "x" ? ctx.xs : ctx.ys) {
      if (!values.some((v) => Math.abs(v - line.at) < EPS)) continue;
      const g: Guide = {
        axis: a,
        at: line.at,
        from: Math.min(line.from, lo(box, cross(a))),
        to: Math.max(line.to, hi(box, cross(a))),
      };
      const key = `${a}:${g.at.toFixed(2)}`;
      const prev = out.find((o) => `${o.axis}:${o.at.toFixed(2)}` === key);
      if (prev) {
        prev.from = Math.min(prev.from, g.from);
        prev.to = Math.max(prev.to, g.to);
      } else if (!seen.has(key)) {
        seen.add(key);
        out.push(g);
      }
    }
  }
  return out;
}

/** Distances to the nearest neighbour on each side, for the spacing indicators. */
export function gapsFor(box: Rect, others: readonly Rect[]): Gap[] {
  const out: Gap[] = [];
  for (const a of ["x", "y"] as const) {
    const { before, after } = neighbours(box, others, a, 0);
    const mid = (r: Rect) => (Math.max(lo(r, cross(a)), lo(box, cross(a))) + Math.min(hi(r, cross(a)), hi(box, cross(a)))) / 2;
    if (before && lo(box, a) - hi(before, a) <= GAP_RANGE_MM) out.push({ axis: a, from: hi(before, a), to: lo(box, a), at: mid(before) });
    if (after && lo(after, a) - hi(box, a) <= GAP_RANGE_MM) out.push({ axis: a, from: hi(box, a), to: lo(after, a), at: mid(after) });
  }
  return out;
}

/** Snaps a moving box. `threshold` is in mm (the UI passes a few screen pixels' worth). */
export function snapMove(box: Rect, ctx: SnapContext, threshold: number): SnapResult {
  const dx = axisSnap(box, ctx, "x", threshold);
  const dy = axisSnap(box, ctx, "y", threshold);
  const snapped = { ...box, x: box.x + dx, y: box.y + dy };
  return { dx, dy, guides: guidesFor(snapped, ctx), gaps: gapsFor(snapped, ctx.others) };
}
