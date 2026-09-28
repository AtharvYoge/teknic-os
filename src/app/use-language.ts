import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "@/core/logging";
import { asLanguage, type Language } from "@/i18n";
import { useServices } from "./app-context";

/** Current UI language plus a setter that persists the choice before switching. */
export function useLanguage(): { language: Language; setLanguage: (language: Language) => Promise<void> } {
  const { i18n } = useTranslation();
  const { settings } = useServices();
  const language = asLanguage(i18n.resolvedLanguage);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const setLanguage = useCallback(
    async (next: Language) => {
      try {
        await settings.set("ui.language", next);
        await i18n.changeLanguage(next);
      } catch (error) {
        logger.error("Could not change language", { next, error });
      }
    },
    [i18n, settings],
  );

  return { language, setLanguage };
}
