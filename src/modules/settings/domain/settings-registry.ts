import { z } from "zod";
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from "@/i18n/languages";

interface SettingDefinition<S extends z.ZodType> {
  schema: S;
  defaultValue: z.infer<S>;
}

function define<S extends z.ZodType>(schema: S, defaultValue: z.infer<S>): SettingDefinition<S> {
  return { schema, defaultValue };
}

/**
 * Every installation-level setting, its validation and its default.
 * Adding a setting = one entry here; no migration is needed (values live in app_settings as JSON).
 */
export const settingsRegistry = {
  "ui.language": define(z.enum(SUPPORTED_LANGUAGES), DEFAULT_LANGUAGE),
  "ai.baseUrl": define(z.string().trim().max(200), ""),
  "ai.model": define(z.string().trim().max(80), ""),
} as const;

export type SettingKey = keyof typeof settingsRegistry;
export type SettingValue<K extends SettingKey> = z.infer<(typeof settingsRegistry)[K]["schema"]>;

/** Typed view of one entry (TypeScript cannot correlate an indexed union with its key on its own). */
export function settingDefinition<K extends SettingKey>(key: K): SettingDefinition<z.ZodType<SettingValue<K>>> {
  return settingsRegistry[key] as unknown as SettingDefinition<z.ZodType<SettingValue<K>>>;
}
