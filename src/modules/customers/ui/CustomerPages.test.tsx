// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo } from "@/app/services";
import { gstinChecksum } from "@/core/india";
import { createI18n } from "@/i18n";
import { emptyCustomerInput } from "@/modules/customers";
import type { PdfRenderer } from "@/modules/documents";
import { createMigratedDatabase } from "@/test/database";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 3,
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

const SAMPLE_GSTIN = gstin(["27", "SAMPL", "0000", "A", "1Z"]);

async function renderCustomers(hash = "#/customers", renderer?: PdfRenderer) {
  window.location.hash = hash;
  const db = createMigratedDatabase();
  const services = createServices(db, renderer);
  const i18n = await createI18n("en");
  render(
    <I18nextProvider i18n={i18n}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  return { db, services, i18n };
}

describe("Customer master screen", () => {
  it("creates, searches, edits, deactivates and reactivates a customer", async () => {
    const { services } = await renderCustomers();
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { level: 1, name: "Customers" })).toBeInTheDocument();
    expect(await screen.findByText("No customers yet.")).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Add customer" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Add customer" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Customer name"), "ABC Engineering Pvt Ltd");
    await user.type(screen.getByLabelText("GSTIN"), SAMPLE_GSTIN);
    await user.type(screen.getByRole("textbox", { name: "Alias" }), "ABC Engg");
    await user.click(screen.getByRole("button", { name: "Add alias" }));
    const billing = screen.getByRole("group", { name: "Billing address" });
    await user.type(within(billing).getByLabelText("Address line 1"), "Plot 1");
    await user.type(within(billing).getByLabelText("City"), "Pune");
    await user.type(within(billing).getByLabelText("State"), "Maharashtra");
    await user.selectOptions(within(billing).getByLabelText("State code"), "27");
    await user.type(within(billing).getByLabelText("Pincode"), "411000");
    await user.type(screen.getByLabelText("Contact person"), "Sample Contact");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Customer" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    expect(await services.customers.search("")).toHaveLength(1);

    await user.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Customers" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "ABC Engineering Pvt Ltd" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "GSTIN" })).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Maharashtra")).toBeInTheDocument();

    const search = screen.getByRole("searchbox", { name: "Search customers" });
    await user.type(search, "zzzz");
    expect(await screen.findByText("No customers match this search.")).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "engg");
    expect(await screen.findByRole("link", { name: "ABC Engineering Pvt Ltd" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "ABC Engineering Pvt Ltd" }));

    const notes = await screen.findByRole("textbox", { name: "Notes" });
    await user.type(notes, "Synthetic note");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");

    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    expect(screen.getByText("Deactivate this customer? The record stays, so documents can still refer to it.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm deactivation" }));
    expect(await screen.findByText("Status: Inactive")).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByText("Inactive")).toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox", { name: "Search customers" }));
    await user.type(screen.getByRole("searchbox", { name: "Search customers" }), "engg");
    expect(await screen.findByRole("link", { name: "ABC Engineering Pvt Ltd" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "ABC Engineering Pvt Ltd" }));

    await user.click(await screen.findByRole("button", { name: "Reactivate" }));
    await user.click(screen.getByRole("button", { name: "Confirm reactivation" }));
    expect(await screen.findByText("Status: Active")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "मराठी" }));
    expect(await screen.findByRole("heading", { level: 1, name: "ग्राहक" })).toBeInTheDocument();
    expect(screen.getByLabelText("ग्राहकाचे नाव")).toHaveValue("ABC Engineering Pvt Ltd");
    expect(screen.getByText("स्थिती: सक्रिय")).toBeInTheDocument();
  }, 30_000);

  it("shows a field error and saves nothing when the GSTIN is not valid", async () => {
    const { services } = await renderCustomers("#/customers/new");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Customer name"), "Sample Customer");
    await user.type(screen.getByLabelText("GSTIN"), "not-a-gstin");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Enter a valid 15-character GSTIN.")).toBeInTheDocument();
    expect(await services.customers.search("")).toEqual([]);
  });

  it("offers the existing customer when the GSTIN is already on file", async () => {
    const { services } = await renderCustomers("#/customers/new");
    const existing = await services.customers.create({
      ...emptyCustomerInput(),
      name: "ABC Engineering Pvt Ltd",
      gstin: SAMPLE_GSTIN,
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Customer name"), "Other Customer");
    await user.type(screen.getByLabelText("GSTIN"), SAMPLE_GSTIN);
    await user.click(screen.getByRole("button", { name: "Save" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("ABC Engineering Pvt Ltd");
    await user.click(within(alert).getByRole("link", { name: "Open existing customer" }));
    expect(await screen.findByDisplayValue(existing.name)).toBeInTheDocument();
  });

  it("warns about a similar name and still saves", async () => {
    const { services } = await renderCustomers("#/customers/new");
    await services.customers.create({ ...emptyCustomerInput(), name: "ABC Engineering Pvt Ltd" });
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Customer name");
    await user.type(name, "ABC Engineering");
    await user.tab();
    expect(await screen.findByText("Another customer with a similar name exists.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    const warning = await screen.findByRole("alertdialog");
    expect(warning).toHaveTextContent("ABC Engineering Pvt Ltd");
    await user.click(within(warning).getByRole("button", { name: "Create anyway" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");
    expect(await services.customers.search("")).toHaveLength(2);
  });

  it("lists similar customers with GSTIN, city and status, and saves nothing when the user goes back", async () => {
    const { services } = await renderCustomers("#/customers/new");
    const other = gstin(["29", "OTHER", "0000", "B", "1Z"]);
    await services.customers.create({
      ...emptyCustomerInput(),
      name: "Sample Paper Mills",
      gstin: other,
      billingAddress: { line1: "Plot 9", line2: "", line3: "", city: "Bengaluru", state: "Karnataka", stateCode: "29", pincode: "560000", country: "India" },
    });
    const old = await services.customers.create({ ...emptyCustomerInput(), name: "Sample Paper Mills Unit 2" });
    await services.customers.deactivate(old.id);

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Customer name"), "Sample Paper Mills");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const warning = await screen.findByRole("alertdialog");
    expect(warning).toHaveTextContent("A customer with this name already exists");
    expect(warning).toHaveTextContent(other);
    expect(warning).toHaveTextContent("Bengaluru");
    expect(warning).toHaveTextContent("No GSTIN");
    expect(warning).toHaveTextContent("Inactive");

    await user.click(within(warning).getByRole("button", { name: "Go back and edit" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await services.customers.search("")).toHaveLength(2);
  });

  it("finds a customer by alias and opens it with Use existing", async () => {
    const { services } = await renderCustomers("#/customers/new");
    const existing = await services.customers.create({ ...emptyCustomerInput(), name: "Sample Industries Limited", aliases: ["Sample Ind"] });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Customer name"), "Sample Ind");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const warning = await screen.findByRole("alertdialog");
    expect(warning).toHaveTextContent(existing.name);
    await user.click(within(warning).getByRole("link", { name: "Use existing" }));
    expect(await screen.findByDisplayValue(existing.name)).toBeInTheDocument();
    expect(await services.customers.search("")).toHaveLength(1);
  });

  it("warns more strongly when the same name has the same GSTIN, and still never merges", async () => {
    const { services } = await renderCustomers("#/customers/new");
    await services.customers.create({ ...emptyCustomerInput(), name: "Sample Paper Mills", gstin: SAMPLE_GSTIN });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Customer name"), "Sample Paper Mills");
    await user.type(screen.getByLabelText("GSTIN"), SAMPLE_GSTIN);
    await user.click(screen.getByRole("button", { name: "Save" }));
    const warning = await screen.findByRole("alertdialog");
    expect(warning).toHaveTextContent("A customer with the same GSTIN already exists");
    expect(warning).toHaveTextContent("Same GSTIN");
    await user.click(within(warning).getByRole("button", { name: "Create anyway" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sample Paper Mills");
    expect(await services.customers.search("")).toHaveLength(1);
  });

  it("deletes an unused customer only after a confirmation that names it", async () => {
    const { services } = await renderCustomers();
    const customer = await services.customers.create({ ...emptyCustomerInput(), name: "Sample Unused Traders" });
    window.location.hash = `#/customers/${customer.id}`;
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Delete customer" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete Sample Unused Traders?" });
    expect(dialog).toHaveTextContent("is not used by any document or historical record");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await services.customers.search("")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Delete customer" }));
    await user.click(await screen.findByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByText("No customers yet.")).toBeInTheDocument();
    expect(await services.customers.trash()).toEqual([]);
  });

  it("explains why a customer with evidence cannot be deleted, moves it to Trash and restores it", async () => {
    const { db, services } = await renderCustomers();
    const customer = await services.customers.create({ ...emptyCustomerInput(), name: "Sample Linked Works" });
    const evidenceId = "01ARZ3NDEKTSV4RRFFQ69G5FE0";
    await db.execute(
      `INSERT INTO historical_documents (id, sha256, filename, source_path, size_bytes, modified_at, imported_at, media_type,
         classification, classification_confidence, status)
       VALUES (?, ?, 'old.pdf', 'C:/evidence/old.pdf', 10, '2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z', 'application/pdf',
         'QUOTATION', 9000, 'VERIFIED')`,
      [evidenceId, "b".repeat(64)],
    );
    await db.execute(
      "INSERT INTO historical_document_links (id, document_id, entity_type, entity_id, linked_at) VALUES ('link-1', ?, 'customer', ?, '2030-01-02T00:00:00Z')",
      [evidenceId, customer.id],
    );
    window.location.hash = `#/customers/${customer.id}`;
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Delete customer" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete Sample Linked Works?" });
    expect(dialog).toHaveTextContent("0 document(s) and 1 historical record(s)");
    expect(within(dialog).queryByRole("button", { name: "Delete permanently" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    expect(await screen.findByText(/This customer is in Trash since/)).toBeInTheDocument();
    expect(await services.customers.search("")).toEqual([]);

    window.location.hash = "#/trash";
    expect(await screen.findByRole("heading", { level: 1, name: "Trash" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Sample Linked Works" })).toBeInTheDocument();
    expect(screen.getByText(/so it can only stay in Trash or be restored/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete permanently" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sample Linked Works was restored.");
    expect(await screen.findByText("No customers in Trash.")).toBeInTheDocument();
    expect((await services.customers.search("")).map((row) => row.id)).toEqual([customer.id]);
  });

  it("creates the customer's document folder on save, and keeps the customer when the folder cannot be made", async () => {
    const provisioned: string[] = [];
    let fail = false;
    const renderer: PdfRenderer = {
      render: () => Promise.reject(new Error("not used")),
      open: () => Promise.resolve(),
      provisionCustomerFolder: (customerId) => {
        if (fail) return Promise.reject(new Error("synthetic folder failure"));
        provisioned.push(customerId);
        return Promise.resolve(`C:\\TeknicOS\\Customers\\Customer - ${customerId}`);
      },
    };
    const { services } = await renderCustomers("#/customers/new", renderer);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Customer name"), "Sample Folder Works");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Customer" })).toBeInTheDocument();
    const [first] = await services.customers.search("Sample Folder Works");
    expect(provisioned).toEqual([first?.id]);
    expect(screen.queryByText(/document folder could not be created/)).not.toBeInTheDocument();
    expect(await screen.findByText("No documents for this customer yet.")).toBeInTheDocument();

    fail = true;
    window.location.hash = "#/customers/new";
    expect(await screen.findByRole("heading", { level: 1, name: "Add customer" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Customer name"), "Lathe Traders Example");
    await user.click(screen.getByRole("button", { name: "Save" }));
    // The page navigates to the saved customer after the save; wait for that render, not the one before it.
    await waitFor(
      () => {
        expect(screen.getByRole("heading", { level: 1, name: "Customer" })).toBeInTheDocument();
        expect(screen.getByText(/The customer is saved, but its document folder could not be created/)).toBeInTheDocument();
        expect(screen.getByRole("status")).toHaveTextContent("Saved");
      },
      { timeout: 5_000 },
    );
    expect(await services.customers.search("Lathe Traders Example")).toHaveLength(1);
    expect(provisioned).toHaveLength(1);
  }, 30_000);
});
