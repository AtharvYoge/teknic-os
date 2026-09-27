import { AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import type { SqlDatabase } from "../types";
import { migrationChecksum } from "./checksum";
import type { AppliedMigration, Migration, MigrationReport } from "./types";

const CREATE_MIGRATIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    checksum   TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );
`;

const NAME_PATTERN = /^[a-z0-9]+(_[a-z0-9]+)*$/;

function invalid(detail: string): AppError {
  return new AppError("MIGRATION_INVALID_SEQUENCE", "errors.migrationInvalid", { detail });
}

/** Rejects a migration list that is not 1..n, has bad names, or empty SQL. Programming errors, caught by tests. */
export function validateMigrations(migrations: readonly Migration[]): void {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw invalid(`Expected version ${index + 1} at position ${index}, found ${migration.version}.`);
    }
    if (!NAME_PATTERN.test(migration.name)) {
      throw invalid(`Migration ${migration.version} has an invalid name "${migration.name}".`);
    }
    if (migration.sql.trim() === "") {
      throw invalid(`Migration ${migration.version} has no SQL.`);
    }
  });
}

export async function getSchemaVersion(db: SqlDatabase): Promise<number> {
  const rows = await db.select<{ version: number | null }>(
    "SELECT MAX(version) AS version FROM schema_migrations",
  );
  return rows[0]?.version ?? 0;
}

function verifyApplied(applied: readonly AppliedMigration[], migrations: readonly Migration[]): void {
  applied.forEach((record, index) => {
    const known = migrations[record.version - 1];
    if (!known) {
      throw new AppError("MIGRATION_SCHEMA_NEWER", "errors.migrationNewerSchema", {
        detail: `Database has migration ${record.version} (${record.name}); this build knows ${migrations.length}.`,
        params: { databaseVersion: record.version, appVersion: migrations.length },
      });
    }
    if (record.version !== index + 1) {
      throw invalid(`Applied migrations are not contiguous: found ${record.version} at position ${index}.`);
    }
    if (record.checksum !== migrationChecksum(known.sql)) {
      throw new AppError("MIGRATION_CHECKSUM_MISMATCH", "errors.migrationChecksum", {
        detail: `Migration ${record.version} (${record.name}) was modified after it was applied.`,
        params: { version: record.version },
      });
    }
  });
}

/**
 * Brings the database up to the latest schema. Each pending migration is applied atomically
 * together with its schema_migrations record.
 */
export async function runMigrations(db: SqlDatabase, migrations: readonly Migration[]): Promise<MigrationReport> {
  validateMigrations(migrations);
  await db.executeScript(CREATE_MIGRATIONS_TABLE);

  const applied = await db.select<AppliedMigration>(
    "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version",
  );
  verifyApplied(applied, migrations);

  const pending = migrations.slice(applied.length);
  for (const migration of pending) {
    try {
      await db.transaction(async (tx) => {
        await tx.executeScript(migration.sql);
        await tx.execute(
          "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
          [migration.version, migration.name, migrationChecksum(migration.sql), new Date().toISOString()],
        );
      });
      logger.info("Applied migration", { version: migration.version, name: migration.name });
    } catch (error) {
      throw new AppError("MIGRATION_FAILED", "errors.migrationFailed", {
        detail: `Migration ${migration.version} (${migration.name}) failed.`,
        params: { version: migration.version },
        cause: error,
      });
    }
  }

  return { currentVersion: migrations.length, applied: pending };
}
