import { describe, expect, it } from "vitest";
import { sha256HexOfBytes } from "@/core/hash";
import { fixedAccess } from "@/modules/identity/access";
import { createMigratedDatabase } from "@/test/database";
import { CLASSIC_DESIGN, type Design } from "../domain/design";
import { createEditor } from "../editor/editor";
import { base64ToBytes, type EditorAsset } from "../editor/images";
import { createDesignerService } from "./designer-service";

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PNG_SHA = sha256HexOfBytes(base64ToBytes(PNG_BASE64));
const png: EditorAsset = { sha256: PNG_SHA, mediaType: "image/png", dataBase64: PNG_BASE64, name: "logo.png", stored: false };

function withImage(sha: string): Design {
  const editor = createEditor(CLASSIC_DESIGN, { documentType: "QUOTATION" });
  editor.addAsset({ ...png, sha256: sha });
  editor.dropImage(sha, { x: 40, y: 260 }, "fit", "Image");
  return editor.getState().design;
}

describe("designer service without a host", () => {
  it("loads Classic when nothing is saved", async () => {
    const service = createDesignerService(createMigratedDatabase());
    const loaded = await service.load("QUOTATION", "STANDARD");
    expect(loaded).toMatchObject({ stored: false, refused: null, assets: [] });
    expect(loaded.design).toBe(CLASSIC_DESIGN);
  });

  it("stores a design with its new image, audits it and loads it back", async () => {
    const db = createMigratedDatabase();
    const service = createDesignerService(db);
    await service.save("QUOTATION", "STANDARD", withImage(PNG_SHA), [png]);
    await service.save("QUOTATION", "STANDARD", withImage(PNG_SHA), [png]);

    const loaded = await service.load("QUOTATION", "STANDARD");
    expect(loaded.stored).toBe(true);
    expect(loaded.design.firstPage.elements.find((e) => e.type === "image")?.props).toMatchObject({ asset: PNG_SHA });
    expect(loaded.assets).toEqual([expect.objectContaining({ sha256: PNG_SHA, dataBase64: PNG_BASE64, stored: true })]);
    expect(await service.libraryAssets()).toHaveLength(1);
    expect(await db.select("SELECT COUNT(*) AS n FROM design_assets")).toEqual([{ n: 1 }]);
    const audit = await db.select("SELECT action, entity_id FROM audit_logs WHERE action = 'designer.design_saved'");
    expect(audit).toEqual([
      { action: "designer.design_saved", entity_id: "QUOTATION/STANDARD" },
      { action: "designer.design_saved", entity_id: "QUOTATION/STANDARD" },
    ]);
    expect((await service.load("TAX_INVOICE", "STANDARD")).stored).toBe(false);
  });

  it("refuses a missing image, a wrong hash and a design that fails validation, storing nothing", async () => {
    const db = createMigratedDatabase();
    const service = createDesignerService(db);
    await expect(service.save("QUOTATION", "STANDARD", withImage(PNG_SHA), [])).rejects.toMatchObject({ code: "DESIGN_REFUSED" });
    await expect(service.save("QUOTATION", "STANDARD", withImage("b".repeat(64)), [{ ...png, sha256: "b".repeat(64) }])).rejects.toMatchObject({ code: "DESIGN_REFUSED" });
    const noItems = { ...CLASSIC_DESIGN, firstPage: { elements: CLASSIC_DESIGN.firstPage.elements.filter((e) => e.type !== "itemsTable") } };
    await expect(service.save("TAX_INVOICE", "STANDARD", noItems, [])).rejects.toMatchObject({ code: "DESIGN_REFUSED" });
    expect(await db.select("SELECT COUNT(*) AS n FROM document_designs")).toEqual([{ n: 0 }]);
    expect(await db.select("SELECT COUNT(*) AS n FROM design_assets")).toEqual([{ n: 0 }]);
  });

  it("saves a template and loads it back", async () => {
    const service = createDesignerService(createMigratedDatabase());
    await service.saveTemplate("Modern copy", withImage(PNG_SHA));
    const listed = await service.templates();
    expect(listed.map((item) => item.name)).toEqual(["Modern copy"]);
    const id = listed[0]?.id;
    if (!id) throw new Error("missing template");
    const loaded = await service.loadTemplate(id);
    expect(loaded.firstPage.elements.some((element) => element.type === "image")).toBe(true);
    await service.saveBrand({ primary: "#1F4E79" });
  });

  it("refuses staff", async () => {
    const service = createDesignerService(createMigratedDatabase(), fixedAccess({ id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", displayName: "Staff", role: "STAFF", active: true }));
    await expect(service.save("QUOTATION", "STANDARD", CLASSIC_DESIGN, [])).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
  });
});
