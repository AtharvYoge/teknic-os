export const SUPPORTED_LANGUAGES = ["en", "mr"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = "en";

/** Each language is always shown in its own script, whatever the current UI language. */
export const LANGUAGE_NATIVE_NAMES: Readonly<Record<Language, string>> = {
  en: "English",
  mr: "मराठी",
};

/** BCP 47 locale used for dates and numbers. Indian digit grouping (10,03,000) in both languages. */
export const LANGUAGE_LOCALES: Readonly<Record<Language, string>> = {
  en: "en-IN",
  mr: "mr-IN",
};
