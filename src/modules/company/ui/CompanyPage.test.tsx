// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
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
});
