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

/** Uploaded originals, newest first, for the logos and assets tray (at most 200). */
export async function listOriginalAssets(db: SqlExecutor): Promise<(DesignAsset & { name: string | null })[]> {
  const rows = await selectRows(
    db,
    z.object({ sha256: column.text(), media_type: column.text(), bytes_hex: column.text(), name: column.text().nullable() }),
    "SELECT sha256, media_type, hex(bytes) AS bytes_hex, name FROM design_assets WHERE kind = 'original' ORDER BY created_at DESC, sha256 LIMIT 200",
  );
  return rows.map((row) => ({ sha256: row.sha256, mediaType: row.media_type, dataBase64: hexToBase64(row.bytes_hex), name: row.name }));
}

/** Stores an image once by its hash. The caller has checked the bytes and the hash. */
export async function storeAssetSql(
  db: SqlExecutor,
  asset: { sha256: string; mediaType: string; name: string | null; sourceSha256?: string | null },
  bytesHex: string,
  now: string,
): Promise<void> {
  const processed = Boolean(asset.sourceSha256);
  await db.execute(
    `INSERT INTO design_assets (sha256, media_type, bytes, kind, source_sha256, name, created_at)
     VALUES (?, ?, unhex(?), ?, ?, ?, ?)
     ON CONFLICT (sha256) DO NOTHING`,
    [asset.sha256, asset.mediaType, bytesHex, processed ? "processed" : "original", asset.sourceSha256 ?? null, asset.name, now],
  );
}

export async function listTemplates(db: SqlExecutor): Promise<{ id: string; name: string }[]> {
  return selectRows(db, z.object({ id: column.text(), name: column.text() }), "SELECT id, name FROM design_templates ORDER BY name, id");
}

export async function loadTemplateJson(db: SqlExecutor, id: string): Promise<string | null> {
  const row = await selectOptional(db, z.object({ design_json: column.text() }), "SELECT design_json FROM design_templates WHERE id = ?", [id]);
  return row?.design_json ?? null;
}

export async function storeTemplateSql(db: SqlExecutor, id: string, name: string, json: string, now: string): Promise<void> {
  await db.execute(
    `INSERT INTO design_templates (id, name, design_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, design_json = excluded.design_json, updated_at = excluded.updated_at`,
    [id, name, json, now, now],
  );
}

export async function storeBrandSql(db: SqlExecutor, json: string, now: string): Promise<void> {
  await db.execute(
    `INSERT INTO brand_kit (id, kit_json, updated_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET kit_json = excluded.kit_json, updated_at = excluded.updated_at`,
    [json, now],
  );
}

/** Writes the working design of one type and layout. The caller has validated it. */
export async function storeDesignSql(
  db: SqlExecutor,
  type: DesignDocumentType,
  layout: DesignLayout,
  json: string,
  now: string,
  userId: string | null,
): Promise<void> {
  await db.execute(
    `INSERT INTO document_designs (document_type, layout, design_json, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (document_type, layout) DO UPDATE SET
       design_json = excluded.design_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    [type, layout, json, now, userId],
  );
}
