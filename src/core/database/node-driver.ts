import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { SqliteFailure } from "./sqlite-errors";
import type { Row, SqlDriver, SqlParams } from "./types";

/**
 * Test driver backed by Node's built-in SQLite. Applies the same pragmas as the Rust host
 * (src-tauri/src/database/connection.rs) so constraints behave identically. It does not
 * reproduce the host's authorizer; those protections are tested in Rust against the bundled SQLite.
 */
export interface NodeDriver extends SqlDriver {
  /** Runs a multi-statement script (test schema setup only; the app has no such capability). */
  exec(sql: string): void;
  close(): void;
}

function wrap<T>(operation: () => T): Promise<T> {
  try {
    return Promise.resolve(operation());
  } catch (error) {
    const e = error as { code?: unknown; errcode?: unknown; message?: unknown };
    if (e.code === "ERR_SQLITE_ERROR" && typeof e.errcode === "number") {
      return Promise.reject(new SqliteFailure(e.errcode, String(e.message)));
    }
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

const bind = (params: SqlParams): SQLInputValue[] => [...params];

export function createNodeDriver(path = ":memory:"): NodeDriver {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  return {
    select: (sql, params) => wrap(() => db.prepare(sql).all(...bind(params)).map((row): Row => ({ ...row }) as Row)),
    execute: (sql, params) =>
      wrap(() => {
        const result = db.prepare(sql).run(...bind(params));
        return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
      }),
    exec: (sql) => {
      db.exec(sql);
    },
    close: () => {
      db.close();
    },
  };
}
