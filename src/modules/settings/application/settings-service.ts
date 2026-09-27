import { AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import type { SettingsRepository } from "../data/settings-repository";
import { settingDefinition, type SettingKey, type SettingValue } from "../domain/settings-registry";

export interface SettingsService {
  get<K extends SettingKey>(key: K): Promise<SettingValue<K>>;
  set<K extends SettingKey>(key: K, value: SettingValue<K>): Promise<void>;
}

export function createSettingsService(repository: SettingsRepository): SettingsService {
  return {
    async get(key) {
      const definition = settingDefinition(key);
      const raw = await repository.getRaw(key);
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
      const parsed = settingDefinition(key).schema.safeParse(value);
      if (!parsed.success) {
        throw new AppError("VALIDATION_FAILED", "errors.validation", {
          detail: `Invalid value for setting "${key}": ${parsed.error.message}`,
        });
      }
      await repository.setRaw(key, JSON.stringify(parsed.data));
    },
  };
}
