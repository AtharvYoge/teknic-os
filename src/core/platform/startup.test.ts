import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommand = vi.fn<(command: string) => Promise<unknown>>();
vi.mock("./tauri", () => ({ invokeCommand: (command: string) => invokeCommand(command) }));

const { getStartupStatus } = await import("./startup");

const paths = {
  root: "C:\\ProgramData\\TEKNIC OS",
  data: "C:\\ProgramData\\TEKNIC OS\\data",
  databaseFile: "C:\\ProgramData\\TEKNIC OS\\data\\teknic.db",
  documents: "C:\\ProgramData\\TEKNIC OS\\documents",
  originals: "C:\\ProgramData\\TEKNIC OS\\originals",
  generated: "C:\\ProgramData\\TEKNIC OS\\generated",
  backups: "C:\\ProgramData\\TEKNIC OS\\backups",
  logs: "C:\\Users\\staff\\AppData\\Local\\com.teknic.os\\logs",
  rootSource: "default",
};

describe("getStartupStatus", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("returns the host's startup report", async () => {
    const report = { paths, schemaVersion: 2, appliedMigrations: [2], preMigrationBackup: "C:\\…\\teknic-v1-to-v2.db" };
    invokeCommand.mockResolvedValue(report);
    expect(await getStartupStatus()).toEqual(report);
    expect(invokeCommand).toHaveBeenCalledWith("startup_status");
  });

  it.each([
    ["storage", "STORAGE_UNAVAILABLE", "errors.storageUnavailable"],
    ["database", "DB_UNAVAILABLE", "errors.databaseUnavailable"],
    ["integrityCheck", "DB_INTEGRITY_FAILED", "errors.databaseIntegrity"],
    ["backup", "DB_BACKUP_FAILED", "errors.backupFailed"],
    ["migrationInvalid", "MIGRATION_INVALID_SEQUENCE", "errors.migrationInvalid"],
    ["migrationChecksum", "MIGRATION_CHECKSUM_MISMATCH", "errors.migrationChecksum"],
    ["schemaNewer", "MIGRATION_SCHEMA_NEWER", "errors.migrationNewerSchema"],
    ["migrationFailed", "MIGRATION_FAILED", "errors.migrationFailed"],
    ["dataFolderConflict", "DATA_FOLDER_CONFLICT", "errors.dataFolderConflict"],
  ])("maps a %s failure to %s", async (stage, code, messageKey) => {
    invokeCommand.mockRejectedValue({ kind: "startup", stage, message: "technical detail" });
    await expect(getStartupStatus()).rejects.toMatchObject({ code, messageKey, detail: "technical detail" });
  });

  it("passes the paths the host names on to the error screen", async () => {
    invokeCommand.mockRejectedValue({
      kind: "startup",
      stage: "migrationChecksum",
      message: "migration 1 was modified (database: /Volumes/Example/data/teknic.db)",
      paths: ["/Volumes/Example/data/teknic.db"],
    });
    await expect(getStartupStatus()).rejects.toMatchObject({
      code: "MIGRATION_CHECKSUM_MISMATCH",
      params: { paths: "/Volumes/Example/data/teknic.db" },
    });
  });

  it("treats an unrecognized failure as database unavailable", async () => {
    invokeCommand.mockRejectedValue("bridge broke");
    await expect(getStartupStatus()).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });
  });
});
