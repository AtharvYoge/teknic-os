// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo } from "@/app/services";
import { gstinChecksum } from "@/core/india";
import { createI18n } from "@/i18n";
import { emptyCompanyInput } from "@/modules/company";
import { emptyCustomerInput } from "@/modules/customers";
import { emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import type { PdfRenderer } from "../application/pdf";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 20,
  paths: { root: "/t", data: "/t/data", databaseFile: "/t/data/teknic.db", documents: "/t/documents", originals: "/t/originals", generated: "/t/generated", backups: "/t/backups", logs: "/t/logs", rootSource: "default" },
};
const gstin = (parts: readonly string[]) => parts.join("") + gstinChecksum(parts.join(""));

describe("Draft preview viewer", () => {
  it("opens from the documents list, pages and switches language, and clears temp files on Back to edit", async () => {
    const languages: string[] = [];
    const clearPreviews = vi.fn(() => Promise.resolve());
    const renderer: PdfRenderer = {
      render: () => Promise.reject(new Error("a preview must never write the issued PDF")),
      open: () => Promise.resolve(),
      renderPreview: (request) => {
        languages.push((JSON.parse(request.data) as { watermark: string }).watermark);
        return Promise.resolve({ path: "/tmp/p.pdf", pages: ["data:image/png;base64,AAAA", "data:image/png;base64,BBBB"] });
      },
      clearPreviews,
    };
    window.location.hash = "#/documents";
    const services = createServices(createMigratedDatabase(), renderer);
    await services.company.save({ ...emptyCompanyInput(), legalName: "Sample Industries", gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]), stateCode: "27" });
    const customer = await services.customers.create({ ...emptyCustomerInput(), name: "Sample Customer", gstin: gstin(["27", "XYZZZ", "0000", "B", "1Z"]) });
    const product = await services.products.create({ ...emptyProductInput(), name: "NC Cutter", hsnSac: "8207", gstRate: "1800", unit: "NOS", price: "100" });
    const draft = await services.documents.createDraft("QUOTATION", {
      ...(await services.documents.newDraft("QUOTATION")),
      customerId: customer.id,
      lines: [await services.documents.lineFromProduct(product.id)],
    });
    render(
      <I18nextProvider i18n={await createI18n("en")}>
        <App app={{ services, runtime }} />
      </I18nextProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    const viewer = await screen.findByRole("dialog", { name: "Draft preview" });
    expect(await within(viewer).findByText(/Provisional number QTN\/2026-27\/001/)).toBeInTheDocument();
    expect(within(viewer).getByText("Page 1 of 2")).toBeInTheDocument();
    fireEvent.click(within(viewer).getByRole("button", { name: "Next page" }));
    expect(within(viewer).getByText("Page 2 of 2")).toBeInTheDocument();
    fireEvent.click(within(viewer).getByRole("button", { name: "Zoom in" }));
    expect(within(viewer).getByText("125%")).toBeInTheDocument();
    fireEvent.change(within(viewer).getByRole("combobox"), { target: { value: "mr" } });
    await within(viewer).findByText(/Provisional number/);
    expect(languages).toEqual(["DRAFT PREVIEW", "मसुदा पूर्वावलोकन"]);
    fireEvent.click(within(viewer).getByRole("button", { name: "Back to edit" }));
    expect(screen.queryByRole("dialog", { name: "Draft preview" })).toBeNull();
    expect(clearPreviews).toHaveBeenCalled();
    expect((await services.documents.get(draft.id)).status).toBe("DRAFT");
  });
});
