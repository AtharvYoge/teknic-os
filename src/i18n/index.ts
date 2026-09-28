import i18next, { type i18n } from "i18next";
import { initReactI18next } from "react-i18next";
import type { GstStateCode } from "@/core/india";
import { en } from "./locales/en";
import { mr } from "./locales/mr";
import { DEFAULT_LANGUAGE, type Language } from "./languages";

export const resources = {
  en: { translation: en },
  mr: { translation: mr },
} as const;

/** Creates an isolated i18next instance (one per app; tests create their own). */
export async function createI18n(language: Language = DEFAULT_LANGUAGE): Promise<i18n> {
  const instance = i18next.createInstance();
  await instance.use(initReactI18next).init({
    resources,
    lng: language,
    fallbackLng: DEFAULT_LANGUAGE,
    // React already escapes output.
    interpolation: { escapeValue: false },
    returnNull: false,
  });
  return instance;
}

/** Dropdown label for a GST state code, in the UI language. Stored addresses keep the text the user saved. */
export function companyStateName(language: Language, code: GstStateCode): string {
  return resources[language].translation.company.stateNames[code];
}

export { asLanguage, DEFAULT_LANGUAGE, LANGUAGE_LOCALES, LANGUAGE_NATIVE_NAMES, SUPPORTED_LANGUAGES } from "./languages";
export type { Language } from "./languages";
export type { TranslationResources } from "./locales/en";
