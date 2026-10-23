import { describe, expect, it } from "vitest";
import { CLASSIC_DESIGN, checkDesign, contrast, referencedAssets, resolveBrandTokens, type DesignDocumentType } from "./design";

const fixtures = import.meta.glob<string>("/src-tauri/design/fixtures/**/*.json", { query: "?raw", import: "default", eager: true });
const TYPES: DesignDocumentType[] = ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"];
const named = (dir: string) => Object.entries(fixtures).filter(([path]) => path.includes(`/fixtures/${dir}/`));

describe("design mirror (shared fixtures with the Rust host)", () => {
  it("has fixtures to run", () => {
    expect(named("valid").length).toBeGreaterThanOrEqual(2);
    expect(named("invalid").length).toBeGreaterThanOrEqual(15);
  });

  it.each(named("valid"))("accepts %s for every document type", (_path, json) => {
    for (const type of TYPES) expect(checkDesign(json, type).ok).toBe(true);
  });

  it.each(named("invalid"))("rejects %s as the Rust host does", (path, json) => {
    const taxOnly = path.split("/").pop()?.startsWith("ti-") ?? false;
    for (const type of TYPES) {
      const expected = taxOnly && type !== "TAX_INVOICE";
      expect(checkDesign(json, type).ok, `${path} ${type}`).toBe(expected);
    }
  });

  it("keeps Classic structurally intact", () => {
    expect(CLASSIC_DESIGN.base).toBe("classic");
    expect(CLASSIC_DESIGN.firstPage.elements.map((e) => e.type)).toContain("hsnSummary");
  });

  it("resolves brand tokens and lists referenced images", () => {
    const sha = "a".repeat(64);
    const [first] = CLASSIC_DESIGN.firstPage.elements;
    if (!first) throw new Error("classic has elements");
    const design = resolveBrandTokens(
      { ...CLASSIC_DESIGN, firstPage: { elements: [{ ...first, style: { color: "brand.primary" }, props: { asset: sha } }] } },
      { primary: "#1f4e79" },
    );
    expect(design.firstPage.elements[0]?.style.color).toBe("#1F4E79");
    expect(referencedAssets(design)).toEqual([sha]);
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21);
  });
});
