// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo } from "@/app/services";
import { AppError } from "@/core/errors";
import { gstinChecksum } from "@/core/india";
import { createI18n } from "@/i18n";
import { emptyCompanyInput, termsForEveryType } from "@/modules/company";
import { emptyCustomerInput } from "@/modules/customers";
import { emptyProductInput } from "@/modules/products";
import { createMigratedDatabase } from "@/test/database";
import { emptySearch } from "../domain/model";
import type { PdfRenderRequest, PdfRenderer } from "../application/pdf";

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

function gstin(parts: readonly string[]): string {
  const body = parts.join("");
  return body + gstinChecksum(body);
}

/** Waits until the summary row `label` shows `value` (amounts come from the engine via preview). */
async function expectSummary(label: string, value: string) {
  await waitFor(() => {
    const term = screen.getAllByText(label, { selector: "dt" })[0];
    expect(term?.nextElementSibling?.textContent).toBe(value);
  });
}

async function renderDocuments(hash = "#/documents", overrides: Partial<PdfRenderer> = {}) {
  window.location.hash = hash;
  const rendered: PdfRenderRequest[] = [];
  const openedFolders: string[] = [];
  const renderer: PdfRenderer = {
    render: (request) => {
      rendered.push(request);
      return Promise.resolve({ path: `C:\\TeknicOS\\generated\\${request.fileName}`, exportPath: null, exportError: null });
    },
    open: () => Promise.resolve(),
    openCustomerFolder: (customerId) => {
      openedFolders.push(customerId);
      return Promise.resolve();
    },
    ...overrides,
  };
  const services = createServices(createMigratedDatabase(), renderer);
  await services.company.save({
    ...emptyCompanyInput(),
    legalName: "Sample Industries",
    gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]),
    stateCode: "27",
    termsByType: termsForEveryType("Synthetic terms"),
  });
  const customer = await services.customers.create({
    ...emptyCustomerInput(),
    name: "Sample Customer",
    gstin: gstin(["29", "XYZZZ", "0000", "B", "1Z"]),
  });
  const product = await services.products.create({
    ...emptyProductInput(),
    name: "NC Cutter",
    hsnSac: "0000",
    gstRate: "1800",
    unit: "NOS",
    price: "8,50,000",
  });
  const i18n = await createI18n("en");
  render(
    <I18nextProvider i18n={i18n}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  return { services, rendered, openedFolders, customer, product };
}

