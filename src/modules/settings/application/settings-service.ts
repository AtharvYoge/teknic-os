import type { SqlDatabase, SqlExecutor } from "@/core/database";
import { AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { openAccess, type Access } from "@/modules/identity/access";
import { createSettingsRepository, type SettingsRepository } from "../data/settings-repository";
import { settingDefinition, type SettingKey, type SettingValue } from "../domain/settings-registry";

export interface SettingsService {
  get<K extends SettingKey>(key: K): Promise<SettingValue<K>>;
  set<K extends SettingKey>(key: K, value: SettingValue<K>): Promise<void>;
}

/** Settings only the owner may change. The Rust host refuses these writes too. */
const OWNER_SETTINGS = ["ai."] as const;

/**
 * The service owns the unit of work: it opens the transaction and hands `tx` to the repository.
 * Writes that must be atomic with this one (e.g. the audit record, Phase 1) join the same `tx`.
 */
export function createSettingsService(
  db: SqlDatabase,
  repositoryFor: (executor: SqlExecutor) => SettingsRepository = createSettingsRepository,
  access: Access = openAccess(),
): SettingsService {
  return {
    async get(key) {
      const definition = settingDefinition(key);
      const raw = await repositoryFor(db).getRaw(key);
      if (raw === null) return definition.defaultValue;

      let decoded: unknown;
      try {
        decoded = JSON.parse(raw);
      } catch {
        decoded = undefined;
      }
      const parsed = definition.schema.safeParse(decoded);
      if (!parsed.success) {
        // A damaged preference must never stop the application from starting.
        logger.warn("Stored setting is invalid; using default", { key, raw });
        return definition.defaultValue;
      }
      return parsed.data;
    },

    async set(key, value) {
      if (OWNER_SETTINGS.some((prefix) => key.startsWith(prefix))) await access.allow("settings.ai");
      const parsed = settingDefinition(key).schema.safeParse(value);
      if (!parsed.success) {
        throw new AppError("VALIDATION_FAILED", "errors.validation", {
          detail: `Invalid value for setting "${key}": ${parsed.error.message}`,
        });
      }
      const json = JSON.stringify(parsed.data);
      await db.transaction((tx) => repositoryFor(tx).setRaw(key, json), { label: "settings.set" });
    },
  };
}
