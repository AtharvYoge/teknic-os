import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PlannedModuleId } from "@/app/navigation";
import { PageHeader } from "@/components/ui/PageHeader";

/** Honest placeholder for navigation entries whose module ships in a later phase. */
export function PlannedModulePage({ id, icon: Icon }: { id: PlannedModuleId; icon: LucideIcon }) {
  const { t } = useTranslation();

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={t(`nav.${id}`)} subtitle={t(`modules.${id}`)} />
      <div className="flex items-start gap-4 rounded-md border border-zinc-200 bg-white p-6">
        <span className="grid size-10 place-items-center rounded bg-zinc-100 text-zinc-500">
          <Icon className="size-5" aria-hidden />
        </span>
        <div>
          <h2 className="font-semibold text-zinc-900">{t("modules.plannedTitle")}</h2>
          <p className="mt-1 max-w-xl text-zinc-600">{t("modules.plannedBody")}</p>
        </div>
      </div>
    </div>
  );
}
