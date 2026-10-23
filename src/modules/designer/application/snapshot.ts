import type { SqlExecutor } from "@/core/database";
import { loadBrandColours, loadDesignJson } from "../data/design-repository";
import { resolveBrandTokens, type DesignDocumentType, type DesignLayout } from "../domain/design";

/**
 * What finalize seals with the version: the design in force for the type and layout, with the
 * brand kit merged in (the design's own brand colours win) and every brand token replaced by its
 * colour, so later edits to the design or the kit never change an issued document. Null when no
 * design was saved: the version prints with today's Classic template. The design is not judged
 * here; the Rust host validates it on every render and prints Classic if it is refused.
 */
export async function captureDesignSnapshot(db: SqlExecutor, type: DesignDocumentType, layout: DesignLayout): Promise<string | null> {
  const json = await loadDesignJson(db, type, layout);
  if (json === null) return null;
  let design: unknown;
  try {
    design = JSON.parse(json);
  } catch {
    return null;
  }
  if (!design || typeof design !== "object" || Array.isArray(design)) return json;
  const own = (design as { brand?: unknown }).brand;
  const brand = { ...(await loadBrandColours(db)), ...(own && typeof own === "object" ? own : {}) };
  return JSON.stringify(resolveBrandTokens({ ...design, brand }, brand));
}
