import { useTranslation } from "react-i18next";
import { useLanguage } from "@/app/use-language";
import { LANGUAGE_NATIVE_NAMES, SUPPORTED_LANGUAGES } from "@/i18n";

export function LanguageSwitch() {
  const { t } = useTranslation();
  const { language, setLanguage } = useLanguage();

  return (
    <div role="radiogroup" aria-label={t("topbar.language")} className="flex rounded border border-zinc-300 p-0.5">
      {SUPPORTED_LANGUAGES.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={language === option}
          lang={option}
          onClick={() => void setLanguage(option)}
          className={`h-6 rounded-sm px-2.5 text-xs font-medium transition-colors ${
            language === option ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100"
          }`}
        >
          {LANGUAGE_NATIVE_NAMES[option]}
        </button>
      ))}
    </div>
  );
}
