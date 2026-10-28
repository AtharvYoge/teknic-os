/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { SyncPage } from "./SyncPage";

const getSyncStatus = vi.fn();
const joinPairing = vi.fn();
const startPairing = vi.fn();
const resolveSyncItem = vi.fn();

vi.mock("@/core/platform/sync", () => ({
  getSyncStatus: (): unknown => getSyncStatus(),
  syncNow: (): unknown => Promise.resolve(),
  startPairing: (): unknown => startPairing(),
  cancelPairing: (): unknown => Promise.resolve(),
  joinPairing: (address: string, code: string): unknown => joinPairing(address, code),
  unpairDevice: (): unknown => Promise.resolve(),
  resolveSyncItem: (kind: string, id: number): unknown => resolveSyncItem(kind, id),
  onSyncChanged: () => () => undefined,
  SyncFailure: class SyncFailure extends Error {
    readonly code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  },
}));

const base = {
  deviceId: "dev-a",
  deviceName: "Sample Office PC",
  port: 47321,
  syncing: false,
  lastSyncAt: null,
  lastError: null,
  pairingCode: null,
  pairingSecondsLeft: null,
  pairingResult: null,
  peers: [],
  discovered: [{ deviceId: "dev-b", name: "Sample Shop Mac", address: "192.0.2.10:47321" }],
  problems: [],
  conflicts: [],
  backupPath: null,
};

async function page(language: "en" | "mr") {
  const i18n = await createI18n(language);
  render(
    <I18nextProvider i18n={i18n}>
      <SyncPage />
    </I18nextProvider>,
  );
}

describe("Sync page", () => {
  beforeEach(() => {
    getSyncStatus.mockReset();
    joinPairing.mockReset();
    startPairing.mockReset();
    resolveSyncItem.mockReset();
  });

  it("pairs with a computer found on the network using its code", async () => {
    getSyncStatus.mockResolvedValue(base);
    joinPairing.mockResolvedValue("dev-b");
    await page("en");
    expect(await screen.findByText("Sample Office PC")).toBeTruthy();
    expect(screen.getByText("No computer is paired yet.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Sample Shop Mac" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Pairing code" }), "12a3456");
    await userEvent.click(screen.getByRole("button", { name: "Pair" }));
    expect(joinPairing).toHaveBeenCalledWith("192.0.2.10:47321", "123456");
    expect(await screen.findByText("Paired. The first sync starts now.")).toBeTruthy();
  });

  it("shows the pairing code and a wrong-code error", async () => {
    getSyncStatus.mockResolvedValue({ ...base, pairingCode: "481516", pairingSecondsLeft: 170 });
    await page("en");
    expect(await screen.findByText("481516")).toBeTruthy();
    joinPairing.mockRejectedValue(new (await import("@/core/platform/sync")).SyncFailure("pairingFailed"));
    await userEvent.type(screen.getByLabelText("Address of the other computer"), "192.0.2.10:47321");
    await userEvent.type(screen.getByRole("textbox", { name: "Pairing code" }), "000000");
    await userEvent.click(screen.getByRole("button", { name: "Pair" }));
    expect(await screen.findAllByText(/Pairing failed/)).toHaveLength(1);
  });

  it("lists conflicts and duplicate numbers in Marathi and marks them reviewed", async () => {
    getSyncStatus.mockResolvedValue({
      ...base,
      peers: [
        {
          deviceId: "dev-b",
          name: "Sample Shop Mac",
          address: null,
          online: true,
          pairedAt: "2030-04-01T00:00:00.000Z",
          lastSyncAt: "2030-04-01T05:00:00.000Z",
          lastError: null,
        },
      ],
      conflicts: [{ id: 3, tbl: "document_versions", pk: "[]", keptOrigin: "dev-a", detectedAt: "2030-04-01T05:00:00.000Z" }],
      problems: [
        { id: 4, kind: "duplicate_number", tbl: "documents", pk: "[]", detail: "QUOTATION QTN/2030-31/001", createdAt: "2030-04-01T05:00:00.000Z" },
      ],
    });
    resolveSyncItem.mockResolvedValue(undefined);
    await page("mr");
    expect(await screen.findByText("तपासणी आवश्यक")).toBeTruthy();
    expect(screen.getByText(/QTN\/2030-31\/001/)).toBeTruthy();
    const [markReviewed] = screen.getAllByRole("button", { name: "तपासले म्हणून नोंदवा" });
    if (!markReviewed) throw new Error("mark reviewed button missing");
    await userEvent.click(markReviewed);
    expect(resolveSyncItem).toHaveBeenCalledWith("conflict", 3);
  });
});
