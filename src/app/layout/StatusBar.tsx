import { useTranslation } from "react-i18next";
import { useRuntime } from "@/app/app-context";
import { useFormat } from "@/app/use-format";

export function StatusBar() {
  const { t } = useTranslation();
  const { appVersion, schemaVersion, paths } = useRuntime();
  const format = useFormat();

  return (
    <footer className="flex h-6 shrink-0 items-center gap-4 overflow-hidden border-t border-zinc-200 bg-white px-3 text-[11px] whitespace-nowrap text-zinc-500">
      <span className="flex items-center gap-1.5">
        <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
        {t("status.databaseConnected")}
      </span>
      <span>{t("status.schemaVersion", { version: format.number(schemaVersion) })}</span>
      <span>{t("status.offlineReady")}</span>
      <span className="ml-auto min-w-0 truncate font-mono" title={paths.root}>
        {paths.root}
      </span>
      <span>{t("status.appVersion", { version: appVersion })}</span>
    </footer>
  );
}
