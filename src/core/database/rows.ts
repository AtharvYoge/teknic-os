import { z } from "zod";
import { AppError } from "@/core/errors";
import type { Row, SqlExecutor, SqlParams } from "./types";

/**
 * Row mapping convention (DATABASE.md → Row mapping).
 *
 * Every row read from SQLite is parsed by a zod schema that describes the SELECTed columns in
 * their stored form. The schema may transform (0/1 → boolean, JSON text → object) so the rest of
 * the application receives domain values. Type assertions on raw rows are not allowed.
 */
export const column = {
  text: () => z.string(),
  /** Any safe integer (ids, counts, versions). */
  integer: () => z.int(),
  /** Money in paise: a safe integer, never a float. */
  paise: () => z.int(),
  /** Quantities in milli-units (1 No = 1000). */
  milli: () => z.int(),
  /** Rates in basis points (18% = 1800). */
  basisPoints: () => z.int().min(0).max(1_000_000),
  /** SQLite has no boolean: 0/1 in storage, boolean in the domain. */
  boolean: () => z.union([z.literal(0), z.literal(1)]).transform((value) => value === 1),
  /** ISO-8601 UTC timestamp as written by strftime('%Y-%m-%dT%H:%M:%fZ'). */
  timestamp: () => z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/),
  /** Calendar date (business date, no time zone): YYYY-MM-DD. */
  date: () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** JSON stored as TEXT, parsed and then validated by `schema`. */
  json: <S extends z.ZodType>(schema: S) =>
    z
      .string()
      .transform((text, ctx) => {
        try {
          return JSON.parse(text) as unknown;
        } catch {
          ctx.addIssue({ code: "custom", message: "stored JSON is not valid" });
          return z.NEVER;
        }
      })
      .pipe(schema),
} as const;

export type RowSchema = z.ZodType<unknown, Row>;

function invalidRow(context: string, error: z.ZodError): AppError {
  return new AppError("DB_ROW_INVALID", "errors.databaseFailure", {
    detail: `${context}: stored row does not match its schema: ${z.prettifyError(error)}`,
    cause: error,
  });
}

/** Parses one raw row. A mismatch is a data or programming error, reported loudly. */
export function parseRow<S extends RowSchema>(schema: S, row: Row, context: string): z.output<S> {
  const parsed = schema.safeParse(row);
  if (!parsed.success) throw invalidRow(context, parsed.error);
  return parsed.data;
}

export async function selectRows<S extends RowSchema>(
  db: SqlExecutor,
  schema: S,
  sql: string,
  params: SqlParams = [],
): Promise<z.output<S>[]> {
  const rows = await db.select(sql, params);
  return rows.map((row) => parseRow(schema, row, sql));
}

/** Zero or one row. More than one row is an error (the query is missing a unique condition). */
export async function selectOptional<S extends RowSchema>(
  db: SqlExecutor,
  schema: S,
  sql: string,
  params: SqlParams = [],
): Promise<z.output<S> | null> {
  const rows = await db.select(sql, params);
  if (rows.length > 1) {
    throw new AppError("DB_ROW_INVALID", "errors.databaseFailure", {
      detail: `${sql}: expected at most one row, got ${rows.length}.`,
    });
  }
  const [row] = rows;
  return row === undefined ? null : parseRow(schema, row, sql);
}
