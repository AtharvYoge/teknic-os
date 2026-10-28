// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/core/errors";
import { createI18n } from "@/i18n";
import { StartupErrorScreen } from "./StartupScreens";

const APP_FOLDER = "/Volumes/Example/Application Support/com.example.fake";
const OLD_FOLDER = "/Volumes/Example/Shared/TEKNIC OS";

async function show(language: "en" | "mr", error: AppError) {
  const i18n = await createI18n(language);
  render(
    <I18nextProvider i18n={i18n}>
      <StartupErrorScreen error={error} onRetry={vi.fn()} />
    </I18nextProvider>,
  );
}

describe("StartupErrorScreen", () => {
  it("names the database file when a migration checksum does not match", async () => {
    const file = `${APP_FOLDER}/data/teknic.db`;
    await show("en", new AppError("MIGRATION_CHECKSUM_MISMATCH", "errors.migrationChecksum", { params: { paths: file } }));
    expect(screen.getByText(/does not match this version/)).toBeTruthy();
    expect(screen.getByText("Location")).toBeTruthy();
    expect(screen.getByText(file)).toBeTruthy();
  });

  it("explains data found in two folders and lists both, in Marathi", async () => {
    const error = new AppError("DATA_FOLDER_CONFLICT", "errors.dataFolderConflict", {
      params: { paths: `${APP_FOLDER}\n${OLD_FOLDER}` },
    });
    await show("mr", error);
    expect(screen.getByText(/दोन फोल्डरमध्ये कंपनीचा डेटा/)).toBeTruthy();
    expect(screen.getByText("ठिकाण")).toBeTruthy();
    expect(screen.getByText(APP_FOLDER)).toBeTruthy();
    expect(screen.getByText(OLD_FOLDER)).toBeTruthy();
  });

  it("shows no location block when the host named no path", async () => {
    await show("en", new AppError("DB_UNAVAILABLE", "errors.databaseUnavailable"));
    expect(screen.queryByText("Location")).toBeNull();
  });
});