describe("Document screens", () => {
  it(
    "creates, finalizes, prints, converts and cancels documents without changing issued history",
    async () => {
      const { services, rendered, customer, product } = await renderDocuments();
      const user = userEvent.setup();
      expect(await screen.findByRole("heading", { level: 1, name: "Documents" })).toBeInTheDocument();
      expect(await screen.findByText("No documents yet.")).toBeInTheDocument();

      await user.click(screen.getByRole("link", { name: "New quotation" }));
      expect(await screen.findByRole("heading", { level: 1, name: "New quotation" })).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "Terms and conditions" })).toHaveValue("Synthetic terms");

      await user.type(screen.getByRole("searchbox", { name: "Search customers" }), "Sample");
      await user.click(await screen.findByRole("button", { name: "Choose Sample Customer" }));
      expect(await screen.findByText("Sample Customer")).toBeInTheDocument();

      await user.type(screen.getByRole("searchbox", { name: "Search machines by name, alias or HSN/SAC" }), "NC");
      await user.click(await screen.findByRole("button", { name: "Add NC Cutter" }));
      expect(await screen.findByText("Approved price ₹8,50,000.00")).toBeInTheDocument();
      await expectSummary("Grand total", "₹10,03,000.00");
      expect(screen.getByText("Inter-state: IGST")).toBeInTheDocument();

      const quantity = screen.getByLabelText("Quantity");
      await user.clear(quantity);
      await user.type(quantity, "2");
      const price = screen.getByLabelText("Unit price");
      await user.clear(price);
      await user.type(price, "8,20,000");
      expect(await screen.findByText("Differs from the approved price ₹8,50,000.00. The machine master is not changed.")).toBeInTheDocument();
      await user.selectOptions(screen.getByLabelText("Discount"), "PERCENT");
      await user.type(screen.getByLabelText("Discount value"), "10");
      await expectSummary("Discount", "₹1,64,000.00");
      await expectSummary("Taxable value", "₹14,76,000.00");
      await expectSummary("IGST", "₹2,65,680.00");
      await expectSummary("Grand total", "₹17,41,680.00");

      await user.click(screen.getByRole("button", { name: "Add advance" }));
      await user.type(screen.getByLabelText("Amount"), "5,00,000");
      await expectSummary("Balance due", "₹12,41,680.00");
      expect(screen.getByText("Rupees Seventeen Lakh Forty One Thousand Six Hundred Eighty Only")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Save draft" }));
      expect(await screen.findByRole("status")).toHaveTextContent("Draft saved");

      await user.click(screen.getByRole("link", { name: "Back to documents" }));
      await user.click(await screen.findByRole("link", { name: "Draft" }));
      const notes = await screen.findByRole("textbox", { name: "Notes" });
      await user.type(notes, "Synthetic note");
      await user.click(screen.getByRole("button", { name: "Finalize" }));
      expect(screen.getByText("Finalize this document? It gets its number, and nothing on it can be changed afterwards.")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Confirm finalization" }));
      const finalized = await screen.findByRole("status");
      expect(finalized).toHaveTextContent(/Finalized as QTN\/\d{4}-\d{2}\/001/);
      await expectSummary("Grand total", "₹17,41,680.00");
      await expectSummary("Balance due", "₹12,41,680.00");
      expect(screen.queryByRole("button", { name: "Save draft" })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Generate PDF" }));
      expect(await screen.findByText(/PDF saved: C:\\TeknicOS\\generated\\QTN_\d{4}-\d{2}_001\.pdf/)).toBeInTheDocument();
      expect(rendered[0]?.data).toContain("₹17,41,680.00");
      expect(rendered[0]?.data).toContain("Rupees Seventeen Lakh Forty One Thousand Six Hundred Eighty Only");

      const [quote] = await services.documents.search({ query: "QTN", type: null, status: null, dateFrom: "", dateTo: "", trashed: false });
      if (!quote) throw new Error("quotation missing");
      const before = await services.documents.get(quote.id);
      await services.company.save({ ...emptyCompanyInput(), legalName: "Renamed Industries", stateCode: "27", gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]) });
      await services.customers.update(customer.id, { ...emptyCustomerInput(), name: "Renamed Customer", gstin: gstin(["29", "XYZZZ", "0000", "B", "1Z"]) });
      await services.products.update(product.id, { ...emptyProductInput(), name: "NC Cutter", gstRate: "1800", price: "9,00,000" });

      await user.click(screen.getByRole("link", { name: "Back to documents" }));
      await user.click(await screen.findByRole("link", { name: before.displayNumber ?? "" }));
      expect(await screen.findByText("Sample Customer")).toBeInTheDocument();
      expect(screen.getByText("₹8,20,000.00")).toBeInTheDocument();
      await expectSummary("Grand total", "₹17,41,680.00");
      expect((await services.documents.get(quote.id)).version).toEqual(before.version);

      await user.click(screen.getByRole("button", { name: "Convert to Proforma Invoice" }));
      expect(await screen.findByLabelText("Quantity to convert")).toHaveValue("2");
      await user.click(screen.getByRole("button", { name: "Create Proforma Invoice" }));
      expect(await screen.findByRole("heading", { level: 1, name: "Proforma Invoice" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Finalize" }));
      await user.click(screen.getByRole("button", { name: "Confirm finalization" }));
      expect(await screen.findByRole("status")).toHaveTextContent(/Finalized as PI\/\d{4}-\d{2}\/001/);
      expect(screen.getByText("Renamed Customer")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Converted from QTN\// })).toBeInTheDocument();
      expect((await services.documents.get(quote.id)).version).toEqual(before.version);

      await user.click(screen.getByRole("button", { name: "Convert to Tax Invoice" }));
      await screen.findByLabelText("Quantity to convert");
      await user.click(screen.getByRole("button", { name: "Create Tax Invoice" }));
      expect(await screen.findByRole("heading", { level: 1, name: "Tax Invoice" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Finalize" }));
      await user.click(screen.getByRole("button", { name: "Confirm finalization" }));
      expect(await screen.findByRole("status")).toHaveTextContent(/Finalized as INV\/\d{4}-\d{2}\/001/);

      await user.click(screen.getByRole("button", { name: "Cancel document" }));
      await user.type(screen.getByRole("textbox", { name: "Reason for cancelling" }), "Synthetic cancellation");
      await user.click(screen.getByRole("button", { name: "Confirm cancellation" }));
      expect(await screen.findByText("Cancelled: Synthetic cancellation")).toBeInTheDocument();

      await user.click(screen.getByRole("link", { name: "Back to documents" }));
      await user.selectOptions(await screen.findByLabelText("Status"), "CANCELLED");
      const table = await screen.findByRole("table");
      expect(await within(table).findByRole("link", { name: /INV\// })).toBeInTheDocument();
      expect(within(table).queryByRole("link", { name: /QTN\// })).not.toBeInTheDocument();

      await user.click(within(table).getByRole("link", { name: /INV\// }));
      await user.click(await screen.findByRole("radio", { name: "मराठी" }));
      expect(await screen.findByRole("heading", { level: 1, name: /टॅक्स इनव्हॉइस INV\// })).toBeInTheDocument();
      expect(screen.getByText("स्थिती: रद्द")).toBeInTheDocument();
      expect(screen.getByText("Renamed Customer")).toBeInTheDocument();
    },
    60_000,
  );

  it("shows why a draft cannot be finalized and gives it no number", async () => {
    const { services } = await renderDocuments("#/documents/new/TAX_INVOICE");
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { level: 1, name: "New tax invoice" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Draft saved");
    await user.click(screen.getByRole("button", { name: "Finalize" }));
    await user.click(screen.getByRole("button", { name: "Confirm finalization" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Choose a customer.");
    expect(alert).toHaveTextContent("Add at least one item.");
    const [draft] = await services.documents.search({ query: "", type: null, status: null, dateFrom: "", dateTo: "", trashed: false });
    expect(draft?.status).toBe("DRAFT");
    expect(draft?.displayNumber).toBeNull();

    await user.click(screen.getByRole("button", { name: "Delete draft" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByText("No documents yet.")).toBeInTheDocument();
  });

  it("moves an issued document to Trash after confirmation and restores it unchanged", async () => {
    const removed: string[] = [];
    const { services, customer, product, rendered } = await renderDocuments("#/documents", {
      removeDocumentFiles: (id) => {
        removed.push(id);
        return Promise.resolve([]);
      },
    });
    const draft = await services.documents.createDraft("QUOTATION", {
      ...(await services.documents.newDraft("QUOTATION")),
      customerId: customer.id,
      lines: [await services.documents.lineFromProduct(product.id)],
    });
    const finalized = await services.documents.finalize(draft.id);
    const number = finalized.displayNumber ?? "";
    window.location.hash = `#/documents/${finalized.id}`;
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Move to Trash" }));
    const dialog = screen.getByRole("alertdialog", { name: "Move to Trash" });
    expect(dialog).toHaveTextContent(`Move ${number} to Trash?`);
    expect(dialog).toHaveTextContent("Issued documents are never deleted.");
    expect(dialog).toHaveTextContent("Its PDF files are removed from the TEKNIC OS folder (including the customer folder).");
    expect(dialog).toHaveTextContent("restoring creates the PDF again.");
    await user.click(within(dialog).getByRole("button", { name: "Confirm move to Trash" }));
    expect(await screen.findByText(/This document is in Trash since/)).toBeInTheDocument();
    expect(await services.documents.search(emptySearch())).toEqual([]);
    expect(removed).toEqual([finalized.id]);
    rendered.length = 0;

    // The document shows XXX in place of its number while in Trash.
    expect((await services.documents.get(finalized.id)).displayNumber).toBe("XXX");
    // Restoring needs a number the owner chooses, so the button leads to the Trash page.
    await user.click(screen.getByRole("button", { name: "Restore from Trash" }));
    await waitFor(() => {
      expect(window.location.hash).toBe("#/trash");
    });
    const restored = await services.documents.restoreFromTrash(finalized.id, "en", { sequence: 1 });
    expect(restored.displayNumber).toBe(number);
    expect(restored.version).toEqual(finalized.version);
    expect((await services.documents.search(emptySearch())).map((row) => row.id)).toEqual([finalized.id]);
    await waitFor(() => {
      expect(rendered.map((request) => request.fileName)).toEqual(["QTN_2026-27_001.pdf"]);
    });
  });

  it("names the files that could not be removed and lets the owner remove them again", async () => {
    let failures = 1;
    const { services, customer, product } = await renderDocuments("#/documents", {
      removeDocumentFiles: () => {
        if (failures-- > 0) return Promise.reject(new AppError("TRASH_FILES_FAILED", "errors.trashFilesFailed", { detail: "trashFiles: could not remove 1 file(s): generated/QTN_2026-27_001.pdf: in use" }));
        return Promise.resolve(["generated/QTN_2026-27_001.pdf"]);
      },
    });
    const draft = await services.documents.createDraft("QUOTATION", {
      ...(await services.documents.newDraft("QUOTATION")),
      customerId: customer.id,
      lines: [await services.documents.lineFromProduct(product.id)],
    });
    const finalized = await services.documents.finalize(draft.id);
    window.location.hash = `#/documents/${finalized.id}`;
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Move to Trash" }));
    await user.click(within(screen.getByRole("alertdialog", { name: "Move to Trash" })).getByRole("button", { name: "Confirm move to Trash" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("generated/QTN_2026-27_001.pdf: in use");
    expect(screen.getByText(/This document is in Trash since/)).toBeInTheDocument();
    expect((await services.documents.get(finalized.id)).trashedAt).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Remove files again" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Remove files again" })).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  }, 30_000);

  it("shows the editor, validation, summary and list in Marathi with Western numerals", async () => {
    await renderDocuments();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "मराठी" }));
    expect(await screen.findByRole("heading", { level: 1, name: "दस्तऐवज" })).toBeInTheDocument();
    expect(screen.getByText("अजून कोणताही दस्तऐवज नाही.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "नवीन कोटेशन" })).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "नवीन कोटेशन" }));
    expect(await screen.findByRole("heading", { level: 1, name: "नवीन कोटेशन" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "मसुदा जतन करा" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "मसुदा जतन करा" }));
    expect(await screen.findByRole("status")).toHaveTextContent("मसुदा जतन झाला");
    await user.click(screen.getByRole("button", { name: "अंतिम करा" }));
    await user.click(screen.getByRole("button", { name: "अंतिम करणे निश्चित करा" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("ग्राहक निवडा.");
    expect(alert).toHaveTextContent("किमान एक वस्तू जोडा.");

    await user.type(screen.getByRole("searchbox", { name: "ग्राहक शोधा" }), "Sample");
    await user.click(await screen.findByRole("button", { name: "निवडा Sample Customer" }));
    expect(await screen.findByText("Sample Customer")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "नाव, इतर नाव किंवा HSN/SAC ने मशीन शोधा" }), "NC");
    await user.click(await screen.findByRole("button", { name: "जोडा NC Cutter" }));
    expect(await screen.findByText("मंजूर किंमत ₹8,50,000.00")).toBeInTheDocument();
    await expectSummary("एकूण रक्कम", "₹10,03,000.00");
    for (const node of screen.getAllByText("₹10,03,000.00")) expect(node.textContent).not.toMatch(/[०-९]/);
  });

  it("lets a draft choose its number and warns, without refusing, when another document has it", async () => {
    const { services, customer, product } = await renderDocuments("#/documents/new/TAX_INVOICE");
    const issued = await services.documents.finalize(
      (
        await services.documents.createDraft("TAX_INVOICE", {
          ...(await services.documents.newDraft("TAX_INVOICE")),
          customerId: customer.id,
          number: "12A",
          lines: [await services.documents.lineFromProduct(product.id)],
        })
      ).id,
    );
    const number = await screen.findByLabelText("Document number");
    expect(await screen.findByText(/^Provisional number: INV\/\d{4}-\d{2}\/001\./)).toBeInTheDocument();
    fireEvent.change(number, { target: { value: "12a" } });
    expect(await screen.findByText(/12A is a new, independent document\. It is not a revision/)).toBeInTheDocument();
    const alert = await screen.findByText(/^Warning: .*12A is already used by another tax invoice/);
    const box = alert.closest("[role='alert']");
    if (!(box instanceof HTMLElement)) throw new Error("warning missing");
    expect(box).toHaveTextContent(`Tax Invoice ${issued.displayNumber ?? ""} · Sample Customer`);
    expect(box).toHaveTextContent("Folder: Sample Customer / Tax Invoices");
    expect(within(box).getByRole("link", { name: "Open" })).toHaveAttribute("href", expect.stringContaining(`/documents/${issued.id}`));
    fireEvent.change(number, { target: { value: "99" } });
    expect(await screen.findByText(/^This document will be INV\/\d{4}-\d{2}\/099\./)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText(/already used/)).toBeNull();
    });
  });

  it("has no next-number control in settings: the next number follows the documents", async () => {
    await renderDocuments("#/settings");
    await screen.findByLabelText("Prefix", { selector: "input[id$='QUOTATION-prefix']" });
    expect(screen.queryByLabelText(/Next number/)).toBeNull();
  });

  it("keeps numbering configurable in settings", async () => {
    await renderDocuments("#/settings");
    const user = userEvent.setup();
    const prefix = await screen.findByLabelText("Prefix", { selector: "input[id$='QUOTATION-prefix']" });
    await user.clear(prefix);
    await user.type(prefix, "TQ");
    const row = prefix.closest("div");
    if (!row) throw new Error("row missing");
    await user.click(within(row).getByRole("button", { name: "Save numbering" }));
    expect(await within(row).findByText(/TQ\/\d{4}-\d{2}\/001/)).toBeInTheDocument();
  });

  it("saves the PDF and its customer-folder copy as soon as a document is finalized, and reports a copy that failed", async () => {
    let attempt = 0;
    const { services, customer, product } = await renderDocuments("#/documents", {
      render: (request) => {
        attempt += 1;
        const path = `C:\\TeknicOS\\generated\\${request.fileName}`;
        if (attempt === 1) {
          return Promise.resolve({ path, exportPath: `C:\\TeknicOS\\Customers\\Sample Customer - ${customer.id}\\Quotations\\${request.fileName}`, exportError: null });
        }
        if (attempt === 2) return Promise.resolve({ path, exportPath: null, exportError: "customer folder: synthetic failure" });
        return Promise.reject(new Error("synthetic render failure"));
      },
    });
    const user = userEvent.setup();
    const draftOf = async () =>
      services.documents.createDraft("QUOTATION", {
        ...(await services.documents.newDraft("QUOTATION")),
        customerId: customer.id,
        lines: [await services.documents.lineFromProduct(product.id)],
      });
    const finalizeOnScreen = async (id: string) => {
      window.location.hash = `#/documents/${id}`;
      await user.click(await screen.findByRole("button", { name: "Finalize" }));
      await user.click(screen.getByRole("button", { name: "Confirm finalization" }));
      expect(await screen.findByText(/Finalized as QTN\//)).toBeInTheDocument();
    };

    const first = await draftOf();
    await finalizeOnScreen(first.id);
    expect(await screen.findByText(/PDF saved: C:\\TeknicOS\\generated\\QTN_\d{4}-\d{2}_001\.pdf/)).toBeInTheDocument();
    expect(await screen.findByText(new RegExp(`Copy in the customer's folder: .*Sample Customer - ${customer.id}.*Quotations.*QTN_\\d{4}-\\d{2}_001\\.pdf`))).toBeInTheDocument();

    const second = await draftOf();
    await finalizeOnScreen(second.id);
    expect(await screen.findByText(/its copy in the customer's folder could not be made/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect((await services.documents.get(second.id)).status).toBe("FINALIZED");

    const third = await draftOf();
    await finalizeOnScreen(third.id);
    expect(await screen.findByText(/Its PDF could not be created automatically/)).toBeInTheDocument();
    expect((await services.documents.get(third.id)).displayNumber).toMatch(/QTN\/\d{4}-\d{2}\/003/);
  }, 30_000);

  it("lists the customer's documents on the customer screen and opens the customer folder", async () => {
    const { services, openedFolders, customer, product } = await renderDocuments();
    const issue = async (type: "QUOTATION" | "TAX_INVOICE") =>
      services.documents.finalize(
        (
          await services.documents.createDraft(type, {
            ...(await services.documents.newDraft(type)),
            customerId: customer.id,
            lines: [await services.documents.lineFromProduct(product.id)],
          })
        ).id,
      );
    const quote = await issue("QUOTATION");
    const invoice = await issue("TAX_INVOICE");
    const trashed = await issue("QUOTATION");
    await services.documents.cancel(invoice.id, "Synthetic reason");
    await services.documents.moveToTrash(trashed.id);

    window.location.hash = `#/customers/${customer.id}`;
    const user = userEvent.setup();
    const register = await screen.findByRole("table", { name: "Documents for this customer" });
    const rows = within(register).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const invoiceRow = within(register).getByRole("link", { name: invoice.displayNumber ?? "" }).closest("tr");
    if (!invoiceRow) throw new Error("invoice row missing");
    expect(invoiceRow).toHaveTextContent("Tax Invoice");
    expect(invoiceRow).toHaveTextContent("Cancelled");
    expect(within(register).getByRole("link", { name: quote.displayNumber ?? "" })).toBeInTheDocument();
    expect(within(register).queryByRole("link", { name: trashed.displayNumber ?? "" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open customer folder" }));
    expect(openedFolders).toEqual([customer.id]);
  }, 30_000);

  it("lets a draft hide bank details without changing the company default", async () => {
    const { services } = await renderDocuments("#/documents/new/QUOTATION");
    const user = userEvent.setup();
    const choice = await screen.findByLabelText("Bank details on this document");
    expect(choice).toHaveValue("");
    await user.selectOptions(choice, "HIDE");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Draft saved");
    const [draft] = await services.documents.search(emptySearch());
    expect((await services.documents.get(draft?.id ?? "")).version.showBankDetails).toBe(false);
    expect((await services.company.current())?.showBankDetails).toBe(true);
  }, 30_000);

  it("says which link the QR opens, or that the full page prints when no link is set", async () => {
    const { services } = await renderDocuments("#/documents/new/QUOTATION");
    const user = userEvent.setup();
    const choice = await screen.findByLabelText("Terms on this document");
    expect(choice).toHaveValue("");
    const terms = screen.getByLabelText("Terms and conditions");
    await waitFor(() => {
      expect(terms).toHaveAccessibleDescription(/No terms page link is set for this document type in Company settings, so the full terms page will be printed instead of a QR\./);
    });

    await user.selectOptions(choice, "QR");
    fireEvent.change(terms, { target: { value: "१. कृत्रिम अट.\n".repeat(60) } });
    expect(terms).toHaveAccessibleDescription(/full terms page will be printed/);

    await user.selectOptions(choice, "PAGE");
    expect(screen.queryByText(/No terms page link/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Draft saved");
    const [draft] = await services.documents.search(emptySearch());
    const saved = await services.documents.get(draft?.id ?? "");
    expect(saved.version.termsPresentation).toBe("PAGE");
    expect(saved.version.terms).toBe("१. कृत्रिम अट.\n".repeat(60).trim());
    expect((await services.company.current())?.termsPresentation).toBe("PAGE");
  }, 30_000);
});
