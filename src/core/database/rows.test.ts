import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createTestDatabase } from "@/test/database";
import { column, parseRow, selectOptional, selectRows } from "./rows";

describe("row mapping", () => {
  const lineRow = z.object({
    id: column.text(),
    amount_paise: column.paise(),
    quantity_milli: column.milli(),
    gst_bp: column.basisPoints(),
    is_active: column.boolean(),
    meta: column.json(z.object({ source: z.string() })),
  });

  const valid = { id: "l1", amount_paise: 85000000, quantity_milli: 1000, gst_bp: 1800, is_active: 1, meta: '{"source":"test"}' };

  it("maps stored columns to domain values", () => {
    expect(parseRow(lineRow, valid, "test")).toEqual({
      id: "l1",
      amount_paise: 85000000,
      quantity_milli: 1000,
      gst_bp: 1800,
      is_active: true,
      meta: { source: "test" },
    });
  });

  it.each([
    ["money stored as a float", { amount_paise: 850000.5 }],
    ["money stored as text", { amount_paise: "85000000" }],
    ["a boolean that is not 0/1", { is_active: 2 }],
    ["a negative rate", { gst_bp: -1 }],
    ["invalid JSON", { meta: "{broken" }],
    ["JSON of the wrong shape", { meta: '{"other":1}' }],
    ["a missing column", { id: undefined }],
  ])("rejects %s with a loud, logged error", (_label, override) => {
    const row = { ...valid, ...override } as Record<string, string | number | null>;
    expect(() => parseRow(lineRow, row, "SELECT … FROM lines")).toThrow(
      expect.objectContaining({ code: "DB_ROW_INVALID", messageKey: "errors.databaseFailure" }) as Error,
    );
  });

  it("selectRows and selectOptional validate what the database returns", async () => {
    const { db, driver } = createTestDatabase();
    driver.exec("CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER NOT NULL); INSERT INTO t VALUES ('a', 1), ('b', 2);");
    const row = z.object({ id: column.text(), n: column.integer() });

    expect(await selectRows(db, row, "SELECT id, n FROM t ORDER BY id")).toEqual([
      { id: "a", n: 1 },
      { id: "b", n: 2 },
    ]);
    expect(await selectOptional(db, row, "SELECT id, n FROM t WHERE id = ?", ["b"])).toEqual({ id: "b", n: 2 });
    expect(await selectOptional(db, row, "SELECT id, n FROM t WHERE id = ?", ["zzz"])).toBeNull();
    await expect(selectOptional(db, row, "SELECT id, n FROM t")).rejects.toMatchObject({ code: "DB_ROW_INVALID" });
    await expect(selectRows(db, row, "SELECT id, 'x' AS n FROM t")).rejects.toMatchObject({ code: "DB_ROW_INVALID" });
  });
});
