import { AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { toDatabaseError } from "./sqlite-errors";
import type { SqlDatabase, SqlDriver, SqlExecutor, SqlParams } from "./types";

export interface SqlDatabaseOptions {
  /** How long a caller may wait for the connection before failing with DB_LOCK_TIMEOUT. */
  lockTimeoutMs?: number;
  /** Transactions running longer than this are rolled back with DB_TRANSACTION_TIMEOUT. */
  transactionTimeoutMs?: number;
  /** Transactions running longer than this are logged as slow. */
  slowTransactionMs?: number;
}

export const DEFAULT_DATABASE_OPTIONS: Required<SqlDatabaseOptions> = {
  lockTimeoutMs: 15_000,
  transactionTimeoutMs: 10_000,
  slowTransactionMs: 1_000,
};

interface Waiter {
  label: string;
  grant: () => void;
}

/**
 * FIFO lock over the single connection, with a lock-wait watchdog.
 *
 * A nested transaction (or a call to the outer database from inside a transaction) waits for a
 * lock its own caller holds and would hang forever. Instead the waiter fails with DB_LOCK_TIMEOUT,
 * naming the holder, and the outer transaction rolls back.
 */
class ConnectionLock {
  private holder: string | null = null;
  private readonly queue: Waiter[] = [];

  constructor(private readonly timeoutMs: number) {}

  acquire(label: string): Promise<() => void> {
    if (this.holder === null) {
      this.holder = label;
      return Promise.resolve(this.releaser());
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        label,
        grant: () => {
          clearTimeout(timer);
          this.holder = label;
          resolve(this.releaser());
        },
      };
      const timer = setTimeout(() => {
        const index = this.queue.indexOf(waiter);
        if (index >= 0) this.queue.splice(index, 1);
        const detail =
          `"${label}" waited ${this.timeoutMs} ms for the database held by "${this.holder ?? "?"}". ` +
          "Likely a nested transaction or use of the outer database inside a transaction.";
        logger.error("Database lock wait timed out", { label, holder: this.holder, timeoutMs: this.timeoutMs });
        reject(new AppError("DB_LOCK_TIMEOUT", "errors.databaseLockTimeout", { detail }));
      }, this.timeoutMs);
      this.queue.push(waiter);
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) next.grant();
      else this.holder = null;
    };
  }
}

async function guarded<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw toDatabaseError(error);
  }
}

type TransactionState = "open" | "finished" | "timedOut";

function transactionExecutor(driver: SqlDriver, state: () => TransactionState, label: string): SqlExecutor {
  const ensureOpen = () => {
    const current = state();
    if (current === "timedOut") {
      throw new AppError("DB_TRANSACTION_TIMEOUT", "errors.transactionTimeout", {
        detail: `Transaction "${label}" was used after it exceeded its time limit.`,
      });
    }
    if (current === "finished") {
      throw new AppError("DB_TRANSACTION_CLOSED", "errors.unexpected", {
        detail: `Transaction "${label}" executor used after the transaction finished.`,
      });
    }
  };
  return {
    select: async (sql: string, params: SqlParams = []) => {
      ensureOpen();
      return guarded(() => driver.select(sql, params));
    },
    execute: async (sql: string, params: SqlParams = []) => {
      ensureOpen();
      return guarded(() => driver.execute(sql, params));
    },
  };
}

/**
 * Wraps a driver so that all access to the single SQLite connection is serialized,
 * transactions cannot interleave with unrelated statements, and misuse fails loudly
 * (lock-wait timeout, transaction time limit) instead of hanging.
 */
export function createSqlDatabase(driver: SqlDriver, options: SqlDatabaseOptions = {}): SqlDatabase {
  const config = { ...DEFAULT_DATABASE_OPTIONS, ...options };
  const lock = new ConnectionLock(config.lockTimeoutMs);

  async function exclusive<T>(label: string, task: () => Promise<T>): Promise<T> {
    const release = await lock.acquire(label);
    try {
      return await task();
    } finally {
      release();
    }
  }

  async function rollback(label: string): Promise<void> {
    try {
      await driver.execute("ROLLBACK", []);
    } catch (rollbackError) {
      logger.error("Rollback failed", { label, rollbackError });
    }
  }

  return {
    select: (sql, params = []) => exclusive("select", () => guarded(() => driver.select(sql, params))),
    execute: (sql, params = []) => exclusive("execute", () => guarded(() => driver.execute(sql, params))),

    transaction: (fn, { label = "transaction" } = {}) =>
      exclusive(label, async () => {
        await guarded(() => driver.execute("BEGIN IMMEDIATE", []));
        let state: TransactionState = "open";
        const currentState = (): TransactionState => state;
        const startedAt = Date.now();
        const timer = setTimeout(() => {
          state = "timedOut";
          logger.error("Transaction exceeded its time limit; it will be rolled back", {
            label,
            limitMs: config.transactionTimeoutMs,
          });
        }, config.transactionTimeoutMs);

        try {
          const result = await fn(transactionExecutor(driver, currentState, label));
          if (currentState() === "timedOut") {
            throw new AppError("DB_TRANSACTION_TIMEOUT", "errors.transactionTimeout", {
              detail: `Transaction "${label}" exceeded ${config.transactionTimeoutMs} ms and was rolled back.`,
            });
          }
          state = "finished";
          await guarded(() => driver.execute("COMMIT", []));
          return result;
        } catch (error) {
          if (currentState() === "open") state = "finished";
          await rollback(label);
          throw toDatabaseError(error);
        } finally {
          clearTimeout(timer);
          const elapsedMs = Date.now() - startedAt;
          if (elapsedMs > config.slowTransactionMs) {
            logger.warn("Slow transaction", { label, elapsedMs });
          }
        }
      }),
  };
}
