import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSqlDatabase } from "./sql-database";

const invokeCommand = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();
vi.mock("@/core/platform", () => ({ invokeCommand: (...args: Parameters<typeof invokeCommand>) => invokeCommand(...args) }));

const { createTauriDriver, resetDatabaseSession } = await import("./tauri-driver");

describe("Tauri driver", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("maps select and execute calls onto host commands", async () => {
    invokeCommand.mockImplementation((command) =>
      Promise.resolve(
        command === "db_select" ? [{ k: "ui.language" }] : command === "db_execute" ? { changes: 1, lastInsertRowId: 7 } : null,
      ),
    );
    const driver = createTauriDriver();

    expect(await driver.select("SELECT k FROM t WHERE a = ?", [1])).toEqual([{ k: "ui.language" }]);
    expect(await driver.execute("DELETE FROM t", [])).toEqual({ changes: 1, lastInsertRowId: 7 });
    await resetDatabaseSession();

    expect(invokeCommand.mock.calls).toEqual([
      ["db_select", { sql: "SELECT k FROM t WHERE a = ?", params: [1] }],
      ["db_execute", { sql: "DELETE FROM t", params: [] }],
      ["db_reset_session", undefined],
    ]);
  });

  it("rejects malformed rows from the host instead of trusting them", async () => {
    invokeCommand.mockResolvedValue([{ k: { nested: true } }]);
    await expect(createTauriDriver().select("SELECT k FROM t", [])).rejects.toThrow();
  });

  it("reports a statement refused by the host connection as not allowed", async () => {
    invokeCommand.mockRejectedValue({ kind: "sqlite", extendedCode: 23, message: "not authorized" });
    const db = createSqlDatabase(createTauriDriver());
    await expect(db.execute("DROP TABLE t")).rejects.toMatchObject({ code: "DB_NOT_ALLOWED", messageKey: "errors.databaseFailure" });
  });

  it("turns a host SQLite error into a human-readable AppError", async () => {
    invokeCommand.mockRejectedValue({ kind: "sqlite", extendedCode: 2067, message: "UNIQUE constraint failed: invoices.number" });
    const db = createSqlDatabase(createTauriDriver());

    await expect(db.execute("INSERT …")).rejects.toMatchObject({ code: "DB_UNIQUE_VIOLATION", messageKey: "errors.duplicate" });
  });

  it.each([{ kind: "unavailable", message: "database not open" }, "some string from the bridge", undefined])(
    "reports %j as database unavailable",
    async (raw) => {
      invokeCommand.mockRejectedValue(raw);
      const db = createSqlDatabase(createTauriDriver());
      await expect(db.select("SELECT 1")).rejects.toMatchObject({ code: "DB_UNAVAILABLE", messageKey: "errors.databaseUnavailable" });
    },
  );

  it("issues BEGIN/COMMIT around a transaction over the same channel", async () => {
    invokeCommand.mockImplementation((command) => Promise.resolve(command === "db_execute" ? { changes: 0, lastInsertRowId: 0 } : []));
    const db = createSqlDatabase(createTauriDriver());
    await db.transaction((tx) => tx.execute("UPDATE t SET a = 1"));

    expect(invokeCommand.mock.calls.map(([, args]) => args?.["sql"])).toEqual(["BEGIN IMMEDIATE", "UPDATE t SET a = 1", "COMMIT"]);
  });
});
