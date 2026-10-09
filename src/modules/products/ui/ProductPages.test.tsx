// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo } from "@/app/services";
import { createI18n } from "@/i18n";
import { emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 4,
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

async function renderProducts(hash = "#/products") {
  window.location.hash = hash;
  const services = createServices(createMigratedDatabase());
  const i18n = await createI18n("en");
  render(
    <I18nextProvider i18n={i18n}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  return { services, i18n };
}

describe("Product master screen", () => {
  it("creates, searches, edits the price, and deactivates a machine", async () => {
    const { services } = await renderProducts();
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { level: 1, name: "Machines & Products" })).toBeInTheDocument();
    expect(await screen.findByText("No machines yet.")).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Add machine" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Add machine" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Machine / product name"), "NC Cutter");
    await user.type(screen.getByLabelText("Description"), "Synthetic cutter description");
    await user.type(screen.getByLabelText("HSN/SAC"), "0000");
    await user.selectOptions(screen.getByLabelText("GST rate"), "1800");
    await user.selectOptions(screen.getByLabelText("Unit"), "NOS");
    await user.type(screen.getByLabelText("Current approved price"), "8,50,000");
    await user.type(screen.getByRole("textbox", { name: "Alias" }), "NC Cutting Machine");
    await user.click(screen.getByRole("button", { name: "Add alias" }));
    await user.type(screen.getByRole("textbox", { name: "Technical notes" }), "Synthetic note");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Machine" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    expect(await screen.findByText("₹8,50,000")).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Machines & Products" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "NC Cutter" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "HSN/SAC" })).toBeInTheDocument();
    expect(screen.getByText("18%")).toBeInTheDocument();
    expect(screen.getByText("₹8,50,000")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();

    const search = screen.getByRole("searchbox", { name: "Search machines" });
    await user.type(search, "zzzz");
    expect(await screen.findByText("No machines match this search.")).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "cutting");
    expect(await screen.findByRole("link", { name: "NC Cutter" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "NC Cutter" }));

    const price = await screen.findByLabelText("Current approved price");
    await user.clear(price);
    await user.type(price, "9,00,000");
    expect(await screen.findByText("This will be recorded as a price change. The previous price stays in the history.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Reason for this price change"), "Price revised for FY 2026-27");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");
    expect(screen.getByText("₹9,00,000")).toBeInTheDocument();
    expect(screen.getByText("₹8,50,000")).toBeInTheDocument();
    expect(screen.getByText("Price revised for FY 2026-27")).toBeInTheDocument();
    expect((await services.products.listProductCandidates("")).find((row) => row.name === "NC Cutter")?.currentPricePaise).toBe(
      90000000,
    );

    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    expect(screen.getByText("Deactivate this machine? The record stays, so documents can still refer to it.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm deactivation" }));
    expect(await screen.findByText("Status: Inactive")).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByText("Inactive")).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "NC Cutter" }));
    await user.click(await screen.findByRole("button", { name: "Reactivate" }));
    await user.click(screen.getByRole("button", { name: "Confirm reactivation" }));
    expect(await screen.findByText("Status: Active")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "मराठी" }));
    expect(await screen.findByRole("heading", { level: 1, name: "मशीन" })).toBeInTheDocument();
    expect(screen.getByLabelText("मशीन / उत्पादनाचे नाव")).toHaveValue("NC Cutter");
    expect(screen.getByText("स्थिती: सक्रिय")).toBeInTheDocument();
    expect(screen.getByText("₹9,00,000")).toBeInTheDocument();
  }, 30_000);

  it("shows a field error and saves nothing when the price is not valid", async () => {
    const { services } = await renderProducts("#/products/new");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Machine / product name"), "NC Cutter");
    await user.type(screen.getByLabelText("Current approved price"), "nope");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Enter a price in rupees, zero or greater.")).toBeInTheDocument();
    expect(await services.products.listProductCandidates("")).toEqual([]);
  });

  it("offers the existing machine when the name is already on file", async () => {
    const { services } = await renderProducts("#/products/new");
    const existing = await services.products.create({ ...emptyProductInput(), name: "NC Cutter" });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Machine / product name"), "nc cutter");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("NC Cutter");
    await user.click(screen.getByRole("link", { name: "Open existing machine" }));
    expect(await screen.findByDisplayValue(existing.name)).toBeInTheDocument();
  });

  it("warns about a similar name and still saves", async () => {
    const { services } = await renderProducts("#/products/new");
    await services.products.create({ ...emptyProductInput(), name: "NC Cutter" });
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Machine / product name");
    await user.type(name, "NC Cutter Machine");
    await user.tab();
    expect(await screen.findByText("Another machine with a similar name exists.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");
    expect(await services.products.listProductCandidates("")).toHaveLength(2);
  });
});
