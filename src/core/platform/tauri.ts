import { invoke, isTauri as tauriIsAvailable } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";

/** True when running inside the TEKNIC OS desktop host (false in a plain browser or in tests). */
export function isTauri(): boolean {
  return tauriIsAvailable();
}

/** The single entry point for IPC calls to the Rust host. */
export function invokeCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(command, args);
}

export function getAppVersion(): Promise<string> {
  return getVersion();
}
