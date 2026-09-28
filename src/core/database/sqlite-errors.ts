import { AppError, isAppError } from "@/core/errors";

/** Normalized low-level SQLite failure thrown by every driver. */
export class SqliteFailure extends Error {
  readonly extendedCode: number;

  constructor(extendedCode: number, message: string) {
    super(message);
    this.name = "SqliteFailure";
    this.extendedCode = extendedCode;
  }
}

/** Driver-level failure that is not an SQLite result code (IPC broken, database not opened). */
export class DatabaseUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseUnavailable";
  }
}

// https://www.sqlite.org/rescode.html
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_AUTH = 23;
const SQLITE_CONSTRAINT_CHECK = 275;
const SQLITE_CONSTRAINT_FOREIGNKEY = 787;
const SQLITE_CONSTRAINT_NOTNULL = 1299;
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const SQLITE_CONSTRAINT_UNIQUE = 2067;

export function toDatabaseError(error: unknown): AppError {
  if (isAppError(error)) return error;

  if (error instanceof DatabaseUnavailable) {
    return new AppError("DB_UNAVAILABLE", "errors.databaseUnavailable", { detail: error.message, cause: error });
  }

  if (error instanceof SqliteFailure) {
    const options = { detail: `[${error.extendedCode}] ${error.message}`, cause: error };
    switch (error.extendedCode) {
      case SQLITE_CONSTRAINT_UNIQUE:
      case SQLITE_CONSTRAINT_PRIMARYKEY:
        return new AppError("DB_UNIQUE_VIOLATION", "errors.duplicate", options);
      case SQLITE_CONSTRAINT_FOREIGNKEY:
        return new AppError("DB_FOREIGN_KEY_VIOLATION", "errors.linkedRecord", options);
      case SQLITE_CONSTRAINT_NOTNULL:
        return new AppError("DB_NOT_NULL_VIOLATION", "errors.requiredMissing", options);
      case SQLITE_CONSTRAINT_CHECK:
        return new AppError("DB_CHECK_VIOLATION", "errors.invalidValue", options);
      case SQLITE_AUTH:
        // The host connection refused the statement (DDL, ATTACH, pragma write …): a programming error.
        return new AppError("DB_NOT_ALLOWED", "errors.databaseFailure", options);
      default:
        // Primary result code is the low byte of the extended code.
        if ((error.extendedCode & 0xff) === SQLITE_BUSY || (error.extendedCode & 0xff) === SQLITE_LOCKED) {
          return new AppError("DB_BUSY", "errors.databaseBusy", options);
        }
        return new AppError("DB_FAILURE", "errors.databaseFailure", options);
    }
  }

  const detail = error instanceof Error ? error.message : String(error);
  return new AppError("DB_FAILURE", "errors.databaseFailure", { detail, cause: error });
}
