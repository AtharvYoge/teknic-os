import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { createTestDatabase } from "@/test/database";
import { column, selectRows } from "./rows";
import type { SqlDatabaseOptions } from "./sql-database";
import type { SqlDatabase } from "./types";

const SCHEMA = `
  CREATE TABLE parents (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0));
  CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parents(id));
`;

function setup(options?: SqlDatabaseOptions): SqlDatabase {
  const { db, driver } = createTestDatabase(options);
  driver.exec(SCHEMA);
  return db;
}

const countRow = z.object({ n: column.integer() });
const count = async (db: SqlDatabase, table: "parents" | "children") =>
  (await selectRows(db, countRow, `SELECT COUNT(*) AS n FROM ${table}`))[0]?.n;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("SqlDatabase", () => {
  it("executes statements and returns rows as plain objects", async () => {
    const db = setup();
    const result = await db.execute("INSERT INTO parents (id, code, amount_paise) VALUES (?, ?, ?)", ["p1", "SYN-0001", 100300000]);
    expect(result.changes).toBe(1);

    const rows = await db.select("SELECT id, code, amount_paise FROM parents");
    expect(rows).toEqual([{ id: "p1", code: "SYN-0001", amount_paise: 100300000 }]);
  });

  it("commits a transaction and returns its result", async () => {
    const db = setup();
    const value = await db.transaction(async (tx) => {
      await tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
      await tx.execute("INSERT INTO children (parent_id) VALUES ('p1')");
      return "done";
    });
    expect(value).toBe("done");
    expect(await count(db, "children")).toBe(1);
  });

  it("rolls back every statement when the transaction fails", async () => {
    const db = setup();
    await expect(
      db.transaction(async (tx) => {
        await tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
        await tx.execute("INSERT INTO children (parent_id) VALUES ('missing')");
      }),
    ).rejects.toMatchObject({ code: "DB_FOREIGN_KEY_VIOLATION" });
    expect(await count(db, "parents")).toBe(0);
  });

  it("rolls back when application code throws inside the transaction", async () => {
    const db = setup();
    const failure = new AppError("VALIDATION_FAILED", "errors.validation");
    await expect(
      db.transaction(async (tx) => {
        await tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await count(db, "parents")).toBe(0);
  });

  it("does not let concurrent statements interleave with an open transaction", async () => {
    const db = setup();
    const order: string[] = [];

    const tx = db.transaction(async (t) => {
      order.push("tx:start");
      await t.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
      await sleep(10);
      order.push("tx:end");
      throw new Error("abort");
    });
    const outside = db.select("SELECT COUNT(*) AS n FROM parents").then((rows) => {
      order.push("outside");
      return rows;
    });

    await expect(tx).rejects.toBeInstanceOf(AppError);
    // The outside read waited for the rollback, so it cannot see the uncommitted row.
    expect(await outside).toEqual([{ n: 0 }]);
    expect(order).toEqual(["tx:start", "tx:end", "outside"]);
  });

  it("keeps working after a failed transaction", async () => {
    const db = setup();
    await db.transaction(() => Promise.reject(new Error("boom"))).catch(() => undefined);
    await db.transaction((tx) => tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)"));
    expect(await count(db, "parents")).toBe(1);
  });

  it("rejects use of a transaction executor after the transaction has finished", async () => {
    const db = setup();
    let leaked: Parameters<Parameters<typeof db.transaction>[0]>[0] | undefined;
    await db.transaction((tx) => {
      leaked = tx;
      return Promise.resolve();
    });
    await expect(leaked?.select("SELECT 1")).rejects.toMatchObject({ code: "DB_TRANSACTION_CLOSED" });
  });

  describe("watchdogs", () => {
    it("fails a nested transaction loudly instead of deadlocking, and rolls back the outer one", async () => {
      const db = setup({ lockTimeoutMs: 30 });
      await expect(
        db.transaction(
          async (tx) => {
            await tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
            await db.transaction((inner) => inner.execute("INSERT INTO parents VALUES ('p2', 'B', 1)"), { label: "inner" });
          },
          { label: "outer" },
        ),
      ).rejects.toMatchObject({
        code: "DB_LOCK_TIMEOUT",
        messageKey: "errors.databaseLockTimeout",
        detail: expect.stringContaining('held by "outer"') as unknown,
      });
      expect(await count(db, "parents")).toBe(0);
    });

    it("fails use of the outer database from inside a transaction", async () => {
      const db = setup({ lockTimeoutMs: 30 });
      await expect(db.transaction(() => db.select("SELECT 1"))).rejects.toMatchObject({ code: "DB_LOCK_TIMEOUT" });
      // The connection is usable afterwards.
      expect(await db.select("SELECT 1 AS one")).toEqual([{ one: 1 }]);
    });

    it("a timed-out waiter does not block the callers queued behind it", async () => {
      const db = setup({ lockTimeoutMs: 40 });
      const holder = db.transaction(async () => sleep(60));
      const early = db.select("SELECT 1 AS n");
      await sleep(20);
      const late = db.select("SELECT 2 AS n");
      await expect(early).rejects.toMatchObject({ code: "DB_LOCK_TIMEOUT" });
      await holder;
      expect(await late).toEqual([{ n: 2 }]);
    });

    it("rolls back a transaction that does slow work inside it", async () => {
      const db = setup({ transactionTimeoutMs: 20 });
      await expect(
        db.transaction(
          async (tx) => {
            await tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
            await sleep(50); // stands in for an AI call, file read or PDF render
          },
          { label: "slow-work" },
        ),
      ).rejects.toMatchObject({ code: "DB_TRANSACTION_TIMEOUT", messageKey: "errors.transactionTimeout" });
      expect(await count(db, "parents")).toBe(0);
    });

    it("refuses further statements once the time limit has passed", async () => {
      const db = setup({ transactionTimeoutMs: 20 });
      let lateStatement: Promise<unknown> | undefined;
      await db
        .transaction(async (tx) => {
          await sleep(40);
          lateStatement = tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
          await lateStatement;
        })
        .catch(() => undefined);
      await expect(lateStatement).rejects.toMatchObject({ code: "DB_TRANSACTION_TIMEOUT" });
      expect(await count(db, "parents")).toBe(0);
    });

    it("logs slow transactions that stay within the limit", async () => {
      const warn = vi.spyOn(logger, "warn");
      const db = setup({ slowTransactionMs: 5 });
      await db.transaction(() => sleep(15), { label: "slowish" });
      expect(warn).toHaveBeenCalledWith("Slow transaction", expect.objectContaining({ label: "slowish" }));
    });
  });

  describe("error mapping", () => {
    it.each([
      ["INSERT INTO parents VALUES ('p2', 'A', 1)", "DB_UNIQUE_VIOLATION", "errors.duplicate"],
      ["INSERT INTO parents VALUES ('p1', 'B', 1)", "DB_UNIQUE_VIOLATION", "errors.duplicate"],
      ["INSERT INTO parents VALUES ('p3', NULL, 1)", "DB_NOT_NULL_VIOLATION", "errors.requiredMissing"],
      ["INSERT INTO parents VALUES ('p3', 'C', -1)", "DB_CHECK_VIOLATION", "errors.invalidValue"],
      ["INSERT INTO children (parent_id) VALUES ('nope')", "DB_FOREIGN_KEY_VIOLATION", "errors.linkedRecord"],
      ["SELECT * FROM no_such_table", "DB_FAILURE", "errors.databaseFailure"],
    ])("%s → %s", async (sql, code, messageKey) => {
      const db = setup();
      await db.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
      const error = await db.execute(sql).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ code, messageKey });
      // Technical detail is kept for logs, never in the user-facing key.
      expect((error as AppError).detail).toMatch(/^\[\d+\]/);
    });
  });
});
