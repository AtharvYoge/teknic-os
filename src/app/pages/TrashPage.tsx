import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { FileText, Users } from "lucide-react";
import { useServices } from "@/app/app-context";
import { useIsOwner } from "@/app/session-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { asLanguage } from "@/i18n";
import type { TrashedCustomer } from "@/modules/customers";
import { emptySearch, type DocumentListItem } from "@/modules/documents";
import { StatusBadge } from "@/modules/documents/ui/shared";

interface TrashContents {
  customers: readonly TrashedCustomer[];
  documents: readonly DocumentListItem[];
}

/**
 * Customers and issued documents hidden from ordinary lists. Restore is always offered; permanent
 * deletion only for a customer nothing refers to. Issued documents are never deleted.
 */
export function TrashPage() {
  const { t, i18n } = useTranslation();
  const language = asLanguage(i18n.resolvedLanguage);
  const format = useFormat();
  const isOwner = useIsOwner();
  const { customers, documents } = useServices();
  const [contents, setContents] = useState<TrashContents | null>(null);
  const [reload, setReload] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState<TrashedCustomer | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  useEffect(() => {
    if (!isOwner) return;
    let active = true;
    void Promise.all([customers.trash(), documents.search({ ...emptySearch(), trashed: true })]).then(
      ([trashedCustomers, trashedDocuments]) => {
        if (active) setContents({ customers: trashedCustomers, documents: trashedDocuments });
      },
      (cause: unknown) => {
        if (active) setError(toAppError(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [customers, documents, isOwner, reload]);

  const run = async (label: string, action: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      setConfirmDelete(null);
      setReload((value) => value + 1);
    } catch (cause) {
      const appError = toAppError(cause);
      setError(appError);
      logger.error(label, { code: appError.code, detail: appError.detail });
      // A record change may have succeeded before a file step failed.
      setReload((value) => value + 1);
    } finally {
      setBusy(false);
    }
  };

  if (!isOwner) {
    return (
      <div className="mx-auto max-w-5xl">
        <PageHeader title={t("trash.title")} />
        <p role="alert" className="text-zinc-700">
          {t("trash.ownerOnly")}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title={t("trash.title")} subtitle={t("trash.subtitle")} />
      <div className="flex flex-col gap-4">
        {notice && (
          <p role="status" className="text-brand-700">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {t(error.messageKey, error.params)}
          </p>
        )}
        {!contents ? (
          <p className="text-zinc-500">{t("common.loading")}</p>
        ) : (
          <>
            <Panel title={t("trash.customers")}>
              {contents.customers.length === 0 ? (
                <EmptyState icon={Users} message={t("trash.emptyCustomers")} />
              ) : (
                <ul className="divide-y divide-zinc-100">
                  {contents.customers.map((customer) => {
                    const inUse = customer.dependencies.documents > 0 || customer.dependencies.evidence > 0;
                    return (
                      <li key={customer.id} className="flex flex-col gap-2 py-2">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                          <Link to={`/customers/${customer.id}`} className="min-w-48 font-medium text-brand-700">
                            {customer.name}
                          </Link>
                          <span className="font-mono text-zinc-600">{customer.gstin ?? t("customers.noValue")}</span>
                          <span className="text-zinc-500">{t("trash.trashedOn", { date: format.dateTime(customer.trashedAt) })}</span>
                          <span className="ml-auto flex gap-2">
                            <Button
                              disabled={busy}
                              onClick={() => {
                                void run("Customer restore failed", async () => {
                                  await customers.restoreFromTrash(customer.id);
                                  await documents.restoreCustomerFiles(customer.id);
                                  return t("trash.restored", { name: customer.name });
                                });
                              }}
                            >
                              {t("trash.restore")}
                            </Button>
                            {!inUse && (
                              <Button
                                disabled={busy}
                                onClick={() => {
                                  setConfirmDelete(customer);
                                }}
                              >
                                {t("trash.deletePermanently")}
                              </Button>
                            )}
                          </span>
                        </div>
                        {inUse && (
                          <p className="text-zinc-600">
                            {t("trash.inUse", { documents: customer.dependencies.documents, evidence: customer.dependencies.evidence })}
                          </p>
                        )}
                        {confirmDelete?.id === customer.id && (
                          <div role="alertdialog" aria-label={t("trash.deletePermanently")} className="rounded-md border-2 border-red-300 bg-red-50 px-4 py-3 text-red-950">
                            <p>{t("trash.confirmDelete", { name: customer.name })}</p>
                            <div className="mt-3 flex gap-2">
                              <Button
                                variant="primary"
                                disabled={busy}
                                onClick={() => {
                                  void run("Customer deletion failed", async () => {
                                    await customers.deletePermanently(customer.id);
                                    await documents.removeCustomerFiles(customer.id);
                                    return t("trash.deleted", { name: customer.name });
                                  });
                                }}
                              >
                                {t("trash.confirm")}
                              </Button>
                              <Button
                                onClick={() => {
                                  setConfirmDelete(null);
                                }}
                              >
                                {t("common.cancel")}
                              </Button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>

            <Panel title={t("trash.documents")} description={t("trash.issuedNote")}>
              {contents.documents.length === 0 ? (
                <EmptyState icon={FileText} message={t("trash.emptyDocuments")} />
              ) : (
                <ul className="divide-y divide-zinc-100">
                  {contents.documents.map((item) => {
                    const label = `${t(`documents.types.${item.type}`)} ${item.displayNumber ?? t("documents.draftNumber")}`;
                    return (
                      <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                        <Link to={`/documents/${item.id}`} className="min-w-48 font-medium text-brand-700">
                          {label}
                        </Link>
                        <StatusBadge status={item.status} />
                        <span className="text-zinc-700">{item.customerName ?? t("documents.noValue")}</span>
                        {item.trashedAt && <span className="text-zinc-500">{t("trash.trashedOn", { date: format.dateTime(item.trashedAt) })}</span>}
                        <Button
                          className="ml-auto"
                          disabled={busy}
                          onClick={() => {
                            void run("Document restore failed", async () => {
                              await documents.restoreFromTrash(item.id, language);
                              return t("trash.restored", { name: label });
                            });
                          }}
                        >
                          {t("trash.restore")}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}
