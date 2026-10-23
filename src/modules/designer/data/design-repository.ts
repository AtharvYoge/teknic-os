import { z } from "zod";
import { column, selectOptional, selectRows, type SqlExecutor } from "@/core/database";
import type { Brand, DesignDocumentType, DesignLayout } from "../domain/design";

/** One stored image, as the PDF renderer wants it. */
export interface DesignAsset {
  sha256: string;
  mediaType: string;
  dataBase64: string;
}

const brandKitSchema = z.looseObject({
  colours: z
    .looseObject({
      primary: z.string().optional(),
      secondary: z.string().optional(),
      accent: z.string().optional(),
      text: z.string().optional(),
      muted: z.string().optional(),
    })
    .optional(),
});

function hexToBase64(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** The design in force for a document type and layout, as stored. Null: none (Classic template). */
export async function loadDesignJson(db: SqlExecutor, type: DesignDocumentType, layout: DesignLayout): Promise<string | null> {
  const row = await selectOptional(
    db,
    z.object({ design_json: column.text() }),
    "SELECT design_json FROM document_designs WHERE document_type = ? AND layout = ?",
    [type, layout],
  );
  return row?.design_json ?? null;
}

/** The brand kit colours. Empty when no kit was saved. */
export async function loadBrandColours(db: SqlExecutor): Promise<Brand> {
  const row = await selectOptional(db, z.object({ kit_json: column.json(brandKitSchema) }), "SELECT kit_json FROM brand_kit WHERE id = 1");
  const colours = row?.kit_json.colours ?? {};
  const out: Brand = {};
  for (const key of ["primary", "secondary", "accent", "text", "muted"] as const) {
    const value = colours[key];
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** The stored images with these hashes. Missing hashes are skipped (the host warns). */
export async function loadDesignAssets(db: SqlExecutor, hashes: readonly string[]): Promise<DesignAsset[]> {
  if (hashes.length === 0) return [];
  const rows = await selectRows(
    db,
    z.object({ sha256: column.text(), media_type: column.text(), bytes_hex: column.text() }),
    `SELECT sha256, media_type, hex(bytes) AS bytes_hex FROM design_assets WHERE sha256 IN (${hashes.map(() => "?").join(", ")}) ORDER BY sha256`,
    [...hashes],
  );
  return rows.map((row) => ({ sha256: row.sha256, mediaType: row.media_type, dataBase64: hexToBase64(row.bytes_hex) }));
}
