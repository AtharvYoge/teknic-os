import { z } from "zod";
import { invokeCommand } from "@/core/platform";
import { DatabaseUnavailable, SqliteFailure } from "./sqlite-errors";
import type { ExecuteResult, Row, SqlDriver } from "./types";

/** Mirrors `HostError` in src-tauri/src/error.rs. */
const hostErrorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sqlite"), extendedCode: z.number().int(), message: z.string() }),
  z.object({ kind: z.enum(["unavailable", "invalidArgument", "io"]), message: z.string() }),
]);

const executeResultSchema = z.object({
  changes: z.number().int().nonnegative(),
  lastInsertRowId: z.number().int(),
});

export function toDriverError(raw: unknown): Error {
  const parsed = hostErrorSchema.safeParse(raw);
  if (!parsed.success) return new DatabaseUnavailable(`Unrecognized host error: ${String(raw)}`);
  const error = parsed.data;
  return error.kind === "sqlite"
    ? new SqliteFailure(error.extendedCode, error.message)
    : new DatabaseUnavailable(`${error.kind}: ${error.message}`);
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invokeCommand<T>(command, args);
  } catch (raw) {
    throw toDriverError(raw);
  }
}

export function createTauriDriver(): SqlDriver {
  return {
    select: (sql, params) => call<Row[]>("db_select", { sql, params }),
    execute: async (sql, params) =>
      executeResultSchema.parse(await call<ExecuteResult>("db_execute", { sql, params })),
    executeScript: async (sql) => {
      await call<null>("db_execute_script", { sql });
    },
  };
}

/** Rolls back a transaction left open by a previous webview session (crash or reload). */
export async function resetDatabaseSession(): Promise<void> {
  await call<null>("db_reset_session");
}
