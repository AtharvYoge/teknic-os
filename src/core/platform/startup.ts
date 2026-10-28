import { z } from "zod";
import { AppError, type ErrorCode, type ErrorMessageKey } from "@/core/errors";
import { hostErrorSchema, type StartupStage } from "./host-error";
import { invokeCommand } from "./tauri";

export const appPathsSchema = z.object({
  root: z.string().min(1),
  data: z.string().min(1),
  databaseFile: z.string().min(1),
  documents: z.string().min(1),
  originals: z.string().min(1),
  generated: z.string().min(1),
  backups: z.string().min(1),
  logs: z.string().min(1),
  rootSource: z.enum(["default", "environment", "bootstrapFile"]),
});

/** Resolved storage locations. The Rust host creates the folders before the window opens. */
export type AppPaths = z.infer<typeof appPathsSchema>;

/** Mirrors `StartupReport` in src-tauri/src/startup.rs. */
export const startupStatusSchema = z.object({
  paths: appPathsSchema,
  schemaVersion: z.int().nonnegative(),
  appliedMigrations: z.array(z.int().positive()),
  preMigrationBackup: z.string().nullable(),
});

export type StartupStatus = z.infer<typeof startupStatusSchema>;

const STAGE_ERRORS: Record<StartupStage, readonly [ErrorCode, ErrorMessageKey]> = {
  storage: ["STORAGE_UNAVAILABLE", "errors.storageUnavailable"],
  database: ["DB_UNAVAILABLE", "errors.databaseUnavailable"],
  integrityCheck: ["DB_INTEGRITY_FAILED", "errors.databaseIntegrity"],
  backup: ["DB_BACKUP_FAILED", "errors.backupFailed"],
  migrationInvalid: ["MIGRATION_INVALID_SEQUENCE", "errors.migrationInvalid"],
  migrationChecksum: ["MIGRATION_CHECKSUM_MISMATCH", "errors.migrationChecksum"],
  schemaNewer: ["MIGRATION_SCHEMA_NEWER", "errors.migrationNewerSchema"],
  migrationFailed: ["MIGRATION_FAILED", "errors.migrationFailed"],
  dataFolderConflict: ["DATA_FOLDER_CONFLICT", "errors.dataFolderConflict"],
};

export function startupErrorFromHost(raw: unknown): AppError {
  const parsed = hostErrorSchema.safeParse(raw);
  if (parsed.success && parsed.data.kind === "startup") {
    const [code, messageKey] = STAGE_ERRORS[parsed.data.stage];
    const paths = parsed.data.paths ?? [];
    return new AppError(code, messageKey, {
      detail: parsed.data.message,
      cause: raw,
      ...(paths.length > 0 ? { params: { paths: paths.join("\n") } } : {}),
    });
  }
  return new AppError("DB_UNAVAILABLE", "errors.databaseUnavailable", {
    detail: `Unexpected startup failure: ${JSON.stringify(raw)}`,
    cause: raw,
  });
}

/**
 * Result of the host's startup sequence (storage, integrity check, pre-migration backup,
 * migrations). By the time the window exists this has already happened; the UI only reads it.
 */
export async function getStartupStatus(): Promise<StartupStatus> {
  let raw: unknown;
  try {
    raw = await invokeCommand<unknown>("startup_status");
  } catch (cause) {
    throw startupErrorFromHost(cause);
  }
  return startupStatusSchema.parse(raw);
}
