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
import { DocumentValidationError, emptySearch, type DocumentListItem } from "@/modules/documents";
import { StatusBadge, controlClass, validationMessage } from "@/modules/documents/ui/shared";
import { daysLeftInTrash } from "../trash-retention";

interface TrashContents {
  customers: readonly TrashedCustomer[];
  documents: readonly DocumentListItem[];
  /** When the lists were read; the days left are counted from it. */
  loadedAt: number;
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
  const [renumbering, setRenumbering] = useState<{
    id: string;
    step: "ask" | "number";
    value: string;
    error: string | null;
    fiscalYear: string;
    current: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  useEffect(() => {
    if (!isOwner) return;
    let active = true;
    void Promise.all([customers.trash(), documents.search({ ...emptySearch(), trashed: true })]).then(
      ([trashedCustomers, trashedDocuments]) => {
        if (active) setContents({ customers: trashedCustomers, documents: trashedDocuments, loadedAt: Date.now() });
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

  const restoreDocument = (item: DocumentListItem, label: string, sequence?: number) => {
    void run("Document restore failed", async () => {
      await documents.restoreFromTrash(item.id, language, sequence === undefined ? undefined : { sequence });
      setRenumbering(null);
      return t("trash.restored", { name: label });
    });
  };

  const submitRenumber = async (item: DocumentListItem, label: string) => {
    if (!renumbering) return;
    const text = renumbering.value.trim();
    if (!/^\d+$/.test(text) || Number(text) < 1) {
      setRenumbering({ ...renumbering, error: validationMessage(t, "sequence") });
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await documents.restoreFromTrash(item.id, language, { sequence: Number(text) });
      setRenumbering(null);
      setNotice(t("trash.restored", { name: label }));
      setReload((value) => value + 1);
    } catch (cause) {
      if (cause instanceof DocumentValidationError) {
        const code = cause.fields[0]?.code ?? "sequence";
        setRenumbering({ ...renumbering, error: validationMessage(t, code) });
      } else {
        const appError = toAppError(cause);
        setError(appError);
        logger.error("Document restore with a new number failed", { code: appError.code, detail: appError.detail });
        setReload((value) => value + 1);
      }
    } finally {
      setBusy(false);
    }
  };

  const askRenumber = async (item: DocumentListItem) => {
    try {
      const full = await documents.get(item.id);
      setRenumbering({
        id: item.id,
        step: "ask",
        value: "",
        error: null,
        fiscalYear: full.fiscalYear ?? "",
        current: full.displayNumber ?? "",
      });
    } catch (cause) {
      setError(toAppError(cause));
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
            <Panel title={t("trash.customers")} description={t("trash.autoCleanNote")}>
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
                          {!inUse && (
                            <span className="text-zinc-500">{t("trash.daysLeft", { count: daysLeftInTrash(customer.trashedAt, contents.loadedAt) })}</span>
                          )}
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
                            void askRenumber(item);
                          }}
                        >
                          {t("trash.restore")}
                        </Button>
                        {renumbering?.id === item.id && (
                          <div
                            role="alertdialog"
                            aria-label={t("trash.renumberQuestion")}
                            className="basis-full rounded-md border-2 border-amber-300 bg-amber-50 px-4 py-3 text-amber-950"
                          >
                            <p className="font-medium">{t("trash.renumberQuestion")}</p>
                            {renumbering.step === "ask" ? (
                              <div className="mt-3 flex gap-2">
                                <Button
                                  disabled={busy}
                                  onClick={() => {
                                    restoreDocument(item, label);
                                  }}
                                >
                                  {t("trash.renumberNo")}
                                </Button>
                                <Button
                                  variant="primary"
                                  disabled={busy}
                                  onClick={() => {
                                    setRenumbering({ ...renumbering, step: "number" });
                                  }}
                                >
                                  {t("trash.renumberYes")}
                                </Button>
                                <Button
                                  disabled={busy}
                                  onClick={() => {
                                    setRenumbering(null);
                                  }}
                                >
                                  {t("common.cancel")}
                                </Button>
                              </div>
                            ) : (
                              <div className="mt-2 flex flex-col gap-2">
                                <p>{t("trash.renumberCurrent", { number: renumbering.current })}</p>
                                <label className="max-w-xs text-zinc-700">
                                  {t("trash.renumberLabel", { year: renumbering.fiscalYear })}
                                  <input
                                    value={renumbering.value}
                                    inputMode="numeric"
                                    aria-invalid={renumbering.error !== null}
                                    onChange={(event) => {
                                      setRenumbering({ ...renumbering, value: event.target.value, error: null });
                                    }}
                                    className={controlClass(renumbering.error !== null)}
                                  />
                                </label>
                                {renumbering.error && (
                                  <p role="alert" className="text-red-700">
                                    {renumbering.error}
                                  </p>
                                )}
                                <p className="text-amber-900">{t("trash.renumberWarning")}</p>
                                <div className="flex gap-2">
                                  <Button
                                    variant="primary"
                                    disabled={busy}
                                    onClick={() => {
                                      void submitRenumber(item, label);
                                    }}
                                  >
                                    {t("trash.renumberConfirm")}
                                  </Button>
                                  <Button
                                    disabled={busy}
                                    onClick={() => {
                                      setRenumbering(null);
                                    }}
                                  >
                                    {t("common.cancel")}
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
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
