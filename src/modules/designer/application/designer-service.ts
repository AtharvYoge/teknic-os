import type { SqlDatabase } from "@/core/database";
import { AppError } from "@/core/errors";
import { sha256HexOfBytes } from "@/core/hash";
import { createUlid } from "@/core/ids";
import { recordAudit } from "@/modules/audit";
import { openAccess, type Access } from "@/modules/identity/access";
import { listOriginalAssets, listTemplates, loadDesignAssets, loadDesignJson, loadTemplateJson, storeAssetSql, storeBrandSql, storeDesignSql, storeTemplateSql } from "../data/design-repository";
import { CLASSIC_DESIGN, checkDesign, designSchema, referencedAssets, type Brand, type Design, type DesignDocumentType, type DesignIssue, type DesignLayout } from "../domain/design";
import { base64ToBytes, checkImageBytes, isAssetMediaType, type AssetMediaType, type EditorAsset } from "../editor/images";

/** The Rust host's designer commands. Absent outside the desktop app (tests, browser dev). */
export interface DesignerHost {
  save(request: {
    documentType: DesignDocumentType;
    layout: DesignLayout;
    designJson: string;
    assets: { sha256: string; mediaType: string; dataBase64: string; name?: string; sourceSha256?: string }[];
  }): Promise<{ designJson: string; warnings: DesignIssue[] }>;
  readImage(path: string): Promise<{ name: string; mediaType: AssetMediaType; dataBase64: string }>;
}

export interface LoadedDesign {
  design: Design;
  /** False: nothing saved for this type and layout, so documents print with today's template. */
  stored: boolean;
  /** The stored design would be refused (and printed as Classic); the editor shows Classic. */
  refused: DesignIssue[] | null;
  assets: EditorAsset[];
}

export interface DesignerService {
  load(type: DesignDocumentType, layout: DesignLayout): Promise<LoadedDesign>;
  /** Validates and stores the design with the new images it references. Owner only. */
  save(type: DesignDocumentType, layout: DesignLayout, design: Design, assets: readonly EditorAsset[]): Promise<{ design: Design; warnings: DesignIssue[] }>;
  /** Uploaded images, for the logos and assets tray. */
  libraryAssets(): Promise<EditorAsset[]>;
  templates(): Promise<{ id: string; name: string }[]>;
  saveTemplate(name: string, design: Design): Promise<void>;
  loadTemplate(id: string): Promise<Design>;
  saveBrand(colours: Brand): Promise<void>;
  /** Reads a file dropped from the desktop. Null outside the desktop app. */
  readonly readDroppedImage: ((path: string) => Promise<{ name: string; mediaType: AssetMediaType; dataBase64: string }>) | null;
}

const refused = (detail: string) => new AppError("DESIGN_REFUSED", "errors.designRefused", { detail });

const toEditorAsset = (a: { sha256: string; mediaType: string; dataBase64: string; name?: string | null }): EditorAsset | null =>
  isAssetMediaType(a.mediaType) ? { sha256: a.sha256, mediaType: a.mediaType, dataBase64: a.dataBase64, name: a.name ?? null, stored: true } : null;

