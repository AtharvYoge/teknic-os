import { migration0001 } from "./0001_app_settings";
import type { Migration } from "./types";

/** Ordered list of every schema migration. Append only — never edit or reorder released entries. */
export const migrations: readonly Migration[] = [migration0001];

export { getSchemaVersion, runMigrations, validateMigrations } from "./runner";
export { migrationChecksum } from "./checksum";
export type { Migration, MigrationReport } from "./types";
