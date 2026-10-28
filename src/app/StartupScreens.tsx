import { CircleAlert, Loader } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AppError } from "@/core/errors";
import { Button } from "@/components/ui/Button";

export function SplashScreen() {
  const { t } = useTranslation();
  return (
    <div className="grid h-full place-items-center">
      <div className="flex items-center gap-3 text-zinc-600">
        <Loader className="size-4 animate-spin" aria-hidden />
        {t("startup.loading")}
      </div>
    </div>
  );
}

export function StartupErrorScreen({ error, onRetry }: { error: AppError; onRetry: () => void }) {
  const { t } = useTranslation();
  const raw = error.params.paths;
  const paths = typeof raw === "string" && raw.length > 0 ? raw.split("\n") : [];
  return (
    <div className="grid h-full place-items-center p-6">
      <div role="alert" className="w-full max-w-lg rounded-md border border-zinc-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <CircleAlert className="mt-0.5 size-5 shrink-0 text-red-600" aria-hidden />
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-zinc-900">{t("startup.failedTitle")}</h1>
            <p className="mt-2 text-zinc-700">{t(error.messageKey, error.params)}</p>
            {paths.length > 0 && (
              <div className="mt-3">
                <p className="text-xs font-medium text-zinc-600">{t("startup.pathsLabel")}</p>
                <ul className="mt-1 space-y-0.5">
                  {paths.map((path) => (
                    <li key={path} className="font-mono text-xs break-all text-zinc-700">
                      {path}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="mt-3 text-xs text-zinc-500">{t("startup.logsHint")}</p>
            <p className="mt-1 font-mono text-[11px] text-zinc-400">{error.code}</p>
            <Button variant="primary" className="mt-4" onClick={onRetry}>
              {t("common.retry")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
