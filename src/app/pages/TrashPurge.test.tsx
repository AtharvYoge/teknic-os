// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { App } from "@/app/App";
import { createServices, type RuntimeInfo, type TrashHost } from "@/app/services";
import type { PurgeReport, PurgeRequest } from "@/core/platform";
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
    root: "/t",
    data: "/t/data",
    databaseFile: "/t/data/teknic.db",
    documents: "/t/documents",
    originals: "/t/originals",
    generated: "/t/generated",
    backups: "/t/backups",
    logs: "/t/logs",
    rootSource: "default",
  },
};

const gstin = (parts: readonly string[]) => parts.join("") + gstinChecksum(parts.join(""));

function fakeHost(): TrashHost & { calls: PurgeRequest[]; backups: string[] } {
  const calls: PurgeRequest[] = [];
  const backups: string[] = [];
  return {
    calls,
    backups,
    purge: vi.fn((request: PurgeRequest): Promise<PurgeReport> => {
      calls.push(request);
      return Promise.resolve({
        dryRun: request.dryRun,
        items: [
          { kind: "document", id: "d", name: "QUOTATION", number: "QTN/2026-27/001", customer: "Sample Customer", outcome: "purged", files: ["generated/a.pdf", "generated/a-mr.pdf"], bytes: 2048, failedFiles: [], referencedBy: [] },
          { kind: "customer", id: "c", name: "Sample Customer", number: null, customer: null, outcome: "inUse", files: [], bytes: 0, failedFiles: [], referencedBy: ["QTN/2026-27/002"] },
        ].slice(0, request.items?.length === 1 ? 1 : 2) as PurgeReport["items"],
        retried: [],
        stillFailing: [],
      });
    }),
    backupNow: (destination) => {
      backups.push(destination);
      return Promise.resolve(`${destination}/backup.zip`);
    },
  };
}

async function renderTrash(host: TrashHost | null, language: Language = "en") {
  window.location.hash = "#/trash";
  const services = createServices(createMigratedDatabase(), undefined, undefined, host);
  await services.company.save({ ...emptyCompanyInput(), legalName: "Sample Industries", gstin: gstin(["27", "SAMPL", "0000", "A", "1Z"]), stateCode: "27" });
  const customer = await services.customers.create({ ...emptyCustomerInput(), name: "Sample Customer", gstin: gstin(["29", "XYZZZ", "0000", "B", "1Z"]) });
  const product = await services.products.create({ ...emptyProductInput(), name: "NC Cutter", hsnSac: "8207", gstRate: "1800", unit: "NOS", price: "100" });
  const issued = await services.documents.finalize(
    (
      await services.documents.createDraft("QUOTATION", {
        ...(await services.documents.newDraft("QUOTATION")),
        customerId: customer.id,
        lines: [await services.documents.lineFromProduct(product.id)],
      })
    ).id,
  );
  await services.documents.moveToTrash(issued.id);
  render(
    <I18nextProvider i18n={await createI18n(language)}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  return { services, issued };
}

describe("Trash page: permanent deletion", () => {
  it("shows the single item with number, customer, PDF count and size from a dry run, then deletes it", async () => {
    const host = fakeHost();
    const { issued } = await renderTrash(host);
    fireEvent.click(await screen.findByRole("button", { name: "Delete permanently" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete permanently?" });
    expect(await within(dialog).findByText("QTN/2026-27/001")).toBeInTheDocument();
    expect(within(dialog).getByText("2.0 KB")).toBeInTheDocument();
    expect(within(dialog).getByText("2")).toBeInTheDocument();
    expect(host.calls).toEqual([{ items: [{ kind: "document", id: issued.id }], dryRun: true }]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Back up now" }));
    expect(await within(dialog).findByText("Backup written to /t/backups/backup.zip.")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByText(/1 item\(s\) deleted permanently/)).toBeInTheDocument();
    expect(host.calls[1]).toEqual({ items: [{ kind: "document", id: issued.id }], dryRun: false });
  });

  it("asks for the typed word before emptying Trash and reports customers kept in use", async () => {
    const host = fakeHost();
    await renderTrash(host);
    fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText(/1 document\(s\), 0 customer\(s\), 2 PDF file\(s\), 2.0 KB/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Sample Customer was kept: used by QTN\/2026-27\/002/)).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "Delete permanently" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "DELET" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "DELETE" } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(await screen.findByText(/deleted permanently/)).toBeInTheDocument();
    expect(host.calls.map((call) => [call.items, call.dryRun])).toEqual([
      [null, true],
      [null, false],
    ]);
  });

  it("selects with checkboxes, filters by kind, and deletes the selection", async () => {
    const host = fakeHost();
    const { issued } = await renderTrash(host);
    expect(await screen.findByText("No customers in Trash.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "documents" } });
    expect(screen.queryByText("No customers in Trash.")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete selected (1)" }));
    await screen.findByRole("alertdialog");
    expect(host.calls[0]).toEqual({ items: [{ kind: "document", id: issued.id }], dryRun: true });
  });

  it("offers no permanent deletion outside the desktop app, and labels it in Marathi", async () => {
    await renderTrash(null, "mr");
    expect(await screen.findByText("कायमचे हटवणे फक्त डेस्कटॉप अॅपमध्ये उपलब्ध आहे.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "कायमचा हटवा" })).toBeNull();
  });
});
