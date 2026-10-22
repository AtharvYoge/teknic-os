import { describe, expect, it } from "vitest";
import { createServices } from "@/app/services";
import { selectRows, column } from "@/core/database";
import { gstinChecksum } from "@/core/india";
import { emptyCompanyInput } from "@/modules/company";
import { emptyCustomerInput } from "@/modules/customers";
import { emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import { z } from "zod";
import type { PdfRenderer, PdfRenderRequest } from "./pdf";

const gstin = (parts: readonly string[]) => parts.join("") + gstinChecksum(parts.join(""));

async function setup(customerGstin = true, hsn = "8207") {
  const rendered: PdfRenderRequest[] = [];
  const written: PdfRenderRequest[] = [];
  const renderer: PdfRenderer = {
    render: (request) => {
      written.push(request);
      return Promise.resolve({ path: `generated/${request.fileName}`, exportPath: null, exportError: null });
    },
    open: () => Promise.resolve(),
    renderPreview: (request) => {
      rendered.push(request);
      return Promise.resolve({ path: "/tmp/TEKNIC OS preview/p.pdf", pages: ["data:image/png;base64,AAAA"] });
    },
  };
  const db = createMigratedDatabase();
  const services = createServices(db, renderer);
  await services.company.save({ ...emptyCompanyInput(), legalName: "Sample Industries", gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]), stateCode: "27" });
  const customer = await services.customers.create({
    ...emptyCustomerInput(),
    name: "Sample Customer",
    gstin: customerGstin ? gstin(["27", "XYZZZ", "0000", "B", "1Z"]) : "",
  });
  const product = await services.products.create({ ...emptyProductInput(), name: "NC Cutter", hsnSac: hsn, gstRate: "1800", unit: "NOS", price: "100" });
  const draft = await services.documents.createDraft("TAX_INVOICE", {
    ...(await services.documents.newDraft("TAX_INVOICE")),
    customerId: customer.id,
    placeOfSupplyStateCode: "27",
    lines: [await services.documents.lineFromProduct(product.id)],
  });
  return { db, services, draft, rendered, written };
}

const countRow = z.object({ n: column.integer() });
async function snapshot(db: ReturnType<typeof createMigratedDatabase>) {
  const one = async (sql: string) => (await selectRows(db, countRow, sql))[0]?.n;
  return {
    audit: await one("SELECT count(*) AS n FROM audit_logs"),
    counters: await one("SELECT ifnull(sum(next_sequence), 0) + count(*) AS n FROM document_sequences"),
    finalized: await one("SELECT count(*) AS n FROM documents WHERE status <> 'DRAFT'"),
    sealed: await one("SELECT count(*) AS n FROM document_versions WHERE finalized_at IS NOT NULL"),
  };
}

describe("draft preview", () => {
  it("lays out the draft watermarked with the next number, and keeps no number, status, audit row or file", async () => {
    const { db, services, draft, rendered, written } = await setup();
    const before = await snapshot(db);
    const preview = await services.documents.previewPdf(draft.id, "en");
    expect(preview.pages).toHaveLength(1);
    expect(preview.provisionalNumber).toMatch(/001$/);
    expect(await snapshot(db)).toEqual(before);
    expect((await services.documents.get(draft.id)).status).toBe("DRAFT");
    expect(written).toEqual([]);
    const payload = JSON.parse(rendered[0]?.data ?? "{}") as { watermark?: string; number?: string };
    expect(payload.watermark).toBe("DRAFT PREVIEW");

    // Previewing twice gives the same number; finalizing then takes exactly that number.
    expect((await services.documents.previewPdf(draft.id, "mr")).provisionalNumber).toBe(preview.provisionalNumber);
    expect(JSON.parse(rendered[1]?.data ?? "{}")).toMatchObject({ watermark: "मसुदा पूर्वावलोकन" });
    expect((await services.documents.finalize(draft.id)).displayNumber).toBe(preview.provisionalNumber);
  });

  it("lists a missing customer GSTIN and HSN on a tax invoice, and stubs the layout checks", async () => {
    const { services, draft } = await setup(false, "");
    const { checklist } = await services.documents.previewPdf(draft.id, "en");
    expect(checklist.map((item) => item.code)).toEqual(["customerGstinMissing", "hsnMissing", "overflowNotChecked", "placeholdersNotChecked"]);
    expect(checklist.every((item) => !item.blocking)).toBe(true);
  });

  it("does not lay out an empty draft and says why", async () => {
    const { db, services } = await setup();
    const empty = await services.documents.createDraft("TAX_INVOICE", await services.documents.newDraft("TAX_INVOICE"));
    const before = await snapshot(db);
    const preview = await services.documents.previewPdf(empty.id, "en");
    expect(preview.pages).toBeNull();
    expect(preview.checklist.filter((item) => item.blocking).map((item) => item.code)).toContain("noLines");
    expect(await snapshot(db)).toEqual(before);
  });
});
