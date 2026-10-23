import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { FileText, Users } from "lucide-react";
import { useRuntime, useServices } from "@/app/app-context";
import { useIsOwner } from "@/app/session-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { asLanguage } from "@/i18n";
import type { PurgeReport, PurgeRequest } from "@/core/platform";
import type { TrashedCustomer } from "@/modules/customers";
import { DocumentValidationError, emptySearch, type DocumentListItem } from "@/modules/documents";
import { NumberCheckNotice } from "@/modules/documents/ui/NumberCheckNotice";
import { StatusBadge, controlClass, validationMessage } from "@/modules/documents/ui/shared";
import { daysLeftInTrash } from "../trash-retention";

interface TrashContents {
  customers: readonly TrashedCustomer[];
  documents: readonly DocumentListItem[];
  /** When the lists were read; the days left are counted from it. */
  loadedAt: number;
}

type Kind = "document" | "customer";
type Filter = "all" | "documents" | "customers";
const keyOf = (kind: Kind, id: string) => `${kind}:${id}`;

/** One permanent-deletion dialog: what was asked, and the host's dry-run count of it. */
interface PurgeDialog {
  mode: "single" | "selected" | "all";
  items: PurgeRequest["items"];
  report: PurgeReport | null;
  typed: string;
  /** Path of the backup made from this dialog. */
  backup: string | null;
  backingUp: boolean;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
  const { customers, documents, trashHost } = useServices();
  const runtime = useRuntime();
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [purge, setPurge] = useState<PurgeDialog | null>(null);
  const [contents, setContents] = useState<TrashContents | null>(null);
  const [reload, setReload] = useState(0);
  const [renumbering, setRenumbering] = useState<{
    id: string;
    value: string;
    error: string | null;
    fiscalYear: string;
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

  const openPurge = async (mode: PurgeDialog["mode"], items: PurgeRequest["items"]) => {
    if (!trashHost) return;
    if (mode === "all" && contents && contents.customers.length + contents.documents.length === 0) {
      setNotice(t("trash.purge.nothing"));
      return;
    }
    setError(null);
    setNotice(null);
    setPurge({ mode, items, report: null, typed: "", backup: null, backingUp: false });
    try {
      const report = await trashHost.purge({ items, dryRun: true });
      setPurge((open) => (open ? { ...open, report } : open));
    } catch (cause) {
      setPurge(null);
      setError(toAppError(cause));
    }
  };

  const backupNow = async () => {
    if (!trashHost || !purge) return;
    setPurge({ ...purge, backingUp: true });
    try {
      const path = await trashHost.backupNow(runtime.paths.backups);
      setPurge((open) => (open ? { ...open, backup: path, backingUp: false } : open));
    } catch (cause) {
      setPurge((open) => (open ? { ...open, backingUp: false } : open));
      setError(toAppError(cause));
    }
  };

  const confirmPurge = (dialog: PurgeDialog) => {
    if (!trashHost) return;
    void run("Permanent trash deletion failed", async () => {
      const report = await trashHost.purge({ items: dialog.items, dryRun: false });
      setPurge(null);
      setSelected(new Set());
      const purged = report.items.filter((item) => item.outcome === "purged").length;
      const lines = [t("trash.purge.done", { count: purged })];
      for (const item of report.items.filter((entry) => entry.outcome === "inUse")) {
        lines.push(t("trash.purge.kept", { name: item.name, refs: item.referencedBy.join(", ") }));
      }
      const left = [...report.items.flatMap((item) => item.failedFiles), ...report.stillFailing];
      if (left.length > 0) lines.push(t("trash.purge.filesLeft", { files: left.join(", ") }));
      return lines.join(" ");
    });
  };

  const toggle = (key: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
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
        value: "",
        error: null,
        fiscalYear: full.fiscalYear ?? "",
      });
    } catch (cause) {
      setError(toAppError(cause));
    }
  };

  const visibleKeys = contents
    ? [
        ...(filter === "documents" ? [] : contents.customers.map((customer) => keyOf("customer", customer.id))),
        ...(filter === "customers" ? [] : contents.documents.map((item) => keyOf("document", item.id))),
      ]
    : [];
  const targetsOf = (keys: ReadonlySet<string>): NonNullable<PurgeRequest["items"]> =>
    [...keys].map((key) => {
      const [kind, id] = key.split(":") as [Kind, string];
      return { kind, id };
    });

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
            <PurgeToolbar
              available={trashHost !== null}
              busy={busy}
              filter={filter}
              onFilter={(next) => {
                setFilter(next);
                setSelected(new Set());
              }}
              visible={visibleKeys}
              selected={selected}
              onSelectAll={(all) => {
                setSelected(all ? new Set(visibleKeys) : new Set());
              }}
              onDeleteSelected={() => {
                void openPurge("selected", targetsOf(selected));
              }}
              onEmpty={() => {
                void openPurge("all", null);
              }}
            />
            {purge && (
              <PurgeConfirm
                dialog={purge}
                busy={busy}
                onTyped={(typed) => {
                  setPurge({ ...purge, typed });
                }}
                onBackup={() => {
                  void backupNow();
                }}
                onConfirm={() => {
                  confirmPurge(purge);
                }}
                onCancel={() => {
                  setPurge(null);
                }}
              />
            )}
            {filter !== "documents" && (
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
                          {trashHost && (
                            <input
                              type="checkbox"
                              aria-label={t("trash.purge.select", { name: customer.name })}
                              checked={selected.has(keyOf("customer", customer.id))}
                              onChange={() => {
                                toggle(keyOf("customer", customer.id));
                              }}
                            />
                          )}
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
                            {trashHost && (
                              <Button
                                disabled={busy}
                                onClick={() => {
                                  void openPurge("single", [{ kind: "customer", id: customer.id }]);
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
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>

            )}

            {filter !== "customers" && (
            <Panel title={t("trash.documents")} description={t("trash.issuedNote")}>
              {contents.documents.length === 0 ? (
                <EmptyState icon={FileText} message={t("trash.emptyDocuments")} />
              ) : (
                <ul className="divide-y divide-zinc-100">
                  {contents.documents.map((item) => {
                    const label = `${t(`documents.types.${item.type}`)} ${item.displayNumber ?? t("documents.draftNumber")}`;
                    return (
                      <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                        {trashHost && (
                          <input
                            type="checkbox"
                            aria-label={t("trash.purge.select", { name: label })}
                            checked={selected.has(keyOf("document", item.id))}
                            onChange={() => {
                              toggle(keyOf("document", item.id));
                            }}
                          />
                        )}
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
                        {trashHost && (
                          <Button
                            disabled={busy}
                            onClick={() => {
                              void openPurge("single", [{ kind: "document", id: item.id }]);
                            }}
                          >
                            {t("trash.deletePermanently")}
                          </Button>
                        )}
                        {renumbering?.id === item.id && (
                          <div
                            role="alertdialog"
                            aria-label={t("trash.renumberQuestion")}
                            className="basis-full rounded-md border-2 border-amber-300 bg-amber-50 px-4 py-3 text-amber-950"
                          >
                            <p className="font-medium">{t("trash.renumberQuestion")}</p>
                              <div className="mt-2 flex flex-col gap-2">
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
                                <NumberCheckNotice
                                  request={
                                    /^\d+$/.test(renumbering.value.trim()) && Number(renumbering.value.trim()) >= 1
                                      ? {
                                          type: item.type,
                                          documentId: item.id,
                                          documentDate: item.documentDate,
                                          number: renumbering.value.trim(),
                                        }
                                      : null
                                  }
                                />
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
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function PurgeToolbar(props: {
  available: boolean;
  busy: boolean;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  visible: readonly string[];
  selected: ReadonlySet<string>;
  onSelectAll: (all: boolean) => void;
  onDeleteSelected: () => void;
  onEmpty: () => void;
}) {
  const { t } = useTranslation();
  if (!props.available) return <p className="text-zinc-600">{t("trash.purge.unavailable")}</p>;
  const allSelected = props.visible.length > 0 && props.visible.every((key) => props.selected.has(key));
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-zinc-700">
        {t("trash.purge.filter")}
        <select
          value={props.filter}
          onChange={(event) => {
            props.onFilter(event.target.value as Filter);
          }}
          className="rounded border border-zinc-300 px-2 py-1"
        >
          <option value="all">{t("trash.purge.filterAll")}</option>
          <option value="documents">{t("trash.purge.filterDocuments")}</option>
          <option value="customers">{t("trash.purge.filterCustomers")}</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-zinc-700">
        <input
          type="checkbox"
          checked={allSelected}
          disabled={props.visible.length === 0}
          onChange={(event) => {
            props.onSelectAll(event.target.checked);
          }}
        />
        {t("trash.purge.selectAll")}
      </label>
      <Button disabled={props.busy || props.selected.size === 0} onClick={props.onDeleteSelected}>
        {t("trash.purge.deleteSelected", { count: props.selected.size })}
      </Button>
      <Button className="ml-auto" disabled={props.busy} onClick={props.onEmpty}>
        {t("trash.purge.emptyTrash")}
      </Button>
    </div>
  );
}

function PurgeConfirm(props: {
  dialog: PurgeDialog;
  busy: boolean;
  onTyped: (typed: string) => void;
  onBackup: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { dialog } = props;
  const report = dialog.report;
  const word = t("trash.purge.word");
  const purgeable = report?.items.filter((item) => item.outcome === "purged") ?? [];
  const inUse = report?.items.filter((item) => item.outcome === "inUse") ?? [];
  const files = purgeable.reduce((sum, item) => sum + item.files.length, 0);
  const bytes = purgeable.reduce((sum, item) => sum + item.bytes, 0);
  const single = dialog.mode === "single" ? report?.items[0] : undefined;
  const needsWord = dialog.mode !== "single";
  const canConfirm = report !== null && purgeable.length > 0 && (!needsWord || dialog.typed.trim() === word);
  return (
    <div
      role="alertdialog"
      aria-label={single ? t("trash.purge.singleTitle") : t("trash.purge.bulkTitle", { count: purgeable.length })}
      className="rounded-md border-2 border-red-300 bg-red-50 px-4 py-3 text-red-950"
    >
      {!report ? (
        <p>{t("trash.purge.checking")}</p>
      ) : single ? (
        <>
          <p className="font-medium">{t("trash.purge.singleTitle")}</p>
          <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            <dt>{t("trash.purge.item")}</dt>
            <dd>{single.kind === "document" ? t(`documents.types.${single.name}` as "documents.types.QUOTATION") : single.name}</dd>
            <dt>{t("trash.purge.number")}</dt>
            <dd>{single.number ?? "—"}</dd>
            <dt>{t("trash.purge.customer")}</dt>
            <dd>{single.customer ?? "—"}</dd>
            <dt>{t("trash.purge.pdfs")}</dt>
            <dd>{single.files.length}</dd>
            <dt>{t("trash.purge.size")}</dt>
            <dd>{formatBytes(single.bytes)}</dd>
          </dl>
          {single.outcome === "inUse" && <p className="mt-2">{t("trash.purge.kept", { name: single.name, refs: single.referencedBy.join(", ") })}</p>}
          {single.kind === "document" && <p className="mt-2">{t("trash.purge.documentNote")}</p>}
        </>
      ) : (
        <>
          <p className="font-medium">{t("trash.purge.bulkTitle", { count: purgeable.length })}</p>
          <p>
            {t("trash.purge.counts", {
              documents: purgeable.filter((item) => item.kind === "document").length,
              customers: purgeable.filter((item) => item.kind === "customer").length,
              files,
              size: formatBytes(bytes),
            })}
          </p>
          {inUse.length > 0 && <p>{t("trash.purge.keptInUse", { count: inUse.length })}</p>}
          {inUse.map((item) => (
            <p key={item.id} className="text-red-900">
              {t("trash.purge.kept", { name: item.name, refs: item.referencedBy.join(", ") })}
            </p>
          ))}
          <label className="mt-2 flex max-w-xs flex-col gap-1">
            {t("trash.purge.typeWord", { word })}
            <input
              value={dialog.typed}
              onChange={(event) => {
                props.onTyped(event.target.value);
              }}
              className="rounded border border-red-300 px-2 py-1"
            />
          </label>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-red-900">{t("trash.purge.backupFirst")}</span>
        <Button disabled={props.busy || dialog.backingUp} onClick={props.onBackup}>
          {dialog.backingUp ? t("trash.purge.backingUp") : t("trash.purge.backupNow")}
        </Button>
        {dialog.backup !== null && <span>{t("trash.purge.backedUp", { path: dialog.backup })}</span>}
      </div>
      <div className="mt-3 flex gap-2">
        <Button variant="primary" disabled={props.busy || !canConfirm} onClick={props.onConfirm}>
          {t("trash.purge.confirm")}
        </Button>
        <Button onClick={props.onCancel}>{t("common.cancel")}</Button>
      </div>
    </div>
  );
}
