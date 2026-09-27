import { ArrowRight, FileClock, FileText, Inbox, MessageSquareText, Receipt, Users } from "lucide-react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useLanguage } from "@/app/use-language";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";

const QUICK_ACTIONS = [
  { key: "newQuotation", to: "/quotations", icon: FileText },
  { key: "newProforma", to: "/proforma", icon: FileClock },
  { key: "newInvoice", to: "/invoices", icon: Receipt },
] as const;

export function DashboardPage() {
  const { t } = useTranslation();
  const { locale } = useLanguage();
  const today = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(
    new Date(),
  );

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={t("dashboard.title")} subtitle={t("dashboard.subtitle")} actions={<span className="whitespace-nowrap text-zinc-500">{today}</span>} />

      <div className="grid grid-cols-3 gap-3">
        {QUICK_ACTIONS.map(({ key, to, icon: Icon }) => (
          <Link
            key={key}
            to={to}
            className="group flex items-center gap-3 rounded-md border border-zinc-200 bg-white px-4 py-3 transition-colors hover:border-brand-500"
          >
            <span className="grid size-8 place-items-center rounded bg-brand-50 text-brand-600">
              <Icon className="size-4" aria-hidden />
            </span>
            <span className="font-medium text-zinc-900">{t(`dashboard.${key}`)}</span>
            <ArrowRight className="ml-auto size-4 text-zinc-300 transition-colors group-hover:text-brand-600" aria-hidden />
          </Link>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-3 gap-4">
        <div className="col-span-2 space-y-4">
          <Panel title={t("dashboard.recentDocuments")}>
            <EmptyState icon={FileText} message={t("dashboard.recentDocumentsEmpty")} />
          </Panel>
          <Panel title={t("dashboard.pendingDrafts")}>
            <EmptyState icon={Inbox} message={t("dashboard.pendingDraftsEmpty")} />
          </Panel>
        </div>

        <div className="space-y-4">
          <Panel title={t("dashboard.copilotTitle")}>
            <p className="text-zinc-600">{t("dashboard.copilotBody")}</p>
            <p className="mt-3 rounded bg-zinc-50 px-3 py-2 text-zinc-700 italic">{t("dashboard.copilotExample")}</p>
            <Link
              to="/copilot"
              className="mt-3 inline-flex items-center gap-1.5 font-medium text-brand-600 hover:text-brand-700"
            >
              <MessageSquareText className="size-4" aria-hidden />
              {t("dashboard.openCopilot")}
            </Link>
          </Panel>
          <Panel title={t("dashboard.recentCustomers")}>
            <EmptyState icon={Users} message={t("dashboard.recentCustomersEmpty")} />
          </Panel>
        </div>
      </div>
    </div>
  );
}
