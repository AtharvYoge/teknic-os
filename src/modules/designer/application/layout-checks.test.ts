import { describe, expect, it } from "vitest";
import { CLASSIC_DESIGN, checkDesign, type Design } from "../domain/design";
import { layoutIssues } from "./layout-checks";
import { builtInTemplate } from "./templates";

describe("layout checks and built-in templates", () => {
  it("ignores Classic and reports an unknown placeholder and an overflowing text box", () => {
    expect(layoutIssues(CLASSIC_DESIGN)).toEqual([]);
    const design: Design = {
      ...CLASSIC_DESIGN,
      base: "free",
      firstPage: {
        elements: [
          ...CLASSIC_DESIGN.firstPage.elements,
          {
            id: "note",
            type: "text",
            name: "Note",
            xMm: 20,
            yMm: 250,
            wMm: 30,
            hMm: 5,
            anchor: "top",
            style: { fontSize: 12 },
            props: { content: { paragraphs: [{ runs: [{ text: "This sentence is far too long for a tiny box" }, { placeholder: "not.a.field" }] }] } },
          },
        ],
      },
    };
    expect(layoutIssues(design).map((issue) => issue.code).sort()).toEqual(["textOverflow", "unknownPlaceholder"]);
  });

  it("builds four templates the host will accept", () => {
    for (const id of ["classic", "modern", "minimal", "spiral"] as const) {
      expect(checkDesign(JSON.stringify(builtInTemplate(id)), "TAX_INVOICE").ok).toBe(true);
    }
    expect(builtInTemplate("classic").base).toBe("classic");
    expect(builtInTemplate("modern").base).toBe("free");
  });
});
