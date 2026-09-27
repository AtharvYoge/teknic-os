export interface Migration {
  /** Contiguous, starting at 1. Never renumber a released migration. */
  readonly version: number;
  /** snake_case, matches the file name without the numeric prefix. */
  readonly name: string;
  /**
   * Plain SQL, executed inside a transaction by the runner.
   * Must not contain its own BEGIN/COMMIT, and must not rely on toggling PRAGMA foreign_keys.
   */
  readonly sql: string;
}

export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
  applied_at: string;
}

export interface MigrationReport {
  /** Schema version after the run. */
  currentVersion: number;
  /** Migrations applied during this run (empty when already up to date). */
  applied: readonly Migration[];
}
