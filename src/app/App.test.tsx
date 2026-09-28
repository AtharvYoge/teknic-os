// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "@/i18n";
import { emptyCompanyInput } from "@/modules/company";
import { createMigratedDatabase } from "@/test/database";
import { App } from "./App";
import { createServices, type RuntimeInfo } from "./services";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 1,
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

async function renderApp(route = "/", options?: { company?: boolean }) {
  window.location.hash = `#${route}`;
  const db = createMigratedDatabase();
  const services = createServices(db);
  if (options?.company) await services.company.save({ ...emptyCompanyInput(), legalName: "Sample Industries" });
  const i18n = await createI18n(await services.settings.get("ui.language"));
  render(
    <I18nextProvider i18n={i18n}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  return { services, i18n };
}

describe("App shell", () => {
  it("opens company setup when no company has been saved", async () => {
    await renderApp();
    expect(await screen.findByRole("heading", { level: 1, name: "Set up your company" })).toBeInTheDocument();
  });

  it("shows the dashboard with the primary document actions", async () => {
    await renderApp("/", { company: true });
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeInTheDocument();
    for (const action of ["New Quotation", "New Proforma Invoice", "New Tax Invoice"]) {
      expect(screen.getByRole("link", { name: action })).toBeInTheDocument();
    }
    expect(screen.getByText("Schema v1")).toBeInTheDocument();
  });

  it("lists every V1 area in the navigation", async () => {
    await renderApp();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const labels = within(nav).getAllByRole("link").map((link) => link.textContent);
    expect(labels).toEqual([
      "Dashboard",
      "Teknic AI",
      "Quotations",
      "Proforma Invoices",
      "Tax Invoices",
      "Customers",
      "Machines & Products",
      "Document Vault",
      "Search",
      "Company",
      "Audit Log",
      "Backup",
      "Settings",
    ]);
  });

  it("switches the whole interface to Marathi and remembers the choice", async () => {
    const { services } = await renderApp("/", { company: true });
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "मराठी" }));

    expect(await screen.findByRole("heading", { level: 1, name: "डॅशबोर्ड" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "नवीन टॅक्स इनव्हॉइस" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("mr");
    // Numbers stay in Western digits in Marathi.
    expect(screen.getByText("स्कीमा v1")).toBeInTheDocument();
    expect(await services.settings.get("ui.language")).toBe("mr");
  });

  it("shows storage locations on the settings page", async () => {
    await renderApp("/settings");
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByText("C:\\TeknicOS\\data\\teknic.db")).toBeInTheDocument();
  });

  it("shows an honest placeholder for areas that are not built yet", async () => {
    await renderApp("/products");
    expect(screen.getByRole("heading", { level: 1, name: "Machines & Products" })).toBeInTheDocument();
    expect(screen.getByText("This area is being built")).toBeInTheDocument();
  });
});
