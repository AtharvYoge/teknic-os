import { Search } from "lucide-react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { LanguageSwitch } from "./LanguageSwitch";

export function TopBar() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  return (
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-zinc-200 bg-white px-4">
      <button
        type="button"
        onClick={() => void navigate("/search")}
        className="flex h-8 w-full max-w-md items-center gap-2 rounded border border-zinc-300 bg-zinc-50 px-2.5 text-left text-zinc-500 hover:border-zinc-400"
      >
        <Search className="size-4" aria-hidden />
        <span className="truncate">{t("topbar.search")}</span>
        <kbd className="ml-auto shrink-0 rounded border whitespace-nowrap border-zinc-300 bg-white px-1 font-mono text-[10px] text-zinc-500">
          Ctrl K
        </kbd>
      </button>
      <div className="ml-auto">
        <LanguageSwitch />
      </div>
    </header>
  );
}
