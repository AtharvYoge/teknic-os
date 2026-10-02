// @vitest-environment jsdom
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo } from "@/app/services";
import { createI18n } from "@/i18n";
import { emptyCustomerInput } from "@/modules/customers";
import { emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import { nodeFileSource } from "@/test/historical-files";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 6,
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

async function renderVault(hash = "#/vault") {
  window.location.hash = hash;
  const db = createMigratedDatabase();
  const services = createServices(db);
  const customer = await services.customers.create({ ...emptyCustomerInput(), name: "ABC Paper Industries Pvt Ltd" });
  const product = await services.products.create({
    ...emptyProductInput(),
    name: "NC Cutter",
    hsnSac: "0000",
    gstRate: "1800",
    unit: "NOS",
    price: "9,00,000",
  });
  const root = mkdtempSync(join(tmpdir(), "teknic-vault-"));
  writeFileSync(
    join(root, "PI-102.txt"),
    "Type: Proforma Invoice\nNumber: PI-102\nDate: 2025-08-10\nCustomer: ABC Paper Industries\nMachine: NC Cutter\nUnit price: 8,20,000\n",
  );
  await services.historical.importFolder(root, nodeFileSource());
  const i18n = await createI18n("en");
  render(
    <I18nextProvider i18n={i18n}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  return { services, customer, product };
}

describe("historical screens", () => {
  it("lists an imported record and reviews it without changing the approved price", async () => {
    const user = userEvent.setup();
    const { services, product } = await renderVault();
    expect(await screen.findByText("PI-102.txt")).toBeInTheDocument();
    expect(screen.getByText("Proforma invoices").nextElementSibling?.textContent).toBe("1");
    await user.click(screen.getByRole("link", { name: "Open" }));
    expect(await screen.findByText("ABC Paper Industries")).toBeInTheDocument();
    expect(screen.getByText("Possible customer match")).toBeInTheDocument();
    expect(screen.getByText("ABC Paper Industries Pvt Ltd")).toBeInTheDocument();
    const link = screen.getAllByRole("button", { name: "Link" })[0];
    if (!link) throw new Error("missing link");
    await user.click(link);
    expect(await screen.findByText("Linked customer: ABC Paper Industries Pvt Ltd")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Verified evidence")).toBeInTheDocument();
    expect(await services.products.resolveCurrentApprovedPrice(product.id)).toBe(90_000_000);
    await user.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => {
      expect(screen.getByText("Rejected")).toBeInTheDocument();
    });
  });

  it("tells the user folder import needs the desktop application", async () => {
    const user = userEvent.setup();
    await renderVault();
    await screen.findByText("PI-102.txt");
    await user.type(screen.getByLabelText("Folder"), "C:\\TeknicOS\\originals");
    await user.click(screen.getByRole("button", { name: "Scan folder" }));
    expect(await screen.findByText("Folder import runs in the desktop application.")).toBeInTheDocument();
  });
});
