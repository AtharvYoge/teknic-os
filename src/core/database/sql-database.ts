import { AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { toDatabaseError } from "./sqlite-errors";
import type { SqlDatabase, SqlDriver, SqlExecutor, SqlParams } from "./types";

/** FIFO async lock: each task starts only after the previous one settles. */
class AsyncMutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

function guarded<T>(operation: () => Promise<T>): Promise<T> {
  return operation().catch((error: unknown) => {
    throw toDatabaseError(error);
  });
}

function executorFor(driver: SqlDriver, isOpen: () => boolean = () => true): SqlExecutor {
  const ensureOpen = () => {
    if (!isOpen()) {
      throw new AppError("DB_TRANSACTION_CLOSED", "errors.unexpected", {
        detail: "Transaction executor used after the transaction finished.",
      });
    }
  };
  return {
    select: <T>(sql: string, params: SqlParams = []) => {
      ensureOpen();
      return guarded(() => driver.select(sql, params)) as Promise<T[]>;
    },
    execute: (sql, params = []) => {
      ensureOpen();
      return guarded(() => driver.execute(sql, params));
    },
    executeScript: (sql) => {
      ensureOpen();
      return guarded(() => driver.executeScript(sql));
    },
  };
}

/**
 * Wraps a driver so that all access to the single SQLite connection is serialized
 * and transactions cannot interleave with unrelated statements.
 */
export function createSqlDatabase(driver: SqlDriver): SqlDatabase {
  const mutex = new AsyncMutex();
  const direct = executorFor(driver);

  return {
    select: (sql, params) => mutex.run(() => direct.select(sql, params)),
    execute: (sql, params) => mutex.run(() => direct.execute(sql, params)),
    executeScript: (sql) => mutex.run(() => direct.executeScript(sql)),

    transaction: (fn) =>
      mutex.run(async () => {
        await direct.execute("BEGIN IMMEDIATE");
        let open = true;
        const tx = executorFor(driver, () => open);
        try {
          const result = await fn(tx);
          open = false;
          await direct.execute("COMMIT");
          return result;
        } catch (error) {
          open = false;
          try {
            await direct.execute("ROLLBACK");
          } catch (rollbackError) {
            logger.error("Rollback failed", { rollbackError });
          }
          throw toDatabaseError(error);
        }
      }),
  };
}
