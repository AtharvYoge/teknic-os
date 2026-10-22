// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo } from "@/app/services";
import { gstinChecksum } from "@/core/india";
import { createI18n, type Language } from "@/i18n";
import { emptyCompanyInput } from "@/modules/company";
import { emptyCustomerInput } from "@/modules/customers";
import { emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 20,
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

async function renderTrash(language: Language = "en") {
  window.location.hash = "#/trash";
  const services = createServices(createMigratedDatabase());
  await services.company.save({
    ...emptyCompanyInput(),
    legalName: "Sample Industries",
    gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]),
    stateCode: "27",
  });
  const customer = await services.customers.create({
    ...emptyCustomerInput(),
    name: "Sample Customer",
    gstin: gstin(["29", "XYZZZ", "0000", "B", "1Z"]),
  });
  const product = await services.products.create({ ...emptyProductInput(), name: "NC Cutter", hsnSac: "0000", gstRate: "1800", unit: "NOS", price: "100" });
  const issue = async () =>
    services.documents.finalize(
      (
        await services.documents.createDraft("QUOTATION", {
          ...(await services.documents.newDraft("QUOTATION")),
          customerId: customer.id,
          lines: [await services.documents.lineFromProduct(product.id)],
        })
      ).id,
    );
  const first = await issue();
  const second = await issue();
  await services.documents.moveToTrash(first.id);
  const i18n = await createI18n(language);
  render(
    <I18nextProvider i18n={i18n}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  return { services, first, second };
}

describe("Trash page: restore needs a number", () => {
  it("shows XXX for a document in Trash and always asks for a number, with the GST warning and no skip", async () => {
    const { services, first, second } = await renderTrash();
    const user = userEvent.setup();
    expect(await screen.findByText(/Quotation XXX/)).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Enter the number this document will have when restored.")).toBeInTheDocument();
    expect(within(dialog).getByText(/continuous series/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /restore as it is/i })).toBeNull();
    const input = within(dialog).getByRole("textbox");

    // Nothing entered, and zero, are refused.
    await user.click(within(dialog).getByRole("button", { name: "Restore with this number" }));
    expect(await within(dialog).findByText("Enter a number of 1 or more.")).toBeInTheDocument();
    await user.type(input, "0");
    await user.click(within(dialog).getByRole("button", { name: "Restore with this number" }));
    expect(await within(dialog).findByText("Enter a number of 1 or more.")).toBeInTheDocument();

    // A live document's number is refused and nothing changes.
    await user.clear(input);
    await user.type(input, String(second.sequenceNumber));
    await user.click(within(dialog).getByRole("button", { name: "Restore with this number" }));
    expect(await within(dialog).findByText(/already has this number/)).toBeInTheDocument();
    expect((await services.documents.get(first.id)).trashedAt).not.toBeNull();

    // The number the document used to hold is free again (it was released).
    await user.clear(input);
    await user.type(input, String(first.sequenceNumber));
    await user.click(within(dialog).getByRole("button", { name: "Restore with this number" }));
    expect(await screen.findByText(/was restored/)).toBeInTheDocument();
    expect((await services.documents.get(first.id)).displayNumber).toBe(first.displayNumber);
  });

  it("asks in Marathi and explains a number that a live document holds", async () => {
    const { second } = await renderTrash("mr");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "परत आणा" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("परत आणल्यावर या दस्तऐवजाला कोणता क्रमांक असेल ते लिहा.")).toBeInTheDocument();
    await user.type(within(dialog).getByRole("textbox"), String(second.sequenceNumber));
    await user.click(within(dialog).getByRole("button", { name: "या क्रमांकासह परत आणा" }));
    expect(await within(dialog).findByText(/चालू दस्तऐवजाकडे/)).toBeInTheDocument();
  });
});
