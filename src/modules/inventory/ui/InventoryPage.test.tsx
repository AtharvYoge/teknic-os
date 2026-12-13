/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo } from "@/app/services";
import { createI18n } from "@/i18n";
import { emptyCompanyInput } from "@/modules/company";
import { createMigratedDatabase } from "@/test/database";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 28,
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

describe("inventory screens", () => {
  it("adds a standalone consumable and shows it in stock", async () => {
    window.location.hash = "#/inventory/items";
    const db = createMigratedDatabase();
    const services = createServices(db);
    await services.company.save({ ...emptyCompanyInput(), legalName: "Sample Industries" });
    const i18n = await createI18n("en");
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <App app={{ services, runtime }} />
      </I18nextProvider>,
    );
    expect(await screen.findByText("No inventory items yet. Add a bearing, a raw material or a workshop consumable. It does not have to belong to a machine.")).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Add item" }));
    await user.type(await screen.findByRole("textbox", { name: "Name" }), "Cutting oil");
    const consumable = await screen.findByRole("option", { name: "Consumables" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Category" }), consumable);
    const litre = await screen.findByRole("option", { name: /^L ·/ });
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit" }), litre);
    await user.type(screen.getByRole("textbox", { name: "Opening quantity" }), "20");
    await user.type(screen.getByRole("textbox", { name: "Opening unit cost" }), "15");
    await user.type(screen.getByRole("textbox", { name: "Opening note" }), "Opening drum");
    await user.type(screen.getByRole("textbox", { name: "Reorder point" }), "5");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/CONS-/)).toBeInTheDocument();
    expect(screen.getAllByText("20 L").length).toBeGreaterThan(0);
  });
});
