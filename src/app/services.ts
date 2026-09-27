import type { SqlDatabase } from "@/core/database";
import type { AppPaths } from "@/core/platform";
import { createSettingsRepository, createSettingsService, type SettingsService } from "@/modules/settings";

/** Composition root: the only place where concrete services are wired together. */
export interface AppServices {
  settings: SettingsService;
}

export function createServices(db: SqlDatabase): AppServices {
  return {
    settings: createSettingsService(createSettingsRepository(db)),
  };
}

/** Facts about this running installation, resolved once at startup. */
export interface RuntimeInfo {
  appVersion: string;
  schemaVersion: number;
  paths: AppPaths;
}
