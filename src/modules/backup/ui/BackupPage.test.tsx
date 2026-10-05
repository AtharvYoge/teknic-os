/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { BackupPage } from "./BackupPage";

const createBusinessBackup = vi.fn();
const inspectBusinessBackup = vi.fn();
const restoreBusinessBackup = vi.fn();

vi.mock("@/core/platform/backup", () => ({
  createBusinessBackup: (destination: string): unknown => createBusinessBackup(destination),
  inspectBusinessBackup: (path: string): unknown => inspectBusinessBackup(path),
  restoreBusinessBackup: (path: string): unknown => restoreBusinessBackup(path),
  BackupFailure: class BackupFailure extends Error {
    readonly code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  },
}));

const inspected = {
  compatibility: "compatible" as const,
  manifest: {
    formatVersion: 1,
    applicationVersion: "0.1.0",
    schemaVersion: 7,
    createdAt: "2026-10-05T10:00:00.000Z",
    databaseSha256: "abc",
    components: ["database", "generated", "originals", "documents"],
    historicalSourceFilesIncluded: false,
    historicalSourceNote: "external",
    completeness: "complete",
    fileCount: 2,
    totalBytes: 4096,
    files: [],
  },
};

async function page(language: "en" | "mr") {
  const i18n = await createI18n(language);
  render(
    <I18nextProvider i18n={i18n}>
      <BackupPage />
    </I18nextProvider>,
  );
}

describe("Backup page", () => {
  beforeEach(() => {
    createBusinessBackup.mockReset();
    inspectBusinessBackup.mockReset();
    restoreBusinessBackup.mockReset();
  });

  it("creates a backup and shows the result in English", async () => {
    createBusinessBackup.mockResolvedValue({
      path: "D:\\TEKNIC-OS-BACKUP-20261005T100000Z-000",
      createdAt: "2026-10-05T10:00:00.000Z",
      schemaVersion: 7,
      fileCount: 2,
      totalBytes: 4096,
      integrity: "ok",
    });
    const user = userEvent.setup();
    await page("en");
    await user.type(screen.getByLabelText("Save backup in"), "D:\\Backups");
    await user.click(screen.getByRole("button", { name: "Create backup" }));
    expect(createBusinessBackup).toHaveBeenCalledWith("D:\\Backups");
    expect(await screen.findByText("D:\\TEKNIC-OS-BACKUP-20261005T100000Z-000")).toBeInTheDocument();
    expect(screen.getByText("Checked")).toBeInTheDocument();
    expect(screen.getByText("A backup is not encrypted. Keep it on a drive you control.")).toBeInTheDocument();
  });

  it("requires confirmation before replacing company data", async () => {
    inspectBusinessBackup.mockResolvedValue(inspected);
    restoreBusinessBackup.mockResolvedValue({ schemaVersion: 7, migratedFrom: null, safetyBackup: "C:\\safety", integrity: "ok" });
    const user = userEvent.setup();
    await page("en");
    await user.type(screen.getByLabelText("Backup folder"), "D:\\TEKNIC-OS-BACKUP-20261005T100000Z-000");
    await user.click(screen.getByRole("button", { name: "Check backup" }));
    expect(await screen.findByText("This backup can be restored.")).toBeInTheDocument();
    expect(screen.getByText("database, generated, originals, documents")).toBeInTheDocument();
    expect(screen.getByText(/Original historical files stay where they were imported/)).toBeInTheDocument();
    const replace = screen.getByRole("button", { name: "Replace company data" });
    expect(replace).toBeDisabled();
    await user.click(screen.getByRole("checkbox"));
    expect(replace).toBeEnabled();
    await user.click(replace);
    expect(restoreBusinessBackup).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Restore finished. TEKNIC OS will reload.")).toBeInTheDocument();
  });

  it("shows the same controls in Marathi", async () => {
    const user = userEvent.setup();
    await page("mr");
    expect(screen.getByRole("heading", { level: 1, name: "बॅकअप" })).toBeInTheDocument();
    expect(screen.getByText("बॅकअप एन्क्रिप्ट केलेला नाही. तो तुमच्या ताब्यातील ड्राइव्हवर ठेवा.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "बॅकअप तयार करा" })).toBeDisabled();
    await user.type(screen.getByLabelText("बॅकअप इथे ठेवा"), "D:\\Backups");
    expect(screen.getByRole("button", { name: "बॅकअप तयार करा" })).toBeEnabled();
  });
});
