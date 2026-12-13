/** @vitest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { AppContextProvider } from "@/app/app-context";
import type { RuntimeInfo } from "@/app/services";
import { scriptedProvider, type CompletionRequest } from "@/core/copilot";
import { gstinChecksum } from "@/core/india";
import { createUlid } from "@/core/ids";
import { createI18n } from "@/i18n";
import { createCompanyService, emptyCompanyInput } from "@/modules/company";
import { createCustomerService, emptyCustomerInput } from "@/modules/customers";
import { createDesignerService } from "@/modules/designer";
import { createDocumentService } from "@/modules/documents";
import { createHistoricalService } from "@/modules/historical/services/historical-service";
import { createInventoryService } from "@/modules/inventory";
import { createProductService, emptyProductInput } from "@/modules/products";
import { createSettingsService } from "@/modules/settings";
import { createMigratedDatabase } from "@/test/database";
import { CopilotPage } from "./CopilotPage";

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 5,
  paths: {
    root: "C:\\TeknicOS",
    data: "C:\\TeknicOS\\data",
    databaseFile: "C:\\TeknicOS\\data\\teknic.db",
    documents: "C:\\TeknicOS\\documents",
    originals: "C:\\TeknicOS\\originals",
    generated: "C:\\TeknicOS\\generated",
    backups: "C:\\TeknicOS\\backups",
    logs: "C:\\TeknicOS\\logs",
    rootSource: "default",
  },
};

function idFrom(request: CompletionRequest): string {
  for (let index = request.messages.length - 1; index >= 0; index -= 1) {
    const message = request.messages[index];
    if (!message || message.role !== "tool") continue;
    const parsed = JSON.parse(message.content) as { id?: string };
    if (parsed.id) return parsed.id;
  }
  throw new Error("no document");
}

describe("CopilotPage", () => {
  it("previews a quotation and finalizes it only from the confirmation card", async () => {
    const db = createMigratedDatabase();
    const services = {
      trashHost: null,
      db,
      settings: createSettingsService(db),
      company: createCompanyService(db),
      customers: createCustomerService(db),
      products: createProductService(db),
      inventory: createInventoryService(db),
      documents: createDocumentService(db, { clock: { ulid: createUlid, now: () => "2030-06-15T04:30:00.000Z" } }),
      historical: createHistoricalService(db),
      designer: createDesignerService(db),
    };
    await services.company.save({
      ...emptyCompanyInput(),
      legalName: "Sample Engineering Pvt Ltd",
      gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]),
      stateCode: "27",
    });
    const customer = await services.customers.create({
      ...emptyCustomerInput(),
      name: "ABC Paper Industries",
      gstin: gstin(["27", "XYZZZ", "0000", "B", "1Z"]),
    });
    const product = await services.products.create({
      ...emptyProductInput(),
      name: "NC Cutter",
      hsnSac: "0000",
      gstRate: "1800",
      unit: "NOS",
      price: "8,50,000",
    });
    const provider = scriptedProvider([
      { content: "", toolCalls: [{ id: "s", name: "search_customers", arguments: { query: "ABC Paper Industries" } }] },
      { content: "", toolCalls: [{ id: "c", name: "create_quotation_draft", arguments: { customerId: customer.id } }] },
      (request) => ({
        content: "",
        toolCalls: [
          {
            id: "a",
            name: "add_document_line",
            arguments: { documentId: idFrom(request), productId: product.id, quantityMilliUnits: 2000, unitPricePaise: null },
          },
          { id: "v", name: "preview_document", arguments: { documentId: idFrom(request) } },
        ],
      }),
      { content: "Quotation draft created.", toolCalls: [] },
      (request) => ({
        content: "",
        toolCalls: [{ id: "f", name: "finalize_document", arguments: { documentId: idFrom(request) } }],
      }),
    ]);
    const i18n = await createI18n("en");
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <AppContextProvider value={{ services, runtime }}>
          <CopilotPage provider={provider} />
        </AppContextProvider>
      </I18nextProvider>,
    );

    await user.type(screen.getByLabelText("Describe what you need"), "Create a quotation for ABC Paper Industries for 2 NC cutters.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Quotation draft created.")).toBeInTheDocument();
    expect(screen.getByText("✓ Draft created")).toBeInTheDocument();
    expect(screen.getByText("✓ Total verified")).toBeInTheDocument();
    expect(screen.getByText(/NC Cutter × 2/)).toBeInTheDocument();
    expect(screen.getByText(/₹20,06,000\.00/)).toBeInTheDocument();
    expect(screen.getByText("This draft does not reserve quantity.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Yes, continue" })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Describe what you need"), "Finalize it.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Finalize this document?")).toBeInTheDocument();
    expect((await services.documents.search({ query: "", type: "QUOTATION", status: null, dateFrom: "", dateTo: "", trashed: false }))[0]?.status).toBe("DRAFT");
    await user.click(screen.getByRole("button", { name: "Yes, continue" }));
    await waitFor(async () => {
      const rows = await services.documents.search({ query: "", type: "QUOTATION", status: null, dateFrom: "", dateTo: "", trashed: false });
      expect(rows[0]?.status).toBe("FINALIZED");
      expect(rows[0]?.displayNumber).toBe("QTN/2030-31/001");
    });
    expect(screen.getByText(/QTN\/2030-31\/001/)).toBeInTheDocument();
  });
});
