import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { FolderOpen } from "lucide-react";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { emptySearch, type DocumentListItem } from "../domain/model";
import { StatusBadge } from "./shared";

/**
 * The customer's documents: type, number, date and status, read from the database. Documents in
 * Trash are left out like on every ordinary list; cancelled ones stay, marked as cancelled. This is
 * a register of documents, not an accounting ledger.
 */
export function CustomerDocumentRegister({ customerId }: { customerId: string }) {
  const { t } = useTranslation();
  const format = useFormat();
  const { documents } = useServices();
  const [rows, setRows] = useState<readonly DocumentListItem[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  useEffect(() => {
    let active = true;
    void documents.search({ ...emptySearch(), customerId }).then(
      (found) => {
        if (active) setRows(found);
      },
      (cause: unknown) => {
        if (!active) return;
        const appError = toAppError(cause);
        setError(appError);
        logger.error("Customer document register failed", { code: appError.code, detail: appError.detail });
      },
    );
    return () => {
      active = false;
    };
  }, [customerId, documents]);

  const openFolder = async () => {
    setError(null);
    try {
      await documents.openCustomerFolder(customerId);
    } catch (cause) {
      const appError = toAppError(cause);
      setError(appError);
      logger.error("Opening customer folder failed", { code: appError.code, detail: appError.detail });
    }
  };

  return (
    <Panel title={t("documents.register.title")} description={t("documents.register.help")}>
      <div className="flex flex-col gap-3">
        <div>
          <Button
            type="button"
            onClick={() => {
              void openFolder();
            }}
          >
            <FolderOpen className="size-4" aria-hidden />
            {t("documents.register.openFolder")}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-red-700">
            {t(error.messageKey, error.params)}
          </p>
        )}
        {rows === null ? (
          !error && <p className="text-zinc-500">{t("common.loading")}</p>
        ) : rows.length === 0 ? (
          <p className="text-zinc-500">{t("documents.register.empty")}</p>
        ) : (
          <table className="w-full text-left text-[13px]" aria-label={t("documents.register.title")}>
            <thead className="border-b border-zinc-200 text-zinc-500">
              <tr>
                <th className="py-2 pr-4 font-medium">{t("documents.columns.type")}</th>
                <th className="py-2 pr-4 font-medium">{t("documents.columns.number")}</th>
                <th className="py-2 pr-4 font-medium">{t("documents.columns.date")}</th>
                <th className="py-2 font-medium">{t("documents.columns.status")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} className="border-t border-zinc-100">
                  <td className="py-2 pr-4 text-zinc-700">{t(`documents.types.${item.type}`)}</td>
                  <td className="py-2 pr-4">
                    <Link to={`/documents/${item.id}`} className="font-medium text-zinc-900 hover:text-brand-700">
                      {item.displayNumber ?? t("documents.draftNumber")}
                    </Link>
                  </td>
                  <td className="py-2 pr-4 text-zinc-700">{format.date(item.documentDate)}</td>
                  <td className="py-2">
                    <StatusBadge status={item.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Panel>
  );
}
