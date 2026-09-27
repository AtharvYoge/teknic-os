/**
 * Values that cross the database boundary.
 * No booleans (store 0/1), no floats for money (store integer paise), no bigint (amounts fit in 2^53).
 */
export type SqlValue = string | number | null;
export type SqlParams = readonly SqlValue[];
export type Row = Record<string, SqlValue>;

export interface ExecuteResult {
  changes: number;
  lastInsertRowId: number;
}

/** Statement-level operations. Positional `?` parameters only. */
export interface SqlExecutor {
  /**
   * Rows are returned as plain objects keyed by column name. The type parameter is an unchecked
   * assertion: repositories own their SQL and are responsible for matching it.
   */
  select<T = Row>(sql: string, params?: SqlParams): Promise<T[]>;
  execute(sql: string, params?: SqlParams): Promise<ExecuteResult>;
  /** Runs several `;`-separated statements without parameters (migrations only). */
  executeScript(sql: string): Promise<void>;
}

export interface SqlDatabase extends SqlExecutor {
  /**
   * Runs `fn` inside `BEGIN IMMEDIATE … COMMIT`, rolling back on any error.
   * All other database access waits until the transaction finishes, so inside `fn`
   * use only the `tx` executor — calling the outer database from `fn` would deadlock.
   */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

/** Raw connection access implemented per platform (Tauri IPC, node:sqlite in tests). */
export interface SqlDriver {
  select(sql: string, params: SqlParams): Promise<Row[]>;
  execute(sql: string, params: SqlParams): Promise<ExecuteResult>;
  executeScript(sql: string): Promise<void>;
}
