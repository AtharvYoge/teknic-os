import { z } from "zod";
import { hostErrorSchema } from "./host-error";
import { invokeCommand, isTauri } from "./tauri";

const relocationSchema = z.object({
  previousRoot: z.string(),
  newRoot: z.string(),
  filesCopied: z.number().int().nonnegative(),
  bytesCopied: z.number().nonnegative(),
});
export type RelocationReport = z.infer<typeof relocationSchema>;

export type StorageFailureCode = "destination" | "space" | "verify" | "environment" | "forbidden" | "failed";

export class StorageFailure extends Error {
  readonly code: StorageFailureCode;
  readonly detail: string;

  constructor(code: StorageFailureCode, detail: string, cause?: unknown) {
    super(code, { cause });
    this.name = "StorageFailure";
    this.code = code;
    this.detail = detail;
  }
}

function failure(cause: unknown): StorageFailure {
  const host = hostErrorSchema.safeParse(cause);
  const message = host.success ? host.data.message : "";
  if (message.startsWith("auth.forbidden")) return new StorageFailure("forbidden", "", cause);
  const match = /^storage\.(destination|space|verify|environment): (.*)$/s.exec(message);
  if (match?.[1]) return new StorageFailure(match[1] as StorageFailureCode, match[2] ?? "", cause);
  return new StorageFailure("failed", message, cause);
}

/**
 * Copies the company data to `destination`, verifies it and points the app at it (owner only).
 * The old folder is kept. After success the app must restart (`restartApp`).
 */
export async function moveDataFolder(destination: string): Promise<RelocationReport> {
  if (!isTauri()) throw new StorageFailure("failed", "desktop only");
  try {
    return relocationSchema.parse(await invokeCommand<unknown>("storage_move", { destination }));
  } catch (cause) {
    throw failure(cause);
  }
}

export async function restartApp(): Promise<void> {
  if (isTauri()) await invokeCommand<unknown>("app_restart");
}
