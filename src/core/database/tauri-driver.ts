import { z } from "zod";
import { invokeCommand } from "@/core/platform";
import { hostErrorSchema } from "@/core/platform/host-error";
import { DatabaseUnavailable, SqliteFailure } from "./sqlite-errors";
import type { SqlDriver } from "./types";

const rowsSchema = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])));

const executeResultSchema = z.object({
  changes: z.int().nonnegative(),
  lastInsertRowId: z.int(),
});

export function toDriverError(raw: unknown): Error {
  const parsed = hostErrorSchema.safeParse(raw);
  if (!parsed.success) return new DatabaseUnavailable(`Unrecognized host error: ${JSON.stringify(raw)}`);
  const error = parsed.data;
  return error.kind === "sqlite"
    ? new SqliteFailure(error.extendedCode, error.message)
    : new DatabaseUnavailable(`${error.kind}: ${error.message}`);
}

async function call(command: string, args?: Record<string, unknown>): Promise<unknown> {
  try {
    return await invokeCommand<unknown>(command, args);
  } catch (raw) {
    throw toDriverError(raw);
  }
}

/** Data access only. The host connection rejects DDL, ATTACH, VACUUM and pragma writes. */
export function createTauriDriver(): SqlDriver {
  return {
    select: async (sql, params) => rowsSchema.parse(await call("db_select", { sql, params })),
    execute: async (sql, params) => executeResultSchema.parse(await call("db_execute", { sql, params })),
  };
}

/** Rolls back a transaction left open by a previous webview session (crash or reload). */
export async function resetDatabaseSession(): Promise<void> {
  await call("db_reset_session");
}
