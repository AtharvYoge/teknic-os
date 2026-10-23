import { PLACEHOLDERS, type Design, type DesignElement } from "../domain/design";
import { contentOf } from "../editor/rich-text";

export interface LayoutIssue {
  code: "textOverflow" | "unknownPlaceholder";
  element: string;
  detail?: string;
}

const PT_TO_MM = 25.4 / 72;

function richOf(element: DesignElement) {
  const direct = contentOf(element.props);
  if (direct) return [direct];
  const props = element.props;
  if (!props || typeof props !== "object") return [];
  return [contentOf({ content: "heading" in props ? props.heading : undefined }), contentOf({ content: "caption" in props ? props.caption : undefined })].flatMap((item) => item ?? []);
}

function shrinks(element: DesignElement): boolean {
  const props = element.props;
  return Boolean(props && typeof props === "object" && "fit" in props && props.fit && typeof props.fit === "object" && "mode" in props.fit && props.fit.mode === "shrink");
}

/** Advisory layout checks. A Classic design has no user text to overflow and no custom placeholders. */
export function layoutIssues(design: Design | null): LayoutIssue[] {
  if (!design || design.base === "classic") return [];
  const issues: LayoutIssue[] = [];
  for (const element of [...design.firstPage.elements, ...design.continuation.elements]) {
    if (element.hidden) continue;
    for (const text of richOf(element)) {
      for (const run of text.paragraphs.flatMap((paragraph) => paragraph.runs)) {
        if (run.placeholder !== undefined && !PLACEHOLDERS.includes(run.placeholder)) {
          issues.push({ code: "unknownPlaceholder", element: element.id, detail: run.placeholder });
        }
      }
      if (element.type !== "text" || shrinks(element)) continue;
      const chars = text.paragraphs.reduce((sum, paragraph) => sum + paragraph.runs.reduce((n, run) => n + Array.from(run.text ?? "x").length, 0), 0);
      const font = element.style?.fontSize ?? 10;
      const charMm = font * 0.5 * PT_TO_MM;
      const lines = Math.ceil((chars * charMm) / Math.max(element.wMm, 1));
      if (lines * font * PT_TO_MM * 1.4 > element.hMm + 0.5) issues.push({ code: "textOverflow", element: element.id });
    }
  }
  return issues;
}
