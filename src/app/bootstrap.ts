import type { i18n } from "i18next";
import { createSqlDatabase, createTauriDriver, resetDatabaseSession, toDatabaseError } from "@/core/database";
import { AppError } from "@/core/errors";
import { logger, setLogSink } from "@/core/logging";
import { fileLogSink } from "@/core/logging/file-sink";
import {
  authSession,
  authStatus,
  createBusinessBackup,
  getAppVersion,
  getStartupStatus,
  isTauri,
  purgeTrash,
  readDroppedImage,
  saveDesignOnHost,
  tauriPdfRenderer,
  type SignedInUser,
} from "@/core/platform";
import { sessionAccess } from "@/modules/identity/access";
import { createServices, type AppServices, type RuntimeInfo } from "./services";

export interface BootstrappedApp {
  services: AppServices;
  runtime: RuntimeInfo;
  /** Absent only in screens that have not opted into the sign-in gate. Production always sets it. */
  session?: SignedInUser | null;
  setupRequired?: boolean;
}

/**
 * Frontend startup: logging → read the host's startup result → database handle → services →
 * language. Storage, integrity checks, pre-migration backups and migrations have already run in
 * the Rust host before this window was created. Any failure is rendered by the startup error screen.
 */
export async function bootstrap(i18nInstance: i18n): Promise<BootstrappedApp> {
  if (!isTauri()) {
    throw new AppError("PLATFORM_UNAVAILABLE", "errors.platformUnavailable", {
      detail: "Tauri runtime not detected. Start the app with `pnpm app:dev`.",
    });
  }
  setLogSink(fileLogSink);

  const [status, appVersion] = await Promise.all([getStartupStatus(), getAppVersion()]);
  logger.info("Starting TEKNIC OS", {
    appVersion,
    root: status.paths.root,
    rootSource: status.paths.rootSource,
    schemaVersion: status.schemaVersion,
    appliedMigrations: status.appliedMigrations,
    preMigrationBackup: status.preMigrationBackup,
  });

  try {
    await resetDatabaseSession();
  } catch (error) {
    throw toDatabaseError(error);
  }
  const identity = await authStatus();
  const services = createServices(
    createSqlDatabase(createTauriDriver()),
    tauriPdfRenderer,
    sessionAccess(async () => authSession()),
    { purge: purgeTrash, backupNow: async (destination) => (await createBusinessBackup(destination)).path },
    { save: saveDesignOnHost, readImage: readDroppedImage },
  );
  await i18nInstance.changeLanguage(await services.settings.get("ui.language"));

  return {
    services,
    runtime: { appVersion, schemaVersion: status.schemaVersion, paths: status.paths },
    session: identity.user,
    setupRequired: identity.setupRequired,
  };
}
