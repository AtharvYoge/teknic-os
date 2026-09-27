import { z } from "zod";
import { AppError } from "@/core/errors";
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

/** Resolved storage locations. The Rust host creates the folders before returning them. */
export type AppPaths = z.infer<typeof appPathsSchema>;

export async function getAppPaths(): Promise<AppPaths> {
  let raw: unknown;
  try {
    raw = await invokeCommand<unknown>("app_paths");
  } catch (cause) {
    throw new AppError("STORAGE_UNAVAILABLE", "errors.storageUnavailable", {
      detail: JSON.stringify(cause),
      cause,
    });
  }
  return appPathsSchema.parse(raw);
}
