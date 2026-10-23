import { MIN_SIZE_MM, MIN_THIN_MM, centre, normaliseAngle, rotate, type Point, type Rect } from "./geometry";

/** The eight resize handles, by compass direction. */
export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type Handle = (typeof HANDLES)[number];

/** -1, 0 or 1 per axis: which edges the handle moves. */
export function handleVector(h: Handle): { hx: -1 | 0 | 1; hy: -1 | 0 | 1 } {
  const hx = h.includes("w") ? -1 : h.includes("e") ? 1 : 0;
  const hy = h.includes("n") ? -1 : h.includes("s") ? 1 : 0;
  return { hx, hy };
}

export interface ResizeOptions {
  keepAspect: boolean;
  /** Lines and dividers may be thinner than other elements. */
  thin?: boolean;
}

/**
 * The box after dragging `handle` to `pointer`, for a box rotated by `degrees` about its centre.
 * The opposite edge or corner stays where it is on the page; sizes never go below the minimum
 * (the box does not flip). With `keepAspect` the proportions stay; an edge handle then grows the
 * other side evenly about the centre line.
 */
export function resizeRect(start: Rect, degrees: number, handle: Handle, pointer: Point, options: ResizeOptions): Rect {
  const { hx, hy } = handleVector(handle);
  const c0 = centre(start);
  const local = rotate(pointer, c0, -degrees);
  const [px, py] = [local.x - c0.x, local.y - c0.y];
  const [ax, ay] = [(-hx * start.w) / 2, (-hy * start.h) / 2];
  const minW = MIN_SIZE_MM;
  const minH = options.thin ? MIN_THIN_MM : MIN_SIZE_MM;
  let w = hx ? Math.max(minW, hx * (px - ax)) : start.w;
  let h = hy ? Math.max(minH, hy * (py - ay)) : start.h;
  if (options.keepAspect && start.w > 0 && start.h > 0) {
    const ratio = start.w / start.h;
    if (hx && hy) {
      const s = Math.max(w / start.w, h / start.h);
      [w, h] = [start.w * s, start.h * s];
    } else if (hx) h = w / ratio;
    else if (hy) w = h * ratio;
    if (w < minW || h < minH) {
      const s = Math.max(minW / w, minH / h);
      [w, h] = [w * s, h * s];
    }
  }
  const cx = hx ? ax + (hx * w) / 2 : 0;
  const cy = hy ? ay + (hy * h) / 2 : 0;
  const c = rotate({ x: c0.x + cx, y: c0.y + cy }, c0, degrees);
  return { x: c.x - w / 2, y: c.y - h / 2, w, h };
}

/** Scales every box of a multiple selection with the selection's bounding box. */
export function resizeGroup(box: Rect, rects: Readonly<Record<string, Rect>>, handle: Handle, pointer: Point, keepAspect: boolean): Record<string, Rect> {
  const next = resizeRect(box, 0, handle, pointer, { keepAspect });
  const sx = box.w > 0 ? next.w / box.w : 1;
  const sy = box.h > 0 ? next.h / box.h : 1;
  const out: Record<string, Rect> = {};
  for (const [id, r] of Object.entries(rects)) {
    out[id] = {
      x: next.x + (r.x - box.x) * sx,
      y: next.y + (r.y - box.y) * sy,
      w: Math.max(MIN_THIN_MM, r.w * sx),
      h: Math.max(MIN_THIN_MM, r.h * sy),
    };
  }
  return out;
}

export const ROTATION_STEP_DEG = 15;
/** Without Shift, angles this close to a right angle snap to it. */
export const RIGHT_ANGLE_SNAP_DEG = 3;

/** Rotation for a handle dragged to `pointer` (the handle sits above the top edge). */
export function rotationFor(box: Rect, pointer: Point, stepped: boolean): number {
  const c = centre(box);
  const raw = (Math.atan2(pointer.y - c.y, pointer.x - c.x) * 180) / Math.PI + 90;
  let deg = normaliseAngle(raw);
  if (stepped) deg = Math.round(deg / ROTATION_STEP_DEG) * ROTATION_STEP_DEG;
  else {
    const right = Math.round(deg / 90) * 90;
    if (Math.abs(deg - right) <= RIGHT_ANGLE_SNAP_DEG) deg = right;
  }
  return normaliseAngle(Math.round(deg * 10) / 10);
}
