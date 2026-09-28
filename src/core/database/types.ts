/**
 * Values that cross the database boundary.
 * No booleans (store 0/1), no floats for money (store integer paise), no bigint (amounts fit in 2^53).
 */
export type SqlValue = string | number | null;
export type SqlParams = readonly SqlValue[];
/** A raw row. Untrusted until mapped through a row schema (see `rows.ts`). */
export type Row = Readonly<Record<string, SqlValue>>;

export interface ExecuteResult {
  changes: number;
  lastInsertRowId: number;
}

/**
 * Statement-level operations. Positional `?` parameters only.
 *
 * Inside a transaction this is the `tx` handle. Code that receives an executor must use only it
 * and must never open its own transaction: the caller (the application service) owns the
 * unit of work.
 */
export interface SqlExecutor {
  /** Raw rows. Repositories map them with `selectRows` / `selectOptional`, never with type assertions. */
  select(sql: string, params?: SqlParams): Promise<Row[]>;
  execute(sql: string, params?: SqlParams): Promise<ExecuteResult>;
}

export interface TransactionOptions {
  /** Shown in logs and watchdog errors, e.g. "settings.set". */
  label?: string;
}

export interface SqlDatabase extends SqlExecutor {
  /**
   * Runs `fn` as one unit of work inside `BEGIN IMMEDIATE … COMMIT`, rolling back on any error.
   *
   * Rules (see ARCHITECTURE.md → Transactions):
   * - Only application services call this. Repositories and domain helpers receive `tx`.
   * - Inside `fn` use only `tx`. Calling the outer database, or opening a nested transaction,
   *   waits for the lock held by this transaction; the lock-wait watchdog then fails it loudly.
   * - No slow work inside `fn`: no AI calls, file reads, OCR, PDF rendering or network. Prepare
   *   inputs before, run side effects after. Transactions exceeding the time limit are rolled back.
   */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>, options?: TransactionOptions): Promise<T>;
}

/** Raw connection access implemented per platform (Tauri IPC, node:sqlite in tests). */
export interface SqlDriver {
  select(sql: string, params: SqlParams): Promise<Row[]>;
  execute(sql: string, params: SqlParams): Promise<ExecuteResult>;
}
