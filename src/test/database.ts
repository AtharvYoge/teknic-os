import { afterEach } from "vitest";
import { createSqlDatabase, migrations, runMigrations, type SqlDatabase } from "@/core/database";
import { createNodeDriver, type NodeDriver } from "@/core/database/node-driver";

const open: NodeDriver[] = [];
afterEach(() => {
  while (open.length) open.pop()?.close();
});

/** Fresh in-memory SQLite with production pragmas, closed automatically after each test. */
export function createTestDatabase(): { db: SqlDatabase; driver: NodeDriver } {
  const driver = createNodeDriver();
  open.push(driver);
  return { db: createSqlDatabase(driver), driver };
}

/** Fresh database migrated to the latest schema. */
export async function createMigratedDatabase(): Promise<SqlDatabase> {
  const { db } = createTestDatabase();
  await runMigrations(db, migrations);
  return db;
}
