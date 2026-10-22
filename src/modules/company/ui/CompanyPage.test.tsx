// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo } from "@/app/services";
import { gstinChecksum } from "@/core/india";
import { createI18n } from "@/i18n";
import { createMigratedDatabase } from "@/test/database";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 2,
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

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

async function renderCompany() {
  window.location.hash = "#/company";
  const services = createServices(createMigratedDatabase());
  const i18n = await createI18n("en");
  render(
    <I18nextProvider i18n={i18n}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  return { services, i18n };
}

describe("Company profile screen", () => {
  it("saves a profile in English and keeps the saved name when the UI switches to Marathi", async () => {
    const { services, i18n } = await renderCompany();
    expect(await screen.findByRole("heading", { level: 1, name: "Set up your company" })).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Legal name"), "Sample Industries");
    await user.type(screen.getByLabelText("GSTIN"), gstin(["27", "SAMPL", "0000", "A", "1Z"]));
    const registered = screen.getByRole("region", { name: "Registered address" });
    await user.type(within(registered).getByLabelText("Address line 1"), "Plot 1");
    await user.type(within(registered).getByLabelText("City"), "Pune");
    await user.type(within(registered).getByLabelText("State"), "Maharashtra");
    await user.selectOptions(within(registered).getByLabelText("State code"), "27");
    await user.type(within(registered).getByLabelText("Pincode"), "411000");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Saved");
    expect(screen.getByRole("heading", { level: 1, name: "Company profile" })).toBeInTheDocument();
    expect((await services.company.current())?.legalName).toBe("Sample Industries");
    expect((await services.company.current())?.stateCode).toBe("27");

    await i18n.changeLanguage("mr");
    expect(await screen.findByRole("heading", { level: 1, name: "कंपनी प्रोफाइल" })).toBeInTheDocument();
    expect(screen.getByLabelText("कायदेशीर नाव")).toHaveValue("Sample Industries");
  });

  it("shows a field error and saves nothing when the GSTIN is not valid", async () => {
    const { services } = await renderCompany();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Legal name"), "Sample Industries");
    await user.type(screen.getByLabelText("GSTIN"), "not-a-gstin");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Enter a valid 15-character GSTIN.")).toBeInTheDocument();
    expect(await services.company.current()).toBeNull();
  });

  // Typed with change events: the page is large and per-key typing is slow on CI runners.
  it("edits terms per document type, the legal-name toggle and the signature names, and keeps them after reopening", async () => {
    const { services } = await renderCompany();
    const user = userEvent.setup();
    fireEvent.change(await screen.findByLabelText("Legal name"), { target: { value: "Sample Industries Private Limited" } });
    fireEvent.change(screen.getByLabelText("Display / trading name"), { target: { value: "Sample Machines" } });
    const toggle = screen.getByRole("checkbox", { name: "Show legal name on documents" });
    expect(toggle).toBeChecked();
    await user.click(toggle);

    const tabs = screen.getByRole("tablist", { name: "Document type" });
    expect(within(tabs).getByRole("tab", { name: "Quotation" })).toHaveAttribute("aria-selected", "true");
    fireEvent.change(screen.getByLabelText("Quotation terms and conditions"), { target: { value: "Valid for 30 days.\nPrices ex-works." } });
    await user.click(within(tabs).getByRole("tab", { name: "Proforma invoice" }));
    fireEvent.change(screen.getByLabelText("Proforma invoice terms and conditions"), { target: { value: "50% advance." } });
    await user.click(within(tabs).getByRole("tab", { name: "Tax invoice" }));
    expect(screen.getByLabelText("Tax invoice terms and conditions")).toHaveValue("");
    await user.click(within(tabs).getByRole("tab", { name: "Quotation" }));
    expect(screen.getByLabelText("Quotation terms and conditions")).toHaveValue("Valid for 30 days.\nPrices ex-works.");

    fireEvent.change(screen.getByLabelText("Name shown after “For”"), { target: { value: "Sample Machines Works" } });
    fireEvent.change(screen.getByLabelText("Authorized signatory name"), { target: { value: "R. Sample" } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");

    expect(await services.company.current()).toMatchObject({
      legalName: "Sample Industries Private Limited",
      showLegalName: false,
      signatureName: "Sample Machines Works",
      signatoryName: "R. Sample",
      termsByType: { QUOTATION: "Valid for 30 days.\nPrices ex-works.", PROFORMA_INVOICE: "50% advance.", TAX_INVOICE: null },
    });
  });

  it("sets the logo choice, logo size, text size and bank default within their limits", async () => {
    const { services } = await renderCompany();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Legal name"), "Sample Industries");

    const bank = screen.getByRole("checkbox", { name: "Show bank details on documents" });
    expect(bank).toBeChecked();
    await user.click(bank);
    const logo = screen.getByLabelText("Logo on documents");
    expect(logo).toHaveValue("AUTO");
    await user.selectOptions(logo, "BOTH");
    const termsMode = screen.getByLabelText("Terms and conditions on documents");
    expect(termsMode).toHaveValue("PAGE");
    expect(termsMode).toHaveAccessibleDescription(/fixed when the document is finalized/);
    await user.selectOptions(termsMode, "QR");
    const link = screen.getByLabelText("Terms page link (for the QR)");
    expect(link).toHaveAccessibleDescription(/versioned address/);
    await user.type(link, "https://teknic.example/terms/quotation-v1");

    const logoSize = screen.getByLabelText("Logo size");
    expect(logoSize).toHaveAttribute("min", "10");
    expect(logoSize).toHaveAttribute("max", "30");
    expect(logoSize).toHaveValue("18");
    fireEvent.change(logoSize, { target: { value: "30" } });
    expect(logoSize).toHaveAttribute("aria-valuetext", "30 mm");
    const textSize = screen.getByLabelText("Text size");
    expect(textSize).toHaveAttribute("min", "85");
    expect(textSize).toHaveAttribute("max", "125");
    fireEvent.change(textSize, { target: { value: "85" } });
    expect(textSize).toHaveAttribute("aria-valuetext", "85%");

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");
    expect(await services.company.current()).toMatchObject({ logoDisplay: "BOTH", logoHeightMm: 30, fontScalePercent: 85, showBankDetails: false, termsPresentation: "QR", termsUrlByType: { QUOTATION: "https://teknic.example/terms/quotation-v1", PROFORMA_INVOICE: null, TAX_INVOICE: null } });
  }, 30_000);
});
