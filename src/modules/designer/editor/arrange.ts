import { CLASSIC_DESIGN, PAGE_WIDTH_MM, type Design, type DesignElement } from "../domain/design";
import { newId } from "./elements";
import { round, type Rect } from "./geometry";

export type AlignEdge = "left" | "center" | "right" | "top" | "middle" | "bottom";
export type DistributeAxis = "x" | "y";
export type StackOrder = "front" | "back" | "forward" | "backward";

/** Six header arrangements. `classic` is today's logo and company positions. */
export const HEADER_LAYOUTS = ["classic", "logoLeft", "centred", "logosSides", "stacked", "compact"] as const;
export type HeaderLayout = (typeof HEADER_LAYOUTS)[number];

const box = (x: number, y: number, w: number, h: number) => ({ xMm: round(x), yMm: round(y), wMm: round(w), hMm: round(h) });

const LAYOUT_BOXES: Record<Exclude<HeaderLayout, "classic">, { logoEnglish: ReturnType<typeof box>; logoMarathi: ReturnType<typeof box>; companyInfo: ReturnType<typeof box> }> = {
  logoLeft: { logoEnglish: box(13, 12, 55, 22), logoMarathi: box(13, 36, 55, 16), companyInfo: box(72, 12, 125, 40) },
  centred: { logoEnglish: box(70, 12, 70, 16), logoMarathi: box(70, 30, 70, 16), companyInfo: box(40, 48, 130, 22) },
  logosSides: { logoEnglish: box(13, 12, 42, 22), logoMarathi: box(155, 12, 42, 22), companyInfo: box(60, 12, 90, 28) },
  stacked: { logoEnglish: box(13, 12, 184, 16), logoMarathi: box(13, 30, 184, 16), companyInfo: box(13, 48, 184, 20) },
  compact: { logoEnglish: box(13, 12, 40, 14), logoMarathi: box(56, 12, 40, 14), companyInfo: box(100, 12, 97, 14) },
};

function place(e: DesignElement, next: { xMm: number; yMm: number; wMm: number; hMm: number }): DesignElement {
  return { ...e, ...next };
}

/**
 * Moves the English logo, Marathi logo and company information into one arrangement and sizes the
 * header band to cover them. The band's bottom is what the flow rule treats as the header zone.
 */
export function applyHeaderLayout(design: Design, layout: HeaderLayout): Design {
  const classic = new Map(CLASSIC_DESIGN.firstPage.elements.filter((e) => e.type === "logoEnglish" || e.type === "logoMarathi" || e.type === "companyInfo").map((e) => [e.type, e]));
  const boxes = layout === "classic" ? null : LAYOUT_BOXES[layout];
  let elements = design.firstPage.elements.map((e) => {
    if (e.type !== "logoEnglish" && e.type !== "logoMarathi" && e.type !== "companyInfo") return e;
    if (boxes === null) {
      const sample = classic.get(e.type);
      return sample ? place(e, { xMm: sample.xMm, yMm: sample.yMm, wMm: sample.wMm, hMm: sample.hMm }) : e;
    }
    return place(e, boxes[e.type]);
  });
  const header = elements.filter((e) => e.type === "logoEnglish" || e.type === "logoMarathi" || e.type === "companyInfo");
  if (header.length === 0) return design;
  const top = Math.min(...header.map((e) => e.yMm));
  const bottom = Math.max(...header.map((e) => e.yMm + e.hMm));
  const band = elements.find((e) => e.type === "headerBand");
  const frame = { xMm: 13, yMm: round(top), wMm: round(PAGE_WIDTH_MM - 26), hMm: round(bottom - top) };
  if (band) elements = elements.map((e) => (e === band ? { ...e, ...frame, props: { autoHeight: true } } : e));
  else if (layout !== "classic") {
    elements = [
      { id: newId("header"), type: "headerBand", name: "Header", ...frame, anchor: "top", props: { autoHeight: true } },
      ...elements,
    ];
  }
  return { ...design, base: "free", firstPage: { elements } };
}

/** Aligns boxes to the selection's bounding box. One box is left unchanged. */
export function alignBoxes(boxes: readonly Rect[], edge: AlignEdge): Rect[] {
  if (boxes.length < 2) return [...boxes];
  const left = Math.min(...boxes.map((b) => b.x));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const top = Math.min(...boxes.map((b) => b.y));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  return boxes.map((b) => {
    if (edge === "left") return { ...b, x: left };
    if (edge === "right") return { ...b, x: right - b.w };
    if (edge === "center") return { ...b, x: (left + right) / 2 - b.w / 2 };
    if (edge === "top") return { ...b, y: top };
    if (edge === "bottom") return { ...b, y: bottom - b.h };
    return { ...b, y: (top + bottom) / 2 - b.h / 2 };
  });
}

/** Equal gaps between the boxes, in order of their position on the axis. Fewer than three stay put. */
export function distributeBoxes(boxes: readonly Rect[], axis: DistributeAxis): Rect[] {
  if (boxes.length < 3) return [...boxes];
  const order = boxes.map((b, i) => ({ b, i })).sort((a, c) => (axis === "x" ? a.b.x - c.b.x : a.b.y - c.b.y));
  const first = order[0];
  const last = order[order.length - 1];
  if (!first || !last) return [...boxes];
  const span = axis === "x" ? last.b.x + last.b.w - first.b.x : last.b.y + last.b.h - first.b.y;
  const used = order.reduce((sum, item) => sum + (axis === "x" ? item.b.w : item.b.h), 0);
  const gap = (span - used) / (boxes.length - 1);
  let cursor = axis === "x" ? first.b.x : first.b.y;
  const next = [...boxes];
  for (const item of order) {
    const size = axis === "x" ? item.b.w : item.b.h;
    next[item.i] = axis === "x" ? { ...item.b, x: cursor } : { ...item.b, y: cursor };
    cursor += size + gap;
  }
  return next;
}

/** Moves `ids` within the painted order. Later elements paint on top. */
export function restack(elements: readonly DesignElement[], ids: ReadonlySet<string>, order: StackOrder): DesignElement[] {
  const picked = elements.filter((e) => ids.has(e.id));
  if (picked.length === 0) return [...elements];
  const rest = elements.filter((e) => !ids.has(e.id));
  if (order === "front") return [...rest, ...picked];
  if (order === "back") return [...picked, ...rest];
  const indexes = elements.flatMap((e, i) => (ids.has(e.id) ? [i] : []));
  const edge = order === "forward" ? Math.max(...indexes) : Math.min(...indexes);
  const swapWith = order === "forward" ? edge + 1 : edge - 1;
  const other = elements[swapWith];
  const current = elements[edge];
  if (!other || !current || ids.has(other.id)) return [...elements];
  return elements.map((e, i) => (i === edge ? other : i === swapWith ? current : e));
}
