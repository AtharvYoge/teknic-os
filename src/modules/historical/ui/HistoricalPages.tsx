import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { hostMessage } from "@/core/platform/design";
import { normalizeFolderPath, readHistoricalPdfText, VAULT_FILE_LIMIT } from "@/core/platform/files";
import { createUlid } from "@/core/ids";
import { isTauri, listHistoricalFiles, readHistoricalFile } from "@/core/platform";
import { emptyCustomerInput, type CustomerService } from "@/modules/customers";
import type { ProductService } from "@/modules/products";
import {
  LOW_CONFIDENCE,
  type EvidenceDocument,
  type ExtractionMethod,
  type FieldReviewStatus,
  type HistoricalClassification,
  type HistoricalFieldKey,
  type ImportProgress,
} from "../domain/model";
import type { HistoricalService } from "../services/historical-service";
import { desktopOcrEngine } from "../ocr/desktop";
import { isQueueFilter, isQueueSort, QUEUE_FILTERS, QUEUE_SORTS, reviewQueue, type QueueFilter, type QueueSort } from "../review/queue";
import { presentField } from "../verification/present";

const CANDIDATE_LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

function fieldKey(key: HistoricalFieldKey): "historical.fields.customer_name" {
  return `historical.fields.${key}` as "historical.fields.customer_name";
}

function statusKey(status: EvidenceDocument["status"]): "historical.statuses.IMPORTED" {
  return `historical.statuses.${status}` as "historical.statuses.IMPORTED";
}

function kindKey(kind: HistoricalClassification): "historical.kinds.UNKNOWN" {
  return `historical.kinds.${kind}` as "historical.kinds.UNKNOWN";
}

function extractionKey(method: ExtractionMethod): "historical.extractionNative" | "historical.extractionOcr" | "historical.extractionUnreadable" | "historical.extractionFailed" {
  if (method === "ocr") return "historical.extractionOcr";
  if (method === "unreadable") return "historical.extractionUnreadable";
  if (method === "failed") return "historical.extractionFailed";
  return "historical.extractionNative";
}

function filterKey(filter: QueueFilter): "historical.filters.all" {
  return `historical.filters.${filter}` as "historical.filters.all";
}

function sortKey(sort: QueueSort): "historical.sort.newest" {
  return `historical.sort.${sort}` as "historical.sort.newest";
}

function fieldStatusKey(status: FieldReviewStatus): "historical.fieldStatuses.AUTO" {
  return `historical.fieldStatuses.${status}` as "historical.fieldStatuses.AUTO";
}

function candidateLetter(index: number): string {
  return CANDIDATE_LETTERS[index] ?? String(index + 1);
}

interface LoadedRecord {
  document: EvidenceDocument | null;
  prices: readonly { pricePaise: number; observedOn: string | null; filename: string }[];
  customerMatch: readonly { id: string; name: string }[];
  productMatch: readonly { id: string; name: string }[];
  linkedCustomer: string | null;
  linkedProduct: string | null;
  approvedPaise: number | null;
}

async function loadRecord(
  documentId: string,
  historical: HistoricalService,
  customers: CustomerService,
  products: ProductService,
  customerQuery: string,
  productQuery: string,
): Promise<LoadedRecord> {
  const empty: LoadedRecord = {
    document: null,
    prices: [],
    customerMatch: [],
    productMatch: [],
    linkedCustomer: null,
    linkedProduct: null,
    approvedPaise: null,
  };
  const found = await historical.get(documentId);
  if (!found) return empty;
  const label = found.fields.find((field) => field.key === "product_name")?.value ?? "";
  const customerName = found.fields.find((field) => field.key === "customer_name")?.value ?? "";
  const customerLookup = customerQuery.trim();
  const productLookup = productQuery.trim();
  const customerNeedle = customerLookup !== "" ? customerLookup : customerName;
  const productNeedle = productLookup !== "" ? productLookup : label;
  const [observed, links, customerHits, productHits] = await Promise.all([
    label === "" ? Promise.resolve([]) : historical.prices(label),
    historical.links(found.id),
    customerNeedle === "" ? Promise.resolve([]) : customers.search(customerNeedle),
    productNeedle === "" ? Promise.resolve([]) : products.listProductCandidates(productNeedle),
  ]);
  const customerMatch = customerLookup !== ""
    ? customerHits.map((item) => ({ id: item.id, name: item.name }))
    : historical.suggestions(customerName, customerHits.map((item) => ({ id: item.id, name: item.name })));
  const productMatch = productLookup !== ""
    ? productHits.map((item) => ({ id: item.id, name: item.name }))
    : historical.suggestions(label, productHits.map((item) => ({ id: item.id, name: item.name })));
  const customerLink = links.find((link) => link.entityType === "customer");
  const productLink = links.find((link) => link.entityType === "product");
  let linkedCustomer: string | null = null;
  let linkedProduct: string | null = null;
  let approvedPaise: number | null = null;
  if (customerLink) {
    const customer = await customers.get(customerLink.entityId).catch(() => null);
    linkedCustomer = customer?.name ?? customerLink.entityId;
  }
  if (productLink) {
    const product = await products.findProduct(productLink.entityId).catch(() => null);
    linkedProduct = product?.name ?? productLink.entityId;
    approvedPaise = await products.resolveCurrentApprovedPrice(productLink.entityId).catch(() => null);
  }
  return { document: found, prices: observed, customerMatch, productMatch, linkedCustomer, linkedProduct, approvedPaise };
}

