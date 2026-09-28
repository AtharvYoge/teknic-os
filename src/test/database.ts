import { afterEach } from "vitest";
import { createSqlDatabase, type SqlDatabase, type SqlDatabaseOptions } from "@/core/database";
import { createNodeDriver, type NodeDriver } from "@/core/database/node-driver";

/** The production migrations (owned and applied by the Rust host), loaded as plain SQL. */
const migrationFiles = import.meta.glob<string>("/src-tauri/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

export const migrationSql: readonly string[] = Object.keys(migrationFiles)
  .sort()
  .map((file) => migrationFiles[file] ?? "");

const open: NodeDriver[] = [];
afterEach(() => {
  while (open.length) open.pop()?.close();
});

/** Fresh in-memory SQLite with production pragmas, closed automatically after each test. */
export function createTestDatabase(options?: SqlDatabaseOptions): { db: SqlDatabase; driver: NodeDriver } {
  const driver = createNodeDriver();
  open.push(driver);
  return { db: createSqlDatabase(driver, options), driver };
}

/** Fresh database with the same schema the Rust host produces. */
export function createMigratedDatabase(): SqlDatabase {
  const { db, driver } = createTestDatabase();
  for (const sql of migrationSql) driver.exec(sql);
  return db;
}
