import { createUlid } from "@/core/ids";
import type { DesignElement } from "../domain/design";
import { clampToPage, type Point } from "./geometry";

/** Design elements the canvas can add directly. Data blocks come from the library (Phase 3). */
export const ADDABLE = ["text", "rectangle", "line"] as const;
export type Addable = (typeof ADDABLE)[number];

export const newId = (type: string): string => `${type}-${createUlid().toLowerCase()}`;

const SIZES: Record<Addable | "image", { w: number; h: number }> = {
  text: { w: 60, h: 10 },
  rectangle: { w: 40, h: 20 },
  line: { w: 60, h: 0.3 },
  image: { w: 60, h: 40 },
};

export const isThin = (e: Pick<DesignElement, "type">): boolean => e.type === "line" || e.type === "divider";

/** A new element centred on `at`. `name` and `text` come from the UI, in its language. */
export function createElement(type: Addable, at: Point, name: string, text = ""): DesignElement {
  const size = SIZES[type];
  const r = clampToPage({ x: at.x - size.w / 2, y: at.y - size.h / 2, w: size.w, h: size.h }, type === "line");
  const base = { id: newId(type), type, name, xMm: r.x, yMm: r.y, wMm: r.w, hMm: r.h, anchor: "top" as const, rotationDeg: 0 };
  switch (type) {
    case "text":
      return { ...base, style: { fontSize: 10 }, props: { content: { paragraphs: [{ runs: [{ text }] }] } } };
    case "rectangle":
      return { ...base, props: { stroke: { widthPt: 0.8, color: "#000000", style: "solid" } } };
    case "line":
      return { ...base, props: { stroke: { widthPt: 0.8, color: "#000000", style: "solid" } } };
  }
}
