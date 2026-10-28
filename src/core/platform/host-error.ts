import { z } from "zod";

/** Mirrors `StartupStage` in src-tauri/src/error.rs. */
export const startupStageSchema = z.enum([
  "storage",
  "database",
  "integrityCheck",
  "backup",
  "migrationInvalid",
  "migrationChecksum",
  "schemaNewer",
  "migrationFailed",
  "dataFolderConflict",
]);

/** Mirrors `HostError` in src-tauri/src/error.rs. */
export const hostErrorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sqlite"), extendedCode: z.int(), message: z.string() }),
  z.object({ kind: z.enum(["unavailable", "invalidArgument", "io"]), message: z.string() }),
  z.object({
    kind: z.literal("startup"),
    stage: startupStageSchema,
    message: z.string(),
    paths: z.array(z.string()).optional(),
  }),
]);

export type HostError = z.infer<typeof hostErrorSchema>;
export type StartupStage = z.infer<typeof startupStageSchema>;
