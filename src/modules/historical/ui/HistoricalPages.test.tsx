// @vitest-environment jsdom
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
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
  schemaVersion: 7,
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

const proforma = "Type: Proforma Invoice\nNumber: PI-102\nDate: 2025-08-10\nCustomer: ABC Paper Industries\nMachine: NC Cutter\nUnit price: 8,20,000\n";

async function renderVault(options?: { language?: "en" | "mr"; files?: readonly { name: string; text: string }[] }) {
  window.location.hash = "#/vault";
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
  const files = options?.files ?? [{ name: "PI-102.txt", text: proforma }];
  for (const file of files) writeFileSync(join(root, file.name), file.text);
  await services.historical.importFolder(root, nodeFileSource());
  const i18n = await createI18n(options?.language ?? "en");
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
    expect(await screen.findByText("Printed value: ABC Paper Industries")).toBeInTheDocument();
    expect(screen.getByText("Possible customer match")).toBeInTheDocument();
    expect(screen.getByText("ABC Paper Industries Pvt Ltd")).toBeInTheDocument();
    const link = screen.getAllByRole("button", { name: "Link" })[0];
    if (!link) throw new Error("missing link");
    await user.click(link);
    expect(await screen.findByText("Linked customer: ABC Paper Industries Pvt Ltd")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Verify evidence" }));
    expect(await screen.findByText("Verified evidence")).toBeInTheDocument();
    expect(await services.products.resolveCurrentApprovedPrice(product.id)).toBe(90_000_000);
    await user.click(screen.getByRole("button", { name: "Reject evidence" }));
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

  it("filters the review queue without hiding the imported record by default", async () => {
    const user = userEvent.setup();
    await renderVault();
    expect(await screen.findByText("PI-102.txt")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Show"), "REVIEW_REQUIRED");
    expect(screen.queryByText("PI-102.txt")).not.toBeInTheDocument();
    expect(screen.getByText("No records in this view.")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Show"), "IMPORTED");
    expect(screen.getByText("PI-102.txt")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Find records"), "PI-102");
    expect(screen.getByText("PI-102.txt")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Find records"), "missing");
    expect(screen.queryByText("PI-102.txt")).not.toBeInTheDocument();
  });

  it("reviews one field without verifying the document, and shows both prices after an explicit machine link", async () => {
    const user = userEvent.setup();
    const { services, product, customer } = await renderVault({
      files: [{
        name: "conflict.txt",
        text: "Type: Tax Invoice\nNumber: INV-9\nDate: 2025-08-10\nCustomer: ABC Paper Industries\nMachine: NC Cutter\nUnit price: 8,20,000\nUnit price: 8,50,000\n",
      }],
    });
    await user.click(await screen.findByRole("link", { name: "Open" }));
    expect(await screen.findByText("Candidate A: 8,20,000")).toBeInTheDocument();
    expect(screen.getByText("Candidate B: 8,50,000")).toBeInTheDocument();
    expect(screen.getByText(/45%/)).toBeInTheDocument();
    expect(screen.getByText("Review required")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create customer from this evidence" })).not.toBeInTheDocument();

    const rowNamed = (name: string) => {
      const cell = screen.getAllByText(name).find((node) => node.closest("tr"));
      const row = cell?.closest("tr");
      if (!(row instanceof HTMLElement)) throw new Error(name);
      return row;
    };
    await user.click(within(rowNamed("Price")).getByRole("button", { name: "Accept field" }));
    expect(await within(rowNamed("Price")).findByText("Accepted")).toBeInTheDocument();
    expect(screen.getByText("Review required")).toBeInTheDocument();

    await user.click(within(rowNamed("Machine")).getByRole("button", { name: "Reject field" }));
    expect(await within(rowNamed("Machine")).findByText("Field rejected")).toBeInTheDocument();
    expect(screen.getByText("Review required")).toBeInTheDocument();

    await user.click(within(rowNamed("Price")).getByRole("button", { name: "Edit" }));
    const priceInput = screen.getByLabelText("Price");
    await user.clear(priceInput);
    await user.type(priceInput, "7,50,000");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByText("Corrected value: 7,50,000")).toBeInTheDocument();
    expect(screen.getByText("Printed value: 8,20,000")).toBeInTheDocument();
    expect(screen.getByText("Review required")).toBeInTheDocument();

    const previews = screen.getAllByRole("button", { name: "Preview" });
    const productPreview = previews[1];
    if (!productPreview) throw new Error("missing machine preview");
    await user.click(productPreview);
    expect(await screen.findByText("Selected: NC Cutter")).toBeInTheDocument();
    expect(screen.getByText("Current approved price: ₹9,00,000.00")).toBeInTheDocument();
    const machineLink = screen.getAllByRole("button", { name: "Link" })[1];
    if (!machineLink) throw new Error("missing machine link");
    await user.click(machineLink);
    expect(await screen.findByText("Linked machine: NC Cutter")).toBeInTheDocument();
    expect(screen.getByText("Linked to the machine master. This record is still historical evidence.")).toBeInTheDocument();
    expect(screen.getByText(/₹8,20,000\.00|₹7,50,000\.00/)).toBeInTheDocument();
    expect(screen.getByText("₹9,00,000.00")).toBeInTheDocument();
    expect(await services.products.resolveCurrentApprovedPrice(product.id)).toBe(90_000_000);

    await user.click(screen.getByRole("button", { name: "Verify evidence" }));
    expect(await screen.findByText("Verified evidence")).toBeInTheDocument();
    expect(screen.getByText("Field rejected")).toBeInTheDocument();
    expect(screen.getByText("Corrected")).toBeInTheDocument();
    expect(screen.getByText(/Verified evidence is not master data\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create customer from this evidence" }));
    expect(await screen.findByText("Linked customer: ABC Paper Industries")).toBeInTheDocument();
    expect(screen.getByText("Linked to Customer Master. This record is still historical evidence.")).toBeInTheDocument();
    expect((await services.customers.get(customer.id)).name).toBe("ABC Paper Industries Pvt Ltd");
    expect(await services.products.resolveCurrentApprovedPrice(product.id)).toBe(90_000_000);

    const unlinks = screen.getAllByRole("button", { name: "Unlink" });
    const customerUnlink = unlinks[0];
    if (!customerUnlink) throw new Error("missing unlink");
    await user.click(customerUnlink);
    await waitFor(() => {
      expect(screen.queryByText("Linked customer: ABC Paper Industries")).not.toBeInTheDocument();
    });
  });

  it("uses Marathi labels for the review queue and field actions", async () => {
    const user = userEvent.setup();
    await renderVault({ language: "mr" });
    expect(await screen.findByLabelText("दाखवा")).toBeInTheDocument();
    expect(screen.getByLabelText("क्रम")).toBeInTheDocument();
    expect(screen.getByLabelText("नोंदी शोधा")).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "उघडा" }));
    expect(await screen.findByRole("button", { name: "पुरावा तपासा" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "पुरावा नाकारा" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "क्षेत्र स्वीकारा" }).length).toBeGreaterThan(0);
    expect(screen.getByText(/तपासलेला पुरावा मास्टर डेटा नाही\./)).toBeInTheDocument();
  });
});