/** Import center and review queue. Scanning runs through the service and yields between files. */
export function HistoricalImportPage() {
  const { t } = useTranslation();
  const format = useFormat();
  const { historical } = useServices();
  const [folder, setFolder] = useState("");
  const [rows, setRows] = useState<readonly EvidenceDocument[] | null>(null);
  const [report, setReport] = useState<ImportProgress | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(false);
  const stopper = useRef<AbortController | null>(null);
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [sort, setSort] = useState<QueueSort>("newest");
  const [query, setQuery] = useState("");

  useEffect(() => {
    let active = true;
    void historical.list(200).then(
      (found) => {
        if (active) setRows(found);
      },
      (cause: unknown) => {
        if (active) setError(toAppError(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [historical]);

  async function scan() {
    const root = normalizeFolderPath(folder);
    if (root === "" || busy) return;
    if (!isTauri()) {
      setNotice(t("historical.desktopOnly"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setStopped(false);
    const controller = new AbortController();
    stopper.current = controller;
    try {
      const next = await historical.importFolder(
        root,
        {
          list: async (path) =>
            (await listHistoricalFiles(path)).map((file) => ({
              path: file.path,
              name: file.name,
              size: file.size,
              modifiedAt: file.modifiedAt,
            })),
          read: (path) => readHistoricalFile(root, path),
          pdfText: (path) => readHistoricalPdfText(root, path),
        },
        {
          ocr: desktopOcrEngine(root),
          signal: controller.signal,
          // A new object so React re-renders; the item list is not shown, so it is not copied.
          onProgress: (progress) => {
            setReport({ ...progress });
          },
        },
      );
      setReport(next);
      setStopped(controller.signal.aborted);
      setRows(await historical.list(200));
    } catch (cause) {
      const message = hostMessage(cause);
      if (message.includes("folder_not_found") || message.includes("not a folder")) {
        setError(null);
        setNotice(t("historical.folderNotFound"));
      } else setError(toAppError(cause));
    } finally {
      stopper.current = null;
      setBusy(false);
    }
  }

  const stored = rows ?? [];
  const visible = reviewQueue(stored, { filter, sort, query });
  const count = (kind: HistoricalClassification) => stored.filter((row) => row.classification === kind).length;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <PageHeader title={t("historical.title")} subtitle={t("historical.subtitle")} />
      <Panel title={t("historical.scan")}>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-64 flex-1 flex-col gap-1 text-[13px] text-zinc-600">
            {t("historical.folder")}
            <input
              className="rounded border border-zinc-300 px-2 py-1 text-zinc-900"
              value={folder}
              onChange={(event) => {
                setFolder(event.target.value);
              }}
            />
          </label>
          <Button
            onClick={() => {
              void scan();
            }}
          >
            {busy ? t("historical.scanning") : t("historical.scan")}
          </Button>
          {busy && (
            <Button
              onClick={() => {
                stopper.current?.abort();
              }}
            >
              {t("historical.stop")}
            </Button>
          )}
        </div>
        {report && report.found >= VAULT_FILE_LIMIT && (
          <p className="mt-3 text-[13px] text-amber-700">{t("historical.capped", { limit: format.number(VAULT_FILE_LIMIT) })}</p>
        )}
        {stopped && <p className="mt-3 text-[13px] text-zinc-600">{t("historical.stopped")}</p>}
        {notice && <p className="mt-3 text-[13px] text-zinc-600">{notice}</p>}
        {error && <p className="mt-3 text-[13px] text-red-700">{t(error.messageKey, error.params)}</p>}
        {report && (
          <dl className="mt-4 grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-4">
            {(
              [
                ["found", report.found],
                ["imported", report.imported],
                ["already", report.alreadyImported],
                ["duplicates", report.duplicates],
                ["changed", report.changed],
                ["failed", report.failed],
                ["unreadable", report.unreadable],
              ] as const
            ).map(([key, value]) => (
              <div key={key}>
                <dt className="text-zinc-500">{t(`historical.${key}`)}</dt>
                <dd className="font-medium text-zinc-900">{format.number(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </Panel>
      <Panel title={t("historical.title")}>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-[13px] text-zinc-600">
            {t("historical.show")}
            <select
              className="rounded border border-zinc-300 px-2 py-1 text-zinc-900"
              value={filter}
              onChange={(event) => {
                const next = event.target.value;
                if (isQueueFilter(next)) setFilter(next);
              }}
            >
              {QUEUE_FILTERS.map((item) => (
                <option key={item} value={item}>
                  {t(filterKey(item))}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[13px] text-zinc-600">
            {t("historical.sortBy")}
            <select
              className="rounded border border-zinc-300 px-2 py-1 text-zinc-900"
              value={sort}
              onChange={(event) => {
                const next = event.target.value;
                if (isQueueSort(next)) setSort(next);
              }}
            >
              {QUEUE_SORTS.map((item) => (
                <option key={item} value={item}>
                  {t(sortKey(item))}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-[13px] text-zinc-600">
            {t("historical.queueQuery")}
            <input
              className="rounded border border-zinc-300 px-2 py-1 text-zinc-900"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
          </label>
        </div>
        <dl className="mb-4 grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-5">
          {(
            [
              ["quotations", count("QUOTATION")],
              ["proforma", count("PROFORMA_INVOICE")],
              ["invoices", count("TAX_INVOICE")],
              ["purchaseOrders", count("PURCHASE_ORDER")],
              ["unknown", count("UNKNOWN") + count("OTHER")],
            ] as const
          ).map(([key, value]) => (
            <div key={key}>
              <dt className="text-zinc-500">{t(`historical.${key}`)}</dt>
              <dd className="font-medium text-zinc-900">{format.number(value)}</dd>
            </div>
          ))}
        </dl>
        {rows && stored.length === 0 && <p className="text-[13px] text-zinc-500">{t("historical.empty")}</p>}
        {rows && stored.length > 0 && visible.length === 0 && <p className="text-[13px] text-zinc-500">{t("historical.queueEmpty")}</p>}
        <ul className="divide-y divide-zinc-100">
          {visible.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
              <div>
                <p className="font-medium text-zinc-900">{row.filename}</p>
                <p className="text-zinc-500">
                  {t(kindKey(row.classification))} · {t(statusKey(row.status))} · {t(extractionKey(row.extraction))}
                </p>
              </div>
              <Link className="text-zinc-900 underline" to={`/vault/${row.id}`}>
                {t("historical.open")}
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

/** One historical record: fields, conflicts, verification and explicit master links. */
export function HistoricalDocumentPage() {
  const { t } = useTranslation();
  const format = useFormat();
  const { documentId = "" } = useParams();
  const { historical, customers, products } = useServices();
  const [document, setDocument] = useState<EvidenceDocument | null>(null);
  const [prices, setPrices] = useState<readonly { pricePaise: number; observedOn: string | null; filename: string }[]>([]);
  const [customerMatch, setCustomerMatch] = useState<readonly { id: string; name: string }[]>([]);
  const [productMatch, setProductMatch] = useState<readonly { id: string; name: string }[]>([]);
  const [linkedCustomer, setLinkedCustomer] = useState<string | null>(null);
  const [linkedProduct, setLinkedProduct] = useState<string | null>(null);
  const [approvedPaise, setApprovedPaise] = useState<number | null>(null);
  const [customerQuery, setCustomerQuery] = useState("");
  const [productQuery, setProductQuery] = useState("");
  const [customerPreview, setCustomerPreview] = useState<{ name: string; detail: string } | null>(null);
  const [productPreview, setProductPreview] = useState<{ name: string; approvedPaise: number | null } | null>(null);
  const [editKey, setEditKey] = useState<HistoricalFieldKey | null>(null);
  const [editValue, setEditValue] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [actionError, setActionError] = useState<AppError | null>(null);

  function show(loaded: LoadedRecord) {
    setDocument(loaded.document);
    setPrices(loaded.prices);
    setCustomerMatch(loaded.customerMatch);
    setProductMatch(loaded.productMatch);
    setLinkedCustomer(loaded.linkedCustomer);
    setLinkedProduct(loaded.linkedProduct);
    setApprovedPaise(loaded.approvedPaise);
  }

  useEffect(() => {
    const gate = { active: true };
    void loadRecord(documentId, historical, customers, products, "", "").then(
      (loaded) => {
        if (!gate.active) return;
        setDocument(loaded.document);
        setPrices(loaded.prices);
        setCustomerMatch(loaded.customerMatch);
        setProductMatch(loaded.productMatch);
        setLinkedCustomer(loaded.linkedCustomer);
        setLinkedProduct(loaded.linkedProduct);
        setApprovedPaise(loaded.approvedPaise);
      },
      (cause: unknown) => {
        if (gate.active) setError(toAppError(cause));
      },
    );
    return () => {
      gate.active = false;
    };
  }, [customers, documentId, historical, products]);

  async function reload() {
    show(await loadRecord(documentId, historical, customers, products, customerQuery, productQuery));
  }

  async function run(action: () => Promise<void>) {
    setActionError(null);
    try {
      await action();
      await reload();
    } catch (cause) {
      setActionError(toAppError(cause));
    }
  }

  async function link(entityType: "customer" | "product", entityId: string) {
    if (!document) return;
    await historical.link(document.id, entityType, entityId, new Date().toISOString(), createUlid());
  }

  async function createCustomer() {
    if (!document || document.status !== "VERIFIED" || linkedCustomer) return;
    const name = document.fields.find((field) => field.key === "customer_name");
    if (!name || name.fieldStatus === "REJECTED" || name.value.trim() === "") return;
    const gstinField = document.fields.find((field) => field.key === "customer_gstin");
    const gstin = gstinField && (gstinField.fieldStatus === "CONFIRMED" || gstinField.fieldStatus === "CORRECTED") ? gstinField.value.trim() : "";
    const created = await customers.create({ ...emptyCustomerInput(), name: name.value.trim(), gstin });
    await historical.link(document.id, "customer", created.id, new Date().toISOString(), createUlid());
  }

  if (error) return <p className="text-[13px] text-red-700">{t(error.messageKey, error.params)}</p>;
  if (!document) return <p className="text-[13px] text-zinc-500">{t("common.loading")}</p>;

  const customerName = document.fields.find((field) => field.key === "customer_name");
  const canCreateCustomer = document.status === "VERIFIED" && !linkedCustomer && customerName !== undefined && customerName.fieldStatus !== "REJECTED" && customerName.value.trim() !== "";

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <PageHeader
        title={document.filename}
        subtitle={t("historical.subtitle")}
        actions={
          <Link className="text-[13px] text-zinc-700 underline" to="/vault">
            {t("historical.title")}
          </Link>
        }
      />
      <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-950">
        {t("historical.historicalEvidence")}. {t("historical.notAuthoritative")}
      </p>
      <Panel title={t("historical.status")}>
        <dl className="grid gap-2 text-[13px] sm:grid-cols-2">
          <div>
            <dt className="text-zinc-500">{t("historical.filename")}</dt>
            <dd>{document.filename}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">{t("historical.status")}</dt>
            <dd>{t(statusKey(document.status))}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">{t("historical.extraction")}</dt>
            <dd>{t(extractionKey(document.extraction))}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">{t("historical.classification")}</dt>
            <dd>
              {t(kindKey(document.classification))} ({format.percent(document.classificationConfidence)})
            </dd>
          </div>
          <div>
            <dt className="text-zinc-500">{t("historical.documentNumber")}</dt>
            <dd>{document.documentNumber ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">{t("historical.documentDate")}</dt>
            <dd>{document.documentDate ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">{t("historical.sourcePath")}</dt>
            <dd className="break-all">{document.sourcePath}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">{t("historical.importedAt")}</dt>
            <dd>{format.dateTime(document.importedAt)}</dd>
          </div>
          {document.previousDocumentId && (
            <div>
              <dt className="text-zinc-500">{t("historical.previous")}</dt>
              <dd>
                <Link className="underline" to={`/vault/${document.previousDocumentId}`}>
                  {document.previousDocumentId}
                </Link>
              </dd>
            </div>
          )}
        </dl>
        <div className="mt-3 flex gap-2">
          <Button
            onClick={() => {
              void run(() => historical.verify(document.id, new Date().toISOString()));
            }}
          >
            {t("historical.approve")}
          </Button>
          <Button
            onClick={() => {
              void run(() => historical.reject(document.id, new Date().toISOString()));
            }}
          >
            {t("historical.reject")}
          </Button>
        </div>
        {actionError && <p className="mt-3 text-[13px] text-red-700">{t(actionError.messageKey, actionError.params)}</p>}
      </Panel>
      <Panel title={t("historical.extracted")} description={t("historical.reviewHint")}>
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr className="text-zinc-500">
              <th className="py-1 font-medium">{t("historical.field")}</th>
              <th className="py-1 font-medium">{t("historical.extracted")}</th>
              <th className="py-1 font-medium">{t("historical.confidence")}</th>
              <th className="py-1 font-medium">{t("historical.fieldReview")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {document.fields.map((field) => {
              const shown = presentField(field);
              return (
                <tr key={field.id} className="border-t border-zinc-100 align-top">
                  <td className="py-2">{t(fieldKey(field.key))}</td>
                  <td className="py-2">
                    <div>
                      {t("historical.printedValue")}: {shown.printed}
                    </div>
                    {shown.searchValue !== null ? (
                      <div className="text-zinc-500">
                        {t("historical.searchValue")}: {shown.searchValue}
                      </div>
                    ) : null}
                    {shown.corrected !== null ? (
                      <div>
                        {t("historical.correctedValue")}: {shown.corrected}
                      </div>
                    ) : null}
                    {shown.candidates.length > 1
                      ? shown.candidates.map((candidate, index) => (
                          <div key={`${candidate}-${String(index)}`} className="text-zinc-500">
                            {t("historical.candidate", { name: candidateLetter(index) })}: {candidate}
                          </div>
                        ))
                      : null}
                    {field.page !== null ? <div className="text-zinc-500">{t("historical.page", { page: field.page })}</div> : null}
                  </td>
                  <td className="py-2">
                    {format.percent(field.confidence)}
                    {field.confidence < LOW_CONFIDENCE ? ` · ${t("historical.lowConfidence")}` : ""}
                  </td>
                  <td className="py-2">{t(fieldStatusKey(field.fieldStatus))}</td>
                  <td className="py-2 text-right">
                    <div className="flex justify-end gap-1">
                      <Button
                        onClick={() => {
                          void run(() => historical.acceptField(document.id, field.key));
                        }}
                      >
                        {t("historical.acceptField")}
                      </Button>
                      <Button
                        onClick={() => {
                          setEditKey(field.key);
                          setEditValue(field.value);
                        }}
                      >
                        {t("historical.edit")}
                      </Button>
                      <Button
                        onClick={() => {
                          void run(() => historical.rejectField(document.id, field.key));
                        }}
                      >
                        {t("historical.rejectField")}
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {editKey && (
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await historical.correct(document.id, editKey, editValue);
                setEditKey(null);
              });
            }}
          >
            <label className="flex flex-col gap-1 text-[13px] text-zinc-600">
              {t(fieldKey(editKey))}
              <input
                className="rounded border border-zinc-300 px-2 py-1 text-zinc-900"
                value={editValue}
                onChange={(event) => {
                  setEditValue(event.target.value);
                }}
              />
            </label>
            <Button type="submit">{t("historical.saveEdit")}</Button>
          </form>
        )}
      </Panel>
      <Panel title={t("historical.possibleCustomer")}>
        {linkedCustomer && (
          <div className="text-[13px]">
            <p>
              {t("historical.linkedCustomer")}: {linkedCustomer}
            </p>
            <p className="text-zinc-600">{t("historical.linkIsNotMaster")}</p>
            <Button
              onClick={() => {
                void run(() => historical.unlink(document.id, "customer"));
              }}
            >
              {t("historical.unlink")}
            </Button>
          </div>
        )}
        {customerPreview && (
          <p className="mt-2 text-[13px]">
            {t("historical.selected")}: {customerPreview.name}
            {customerPreview.detail === "" ? "" : ` · ${customerPreview.detail}`}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-[13px] text-zinc-600">
            {t("historical.customerSearch")}
            <input
              className="rounded border border-zinc-300 px-2 py-1 text-zinc-900"
              value={customerQuery}
              onChange={(event) => {
                setCustomerQuery(event.target.value);
              }}
            />
          </label>
          <Button
            onClick={() => {
              void reload().catch((cause: unknown) => {
                setActionError(toAppError(cause));
              });
            }}
          >
            {t("historical.find")}
          </Button>
        </div>
        <ul className="mt-2 space-y-2">
          {customerMatch.map((match) => (
            <li key={match.id} className="flex items-center justify-between gap-2 text-[13px]">
              <span>{match.name}</span>
              <span className="flex gap-1">
                <Button
                  onClick={() => {
                    void customers.get(match.id).then((customer) => {
                      setCustomerPreview({ name: customer.name, detail: customer.billingAddress?.state ?? "" });
                    });
                  }}
                >
                  {t("historical.preview")}
                </Button>
                <Button
                  onClick={() => {
                    void run(() => link("customer", match.id));
                  }}
                >
                  {t("historical.link")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
        {canCreateCustomer && (
          <Button
            className="mt-3"
            onClick={() => {
              void run(createCustomer);
            }}
          >
            {t("historical.createCustomer")}
          </Button>
        )}
      </Panel>
      <Panel title={t("historical.possibleProduct")}>
        {linkedProduct && (
          <div className="text-[13px]">
            <p>
              {t("historical.linkedProduct")}: {linkedProduct}
            </p>
            <p className="text-zinc-600">{t("historical.productLinkIsNotMaster")}</p>
            <Button
              onClick={() => {
                void run(() => historical.unlink(document.id, "product"));
              }}
            >
              {t("historical.unlink")}
            </Button>
          </div>
        )}
        {productPreview && (
          <div className="mt-2 text-[13px]">
            <p>
              {t("historical.selected")}: {productPreview.name}
            </p>
            <p>
              {t("historical.approvedPrice")}: {productPreview.approvedPaise === null ? "—" : format.money(productPreview.approvedPaise)}
            </p>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-[13px] text-zinc-600">
            {t("historical.productSearch")}
            <input
              className="rounded border border-zinc-300 px-2 py-1 text-zinc-900"
              value={productQuery}
              onChange={(event) => {
                setProductQuery(event.target.value);
              }}
            />
          </label>
          <Button
            onClick={() => {
              void reload().catch((cause: unknown) => {
                setActionError(toAppError(cause));
              });
            }}
          >
            {t("historical.find")}
          </Button>
        </div>
        <ul className="mt-2 space-y-2">
          {productMatch.map((match) => (
            <li key={match.id} className="flex items-center justify-between gap-2 text-[13px]">
              <span>{match.name}</span>
              <span className="flex gap-1">
                <Button
                  onClick={() => {
                    void products.findProduct(match.id).then(async (product) => {
                      const price = await products.resolveCurrentApprovedPrice(product.id);
                      setProductPreview({ name: product.name, approvedPaise: price });
                    });
                  }}
                >
                  {t("historical.preview")}
                </Button>
                <Button
                  onClick={() => {
                    void run(() => link("product", match.id));
                  }}
                >
                  {t("historical.link")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={t("historical.prices")} description={t("historical.notApprovedPrice")}>
        <p className="text-[13px] font-medium text-zinc-800">{t("historical.historicalEvidence")}</p>
        {prices.length === 0 && <p className="text-[13px] text-zinc-500">{t("historical.noPrices")}</p>}
        <ul className="space-y-1 text-[13px]">
          {prices.map((price) => (
            <li key={`${price.filename}-${String(price.pricePaise)}`}>
              {format.money(price.pricePaise)}
              {price.observedOn ? ` · ${price.observedOn}` : ""} · {price.filename}
            </li>
          ))}
        </ul>
        {linkedProduct && (
          <div className="mt-3 text-[13px]">
            <p className="font-medium text-zinc-800">{t("historical.approvedPrice")}</p>
            <p>{approvedPaise === null ? "—" : format.money(approvedPaise)}</p>
          </div>
        )}
      </Panel>
    </div>
  );
}