export function createDesignerService(db: SqlDatabase, access: Access = openAccess(), host: DesignerHost | null = null): DesignerService {
  /** No host: the same checks in TypeScript, written over SQL (owner-only tables in the Rust policy). */
  async function saveWithoutHost(type: DesignDocumentType, layout: DesignLayout, json: string, assets: readonly EditorAsset[], actor: { id: string; displayName: string } | null) {
    const check = checkDesign(json, type);
    if (!check.ok) throw refused(check.errors.map((e) => e.code).join(", "));
    const prepared = assets.map((a) => {
      const bytes = base64ToBytes(a.dataBase64);
      const result = checkImageBytes(bytes, a.mediaType);
      if (!result.ok || sha256HexOfBytes(bytes) !== a.sha256) throw refused(`asset ${a.sha256}`);
      return { asset: a, hex: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") };
    });
    const now = new Date().toISOString();
    await db.transaction(
      async (tx) => {
        for (const { asset, hex } of prepared) await storeAssetSql(tx, asset, hex, now);
        const known = new Set((await loadDesignAssets(tx, referencedAssets(check.design))).map((a) => a.sha256));
        const missing = referencedAssets(check.design).filter((h) => !known.has(h));
        if (missing.length > 0) throw refused(`asset_missing ${missing.join(" ")}`);
        await storeDesignSql(tx, type, layout, json, now, actor?.id ?? null);
        await recordAudit(tx, {
          id: createUlid(),
          userId: actor?.id ?? null,
          actorName: actor?.displayName ?? null,
          action: "designer.design_saved",
          entityType: "document_design",
          entityId: `${type}/${layout}`,
          summary: "Saved the document design",
          oldValue: null,
          newValue: JSON.stringify({ elements: check.design.firstPage.elements.length + check.design.continuation.elements.length, newAssets: assets.map((a) => a.sha256) }),
        });
      },
      { label: "designer.save" },
    );
    return { design: check.design, warnings: check.warnings };
  }

  return {
    async load(type, layout) {
      const json = await loadDesignJson(db, type, layout);
      if (json === null) return { design: CLASSIC_DESIGN, stored: false, refused: null, assets: [] };
      const check = checkDesign(json, type);
      if (!check.ok) return { design: CLASSIC_DESIGN, stored: true, refused: check.errors, assets: [] };
      const stored = await loadDesignAssets(db, referencedAssets(check.design));
      return { design: check.design, stored: true, refused: null, assets: stored.flatMap((a) => toEditorAsset(a) ?? []) };
    },

    async save(type, layout, design, assets) {
      const actor = await access.allow("design.write");
      const json = JSON.stringify(design);
      const referenced = new Set(referencedAssets(design));
      for (const asset of assets) if (asset.sourceSha256 && referenced.has(asset.sha256)) referenced.add(asset.sourceSha256);
      const fresh = assets.filter((a) => !a.stored && referenced.has(a.sha256)).sort((a, b) => Number(Boolean(a.sourceSha256)) - Number(Boolean(b.sourceSha256)));
      if (!host) return saveWithoutHost(type, layout, json, fresh, actor);
      const report = await host.save({
        documentType: type,
        layout,
        designJson: json,
        assets: fresh.map((a) => ({ sha256: a.sha256, mediaType: a.mediaType, dataBase64: a.dataBase64, ...(a.name ? { name: a.name } : {}), ...(a.sourceSha256 ? { sourceSha256: a.sourceSha256 } : {}) })),
      });
      return { design: designSchema.parse(JSON.parse(report.designJson)), warnings: report.warnings };
    },

    async libraryAssets() {
      return (await listOriginalAssets(db)).flatMap((a) => toEditorAsset(a) ?? []);
    },

    templates() {
      return listTemplates(db);
    },

    async saveTemplate(name, design) {
      await access.allow("design.write");
      const json = JSON.stringify(design);
      const check = checkDesign(json, "QUOTATION");
      if (!check.ok) throw refused(check.errors.map((e) => e.code).join(", "));
      const trimmed = name.trim();
      if (trimmed.length < 1 || trimmed.length > 120) throw refused("template_name");
      await storeTemplateSql(db, createUlid(), trimmed, json, new Date().toISOString());
    },

    async loadTemplate(id) {
      const json = await loadTemplateJson(db, id);
      if (json === null) throw refused("template_missing");
      const check = checkDesign(json, "QUOTATION");
      if (!check.ok) throw refused(check.errors.map((e) => e.code).join(", "));
      return check.design;
    },

    async saveBrand(colours) {
      await access.allow("design.write");
      await storeBrandSql(db, JSON.stringify({ colours }), new Date().toISOString());
    },

    readDroppedImage: host ? (path) => host.readImage(path) : null,
  };
}
