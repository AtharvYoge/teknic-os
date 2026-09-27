import type { i18n } from "i18next";
import {
  createSqlDatabase,
  createTauriDriver,
  migrations,
  resetDatabaseSession,
  runMigrations,
} from "@/core/database";
import { AppError } from "@/core/errors";
import { logger, setLogSink } from "@/core/logging";
import { fileLogSink } from "@/core/logging/file-sink";
import { getAppPaths, getAppVersion, isTauri } from "@/core/platform";
import { createServices, type AppServices, type RuntimeInfo } from "./services";

export interface BootstrappedApp {
  services: AppServices;
  runtime: RuntimeInfo;
}

/**
 * Startup sequence: logging → storage folders → database → migrations → services → language.
 * Any failure is thrown as an AppError and rendered by the startup error screen.
 */
export async function bootstrap(i18nInstance: i18n): Promise<BootstrappedApp> {
  if (!isTauri()) {
    throw new AppError("PLATFORM_UNAVAILABLE", "errors.platformUnavailable", {
      detail: "Tauri runtime not detected. Start the app with `pnpm app:dev`.",
    });
  }
  setLogSink(fileLogSink);

  const [paths, appVersion] = await Promise.all([getAppPaths(), getAppVersion()]);
  logger.info("Starting TEKNIC OS", { appVersion, root: paths.root, rootSource: paths.rootSource });

  await resetDatabaseSession();
  const db = createSqlDatabase(createTauriDriver());
  const report = await runMigrations(db, migrations);

  const services = createServices(db);
  await i18nInstance.changeLanguage(await services.settings.get("ui.language"));

  return { services, runtime: { appVersion, schemaVersion: report.currentVersion, paths } };
}
