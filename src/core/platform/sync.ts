import { z } from "zod";
import { listen } from "@tauri-apps/api/event";
import { hostErrorSchema } from "./host-error";
import { invokeCommand, isTauri } from "./tauri";

export const syncStatusSchema = z.object({
  deviceId: z.string(),
  deviceName: z.string(),
  port: z.number(),
  syncing: z.boolean(),
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
  pairingCode: z.string().nullable(),
  pairingSecondsLeft: z.number().nullable(),
  pairingResult: z.string().nullable(),
  peers: z.array(
    z.object({
      deviceId: z.string(),
      name: z.string(),
      address: z.string().nullable(),
      online: z.boolean(),
      pairedAt: z.string(),
      lastSyncAt: z.string().nullable(),
      lastError: z.string().nullable(),
    }),
  ),
  discovered: z.array(z.object({ deviceId: z.string(), name: z.string(), address: z.string() })),
  problems: z.array(
    z.object({ id: z.number(), kind: z.string(), tbl: z.string(), pk: z.string(), detail: z.string(), createdAt: z.string() }),
  ),
  conflicts: z.array(
    z.object({ id: z.number(), tbl: z.string(), pk: z.string(), keptOrigin: z.string(), detectedAt: z.string() }),
  ),
  backupPath: z.string().nullable(),
});

export type SyncStatus = z.infer<typeof syncStatusSchema>;

export type SyncFailureCode = "badCode" | "pairingFailed" | "versionMismatch" | "unreachable" | "forbidden" | "unavailable";

export class SyncFailure extends Error {
  readonly code: SyncFailureCode;

  constructor(code: SyncFailureCode, cause?: unknown) {
    super(code, { cause });
    this.name = "SyncFailure";
    this.code = code;
  }
}

export function syncFailure(cause: unknown): SyncFailure {
  const host = hostErrorSchema.safeParse(cause);
  const message = host.success ? host.data.message : "";
  if (/sync_bad_code/.test(message)) return new SyncFailure("badCode", cause);
  if (/sync_pairing_failed|sync_not_pairing/.test(message)) return new SyncFailure("pairingFailed", cause);
  if (/sync_version_mismatch/.test(message)) return new SyncFailure("versionMismatch", cause);
  if (/sync_unreachable|sync_bad_address/.test(message)) return new SyncFailure("unreachable", cause);
  if (/^auth\.forbidden:/.test(message)) return new SyncFailure("forbidden", cause);
  return new SyncFailure("unavailable", cause);
}

async function call<T>(command: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  if (!isTauri()) throw new SyncFailure("unavailable");
  try {
    return schema.parse(await invokeCommand<unknown>(command, args));
  } catch (cause) {
    if (cause instanceof SyncFailure) throw cause;
    throw syncFailure(cause);
  }
}

const nothing = z.null().or(z.undefined()).transform(() => undefined);

export const getSyncStatus = () => call("sync_status", {}, syncStatusSchema);
export const syncNow = () => call("sync_now", {}, nothing);
export const startPairing = () => call("sync_pair_start", {}, z.string());
export const cancelPairing = () => call("sync_pair_cancel", {}, nothing);
export const joinPairing = (address: string, code: string) => call("sync_pair_join", { address, code }, z.string());
export const unpairDevice = (deviceId: string) => call("sync_unpair", { deviceId }, nothing);
export const resolveSyncItem = (kind: "conflict" | "problem", id: number) => call("sync_resolve", { kind, id }, nothing);

/** Calls `handler` whenever a sync brought in changes. Returns the unsubscribe function. */
export function onSyncChanged(handler: () => void): () => void {
  if (!isTauri()) return () => undefined;
  let stop: (() => void) | null = null;
  let cancelled = false;
  void listen("sync://changed", handler).then((unlisten) => {
    if (cancelled) unlisten();
    else stop = unlisten;
  });
  return () => {
    cancelled = true;
    stop?.();
  };
}
