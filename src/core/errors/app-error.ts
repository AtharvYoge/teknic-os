import type { en } from "@/i18n/locales/en";

/** Stable, loggable error codes. Never shown to users directly. */
export type ErrorCode =
  | "UNEXPECTED"
  | "VALIDATION_FAILED"
  | "PLATFORM_UNAVAILABLE"
  | "STORAGE_UNAVAILABLE"
  | "DB_UNIQUE_VIOLATION"
  | "DB_FOREIGN_KEY_VIOLATION"
  | "DB_NOT_NULL_VIOLATION"
  | "DB_CHECK_VIOLATION"
  | "DB_BUSY"
  | "DB_UNAVAILABLE"
  | "DB_FAILURE"
  | "DB_TRANSACTION_CLOSED"
  | "DB_TRANSACTION_TIMEOUT"
  | "DB_LOCK_TIMEOUT"
  | "DB_NOT_ALLOWED"
  | "DB_ROW_INVALID"
  | "DB_INTEGRITY_FAILED"
  | "DB_BACKUP_FAILED"
  | "MIGRATION_INVALID_SEQUENCE"
  | "MIGRATION_CHECKSUM_MISMATCH"
  | "MIGRATION_SCHEMA_NEWER"
  | "MIGRATION_FAILED"
  | "DATA_FOLDER_CONFLICT"
  | "CUSTOMER_NOT_FOUND"
  | "CUSTOMER_DUPLICATE_GSTIN"
  | "CUSTOMER_DUPLICATE_PAN"
  | "CUSTOMER_IN_USE"
  | "PRODUCT_NOT_FOUND"
  | "PRODUCT_DUPLICATE_NAME"
  | "INVALID_QUANTITY"
  | "INVALID_UNIT_PRICE"
  | "INVALID_DISCOUNT"
  | "INVALID_TAX_RATE"
  | "INVALID_TAX_CONTEXT"
  | "INVALID_ADVANCE"
  | "NEGATIVE_AMOUNT"
  | "ROUNDING_ERROR"
  | "DOCUMENT_NOT_FOUND"
  | "DOCUMENT_NOT_EDITABLE"
  | "DOCUMENT_CANNOT_BE_CANCELLED"
  | "DOCUMENT_CONVERSION_INVALID"
  | "DOCUMENT_NOT_TRASHABLE"
  | "DOCUMENT_NOT_REVISABLE"
  | "PDF_FAILED"
  | "FOLDER_FAILED"
  | "TRASH_FILES_FAILED"
  | "DESIGN_REFUSED"
  | "NOT_AUTHORIZED"
  | "INVENTORY_NOT_FOUND"
  | "INVENTORY_REJECTED";

export type ErrorMessageKey = `errors.${keyof typeof en.errors}`;

export type ErrorParams = Readonly<Record<string, string | number>>;

export interface AppErrorOptions {
  params?: ErrorParams;
  /** Technical detail for logs. Never rendered to users. */
  detail?: string;
  cause?: unknown;
}

/**
 * The only error type that crosses layer boundaries.
 * The UI renders `t(error.messageKey, error.params)`; logs record `code`, `detail` and `cause`.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly messageKey: ErrorMessageKey;
  readonly params: ErrorParams;
  readonly detail: string | undefined;

  constructor(code: ErrorCode, messageKey: ErrorMessageKey, options: AppErrorOptions = {}) {
    super(options.detail ? `${code}: ${options.detail}` : code, { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.messageKey = messageKey;
    this.params = options.params ?? {};
    this.detail = options.detail;
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/** Converts anything thrown into an AppError without losing the original for logging. */
export function toAppError(value: unknown): AppError {
  if (isAppError(value)) return value;
  const detail = value instanceof Error ? value.message : String(value);
  return new AppError("UNEXPECTED", "errors.unexpected", { detail, cause: value });
}
