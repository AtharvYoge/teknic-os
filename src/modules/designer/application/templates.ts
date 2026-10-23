import { CLASSIC_DESIGN, type Design } from "../domain/design";
import { applyHeaderLayout } from "../editor/arrange";

export const BUILT_IN_TEMPLATES = ["classic", "modern", "minimal", "spiral"] as const;
export type BuiltInTemplate = (typeof BUILT_IN_TEMPLATES)[number];

/** A starting design. Classic is today's template, so documents with it print unchanged. */
export function builtInTemplate(id: BuiltInTemplate): Design {
  if (id === "classic") return CLASSIC_DESIGN;
  const branded = (primary: string, layout: "logosSides" | "stacked" | "compact"): Design => {
    const laid = applyHeaderLayout({ ...CLASSIC_DESIGN, brand: { primary, text: "#1A1A1A" } }, layout);
    return laid;
  };
  if (id === "modern") return branded("#1F4E79", "logosSides");
  if (id === "minimal") return branded("#333333", "compact");
  return branded("#0F5132", "stacked");
}
