import { describe, expect, it } from "vitest";
import { AppError } from "@/core/errors";
import { createTestDatabase } from "@/test/database";

const SCHEMA = `
  CREATE TABLE parents (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0));
  CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parents(id));
`;

async function setup() {
  const { db } = createTestDatabase();
  await db.executeScript(SCHEMA);
  return db;
}

const count = async (db: Awaited<ReturnType<typeof setup>>, table: string) =>
  (await db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))[0]?.n;

describe("SqlDatabase", () => {
  it("executes statements and returns rows as plain objects", async () => {
    const db = await setup();
    const result = await db.execute("INSERT INTO parents (id, code, amount_paise) VALUES (?, ?, ?)", ["p1", "SYN-0001", 100300000]);
    expect(result.changes).toBe(1);

    const rows = await db.select("SELECT id, code, amount_paise FROM parents");
    expect(rows).toEqual([{ id: "p1", code: "SYN-0001", amount_paise: 100300000 }]);
  });

  it("commits a transaction and returns its result", async () => {
    const db = await setup();
    const value = await db.transaction(async (tx) => {
      await tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
      await tx.execute("INSERT INTO children (parent_id) VALUES ('p1')");
      return "done";
    });
    expect(value).toBe("done");
    expect(await count(db, "children")).toBe(1);
  });

  it("rolls back every statement when the transaction fails", async () => {
    const db = await setup();
    await expect(
      db.transaction(async (tx) => {
        await tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
        await tx.execute("INSERT INTO children (parent_id) VALUES ('missing')");
      }),
    ).rejects.toMatchObject({ code: "DB_FOREIGN_KEY_VIOLATION" });
    expect(await count(db, "parents")).toBe(0);
  });

  it("rolls back when application code throws inside the transaction", async () => {
    const db = await setup();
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
    const db = await setup();
    const order: string[] = [];

    const tx = db.transaction(async (t) => {
      order.push("tx:start");
      await t.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
      await new Promise((resolve) => setTimeout(resolve, 10));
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
    const db = await setup();
    await db.transaction(() => Promise.reject(new Error("boom"))).catch(() => undefined);
    await db.transaction((tx) => tx.execute("INSERT INTO parents VALUES ('p1', 'A', 1)"));
    expect(await count(db, "parents")).toBe(1);
  });

  it("rejects use of a transaction executor after the transaction has finished", async () => {
    const db = await setup();
    let leaked: Parameters<Parameters<typeof db.transaction>[0]>[0] | undefined;
    await db.transaction(async (tx) => {
      leaked = tx;
    });
    expect(() => leaked?.select("SELECT 1")).toThrow(expect.objectContaining({ code: "DB_TRANSACTION_CLOSED" }));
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
      const db = await setup();
      await db.execute("INSERT INTO parents VALUES ('p1', 'A', 1)");
      const error = await db.execute(sql).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ code, messageKey });
      // Technical detail is kept for logs, never in the user-facing key.
      expect((error as AppError).detail).toMatch(/^\[\d+\]/);
    });
  });
});
