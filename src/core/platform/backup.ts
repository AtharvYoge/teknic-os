import { z } from "zod";
import { hostErrorSchema } from "./host-error";
import { invokeCommand, isTauri } from "./tauri";

const manifestSchema = z.object({
  formatVersion: z.number(),
  applicationVersion: z.string(),
  schemaVersion: z.number(),
  createdAt: z.string(),
  databaseSha256: z.string(),
  components: z.array(z.string()),
  historicalSourceFilesIncluded: z.boolean(),
  historicalSourceNote: z.string(),
  completeness: z.string(),
  fileCount: z.number(),
  totalBytes: z.number(),
  files: z.array(z.object({ path: z.string(), sha256: z.string(), bytes: z.number() })),
});

export const backupReportSchema = z.object({
  path: z.string(),
  createdAt: z.string(),
  schemaVersion: z.number(),
  fileCount: z.number(),
  totalBytes: z.number(),
  integrity: z.string(),
});

export const inspectedBackupSchema = z.object({
  manifest: manifestSchema,
  compatibility: z.enum(["compatible", "needsMigration", "incompatible", "corrupt", "incomplete"]),
});

export const restoreReportSchema = z.object({
  schemaVersion: z.number(),
  migratedFrom: z.number().nullable(),
  safetyBackup: z.string().nullable(),
  integrity: z.string(),
});

export type BackupReport = z.infer<typeof backupReportSchema>;
export type InspectedBackup = z.infer<typeof inspectedBackupSchema>;
export type RestoreReport = z.infer<typeof restoreReportSchema>;

export type BackupFailureCode = "destination" | "incompatible" | "corrupt" | "incomplete" | "failed" | "forbidden" | "unavailable";

export class BackupFailure extends Error {
  readonly code: BackupFailureCode;

  constructor(code: BackupFailureCode, cause?: unknown) {
    super(code, { cause });
    this.name = "BackupFailure";
    this.code = code;
  }
}

/** Maps a host error to a backup code. The technical detail stays on the cause. */
export function backupFailure(cause: unknown): BackupFailure {
  const host = hostErrorSchema.safeParse(cause);
  const message = host.success ? host.data.message : "";
  const match = /^backup\.(destination|incompatible|corrupt|incomplete|failed):/.exec(message);
  const code = match?.[1];
  if (code === "destination" || code === "incompatible" || code === "corrupt" || code === "incomplete" || code === "failed") {
    return new BackupFailure(code, cause);
  }
  if (/^auth\.forbidden:/.test(message)) return new BackupFailure("forbidden", cause);
  return new BackupFailure("unavailable", cause);
}

async function call<T>(command: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  if (!isTauri()) throw new BackupFailure("unavailable");
  try {
    return schema.parse(await invokeCommand<unknown>(command, args));
  } catch (cause) {
    if (cause instanceof BackupFailure) throw cause;
    throw backupFailure(cause);
  }
}

export function createBusinessBackup(destination: string): Promise<BackupReport> {
  return call("backup_create", { destination }, backupReportSchema);
}

export function inspectBusinessBackup(path: string): Promise<InspectedBackup> {
  return call("backup_inspect", { path }, inspectedBackupSchema);
}

export function restoreBusinessBackup(path: string): Promise<RestoreReport> {
  return call("backup_restore", { path }, restoreReportSchema);
}
