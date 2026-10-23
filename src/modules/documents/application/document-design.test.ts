import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { createCompanyService, emptyCompanyInput, termsForEveryType } from "@/modules/company";
import { createCustomerService, emptyCustomerInput } from "@/modules/customers";
import { createProductService, emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import freeRich from "../../../../src-tauri/design/fixtures/valid/free-rich.json";
import type { PdfRenderRequest } from "./pdf";
import { createDocumentService } from "./document-service";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const NOW = "2030-04-01T04:30:00.000Z";

async function setup() {
  const db = createMigratedDatabase();
  await createCompanyService(db).save({
    ...emptyCompanyInput(),
    legalName: "Sample Industries Private Limited",
    gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]),
    pan: ["SAMPL", "0000", "A"].join(""),
    stateCode: "27",
    termsByType: termsForEveryType("1. Synthetic term."),
    registeredAddress: { line1: "Office 1", line2: "", line3: "", city: "Pune", state: "Maharashtra", stateCode: "27", pincode: "411001" },
  });
  const customer = await createCustomerService(db).create({
    ...emptyCustomerInput(),
    name: "Sample Paper Mills",
    gstin: gstin(["27", "XYZZZ", "0000", "B", "1Z"]),
    billingAddress: { line1: "Plot 2", line2: "", line3: "", city: "Nashik", state: "Maharashtra", stateCode: "27", pincode: "422001", country: "India" },
  });
  const product = await createProductService(db).create({ ...emptyProductInput(), name: "NC Cutter", hsnSac: "8441", gstRate: "1800", unit: "NOS", price: "8,50,000" });
  const rendered: PdfRenderRequest[] = [];
  const documents = createDocumentService(
    db,
    { clock: { ulid: createUlid, now: () => NOW } },
    {
      render: (request) => {
        rendered.push(request);
        return Promise.resolve({ path: `C:\\generated\\${request.fileName}`, exportPath: null, exportError: null });
      },
      open: () => Promise.resolve(),
    },
  );
  const quotation = async () => {
    const base = await documents.newDraft("QUOTATION");
    const line = await documents.lineFromProduct(product.id);
    return documents.createDraft("QUOTATION", { ...base, customerId: customer.id, lines: [line] });
  };
  const saveDesign = (design: unknown) =>
    db.execute(
      `INSERT INTO document_designs (document_type, layout, design_json, updated_at) VALUES ('QUOTATION', 'STANDARD', ?, ?)
       ON CONFLICT (document_type, layout) DO UPDATE SET design_json = excluded.design_json`,
      [JSON.stringify(design), NOW],
    );
  return { db, documents, rendered, quotation, saveDesign };
}

describe("design snapshot at finalize", () => {
  it("prints Classic (no design in the payload) when no design was saved", async () => {
    const s = await setup();
    const finalized = await s.documents.finalize((await s.quotation()).id);
    expect(finalized.version.designSnapshot).toBeNull();
    const payload = await s.documents.pdfPayload(finalized.id, "en");
    expect(payload.design).toBeUndefined();
    expect(payload.placeholders).toBeUndefined();
  });

  it("seals the design with brand colours resolved and ignores later edits", async () => {
    const s = await setup();
    const sha = createHash("sha256").update(Buffer.from(PNG, "base64")).digest("hex");
    await s.db.execute("INSERT INTO design_assets (sha256, media_type, bytes, kind, created_at) VALUES (?, 'image/png', unhex(?), 'original', ?)", [
      sha,
      Buffer.from(PNG, "base64").toString("hex"),
      NOW,
    ]);
    const design = structuredClone(freeRich) as typeof freeRich & { firstPage: { elements: Record<string, unknown>[] } };
    design.firstPage.elements.push({ id: "pic", type: "image", name: "Picture", xMm: 10, yMm: 250, wMm: 20, hMm: 20, anchor: "top", props: { asset: sha } });
    await s.saveDesign(design);
    const finalized = await s.documents.finalize((await s.quotation()).id);

    await s.saveDesign({ ...design, brand: { primary: "#000000" } });

    const sealed = JSON.parse(finalized.version.designSnapshot ?? "null") as { brand: { primary: string } };
    expect(sealed.brand.primary).toBe("#1F4E79");
    expect(finalized.version.designSnapshot).not.toContain("brand.primary");
    const payload = await s.documents.pdfPayload(finalized.id, "en");
    expect(payload.design).toEqual(sealed);
    expect(payload.documentType).toBe("QUOTATION");
    expect(payload.placeholders?.["customer.name"]).toBe("Sample Paper Mills");
    expect(payload.placeholders?.["doc.number"]).toBe(finalized.displayNumber);
    await s.documents.generatePdf(finalized.id, "en");
    expect(s.rendered[0]?.assets).toEqual([{ sha256: sha, mediaType: "image/png", dataBase64: PNG }]);
    expect((await s.documents.get(finalized.id)).version.designSnapshot).toBe(finalized.version.designSnapshot);
  });
});
