export const SUPPORTED_LANGUAGES = ["en", "mr"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = "en";

/** Each language is always shown in its own script, whatever the current UI language. */
export const LANGUAGE_NATIVE_NAMES: Readonly<Record<Language, string>> = {
  en: "English",
  mr: "मराठी",
};

/** BCP 47 base locale per language. Formatting goes through src/core/format, which forces Western digits. */
export const LANGUAGE_LOCALES: Readonly<Record<Language, string>> = {
  en: "en-IN",
  mr: "mr-IN",
};

/** Narrows any language tag (e.g. i18next's resolved language) to a supported language. */
export function asLanguage(value: string | undefined): Language {
  return SUPPORTED_LANGUAGES.find((language) => language === value) ?? DEFAULT_LANGUAGE;
}
