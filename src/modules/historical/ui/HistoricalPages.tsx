import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { createUlid } from "@/core/ids";
import { isTauri, listHistoricalFiles, readHistoricalFile } from "@/core/platform";
import { LOW_CONFIDENCE, type EvidenceDocument, type ExtractionMethod, type HistoricalClassification, type HistoricalFieldKey, type ImportProgress } from "../domain/model";
import { desktopOcrEngine } from "../ocr/desktop";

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

/** Import center. Scanning runs through the service and yields between files. */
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

  useEffect(() => {
    let active = true;
    void historical.list().then(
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
    const root = folder.trim();
    if (root === "" || busy) return;
    if (!isTauri()) {
      setNotice(t("historical.desktopOnly"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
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
        },
        {
          ocr: desktopOcrEngine(root),
          onProgress: (progress) => {
            setReport({ ...progress, items: [...progress.items] });
          },
        },
      );
      setReport(next);
      setRows(await historical.list());
    } catch (cause) {
      setError(toAppError(cause));
    } finally {
      setBusy(false);
    }
  }

  const stored = rows ?? [];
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
        </div>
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
        {rows && rows.length === 0 && <p className="text-[13px] text-zinc-500">{t("historical.empty")}</p>}
        <ul className="divide-y divide-zinc-100">
          {stored.map((row) => (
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

/** One historical record: extracted fields, confidence, links and observed prices. */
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
  const [editKey, setEditKey] = useState<HistoricalFieldKey | null>(null);
  const [editValue, setEditValue] = useState("");
  const [error, setError] = useState<AppError | null>(null);

  useEffect(() => {
    const gate = { active: true };
    const mounted = () => gate.active;
    void historical.get(documentId).then(
      async (found) => {
        if (!mounted()) return;
        setDocument(found);
        if (!found) return;
        const label = found.fields.find((field) => field.key === "product_name")?.value ?? "";
        const customerName = found.fields.find((field) => field.key === "customer_name")?.value ?? "";
        const [observed, links, customerHits, productHits] = await Promise.all([
          label === "" ? Promise.resolve([]) : historical.prices(label),
          historical.links(found.id),
          customerName === "" ? Promise.resolve([]) : customers.search(customerName),
          label === "" ? Promise.resolve([]) : products.listProductCandidates(label),
        ]);
        if (!mounted()) return;
        setPrices(observed);
        setCustomerMatch(historical.suggestions(customerName, customerHits.map((item) => ({ id: item.id, name: item.name }))));
        setProductMatch(historical.suggestions(label, productHits.map((item) => ({ id: item.id, name: item.name }))));
        const customerLink = links.find((link) => link.entityType === "customer");
        const productLink = links.find((link) => link.entityType === "product");
        if (customerLink) {
          const customer = await customers.get(customerLink.entityId).catch(() => null);
          if (mounted()) setLinkedCustomer(customer?.name ?? customerLink.entityId);
        }
        if (productLink) {
          const product = await products.findProduct(productLink.entityId).catch(() => null);
          if (mounted()) setLinkedProduct(product?.name ?? productLink.entityId);
        }
      },
      (cause: unknown) => {
        if (mounted()) setError(toAppError(cause));
      },
    );
    return () => {
      gate.active = false;
    };
  }, [customers, documentId, historical, products]);

  async function reload() {
    const found = await historical.get(documentId);
    setDocument(found);
    if (!found) return;
    const label = found.fields.find((field) => field.key === "product_name")?.value ?? "";
    setPrices(label === "" ? [] : await historical.prices(label));
  }

  async function link(entityType: "customer" | "product", entityId: string, name: string) {
    if (!document) return;
    await historical.link(document.id, entityType, entityId, new Date().toISOString(), createUlid());
    if (entityType === "customer") setLinkedCustomer(name);
    else setLinkedProduct(name);
  }

  if (error) return <p className="text-[13px] text-red-700">{t(error.messageKey, error.params)}</p>;
  if (!document) return <p className="text-[13px] text-zinc-500">{t("common.loading")}</p>;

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
      <Panel title={t("historical.status")}>
        <dl className="grid gap-2 text-[13px] sm:grid-cols-2">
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
              void historical.verify(document.id, new Date().toISOString()).then(() => reload());
            }}
          >
            {t("historical.approve")}
          </Button>
          <Button
            onClick={() => {
              void historical.reject(document.id, new Date().toISOString()).then(() => reload());
            }}
          >
            {t("historical.reject")}
          </Button>
        </div>
      </Panel>
      <Panel title={t("historical.extracted")}>
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr className="text-zinc-500">
              <th className="py-1 font-medium">{t("historical.field")}</th>
              <th className="py-1 font-medium">{t("historical.extracted")}</th>
              <th className="py-1 font-medium">{t("historical.confidence")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {document.fields.map((field) => (
              <tr key={field.id} className="border-t border-zinc-100">
                <td className="py-1">{t(fieldKey(field.key))}</td>
                <td className="py-1">
                  <div>{field.value}</div>
                  {field.page !== null ? <div className="text-zinc-500">{t("historical.page", { page: field.page })}</div> : null}
                  {field.sourceSpan?.includes(" | ") ? <div className="text-zinc-500">{field.sourceSpan}</div> : null}
                </td>
                <td className="py-1">
                  {format.percent(field.confidence)}
                  {field.confidence < LOW_CONFIDENCE ? ` · ${t("historical.lowConfidence")}` : ""}
                </td>
                <td className="py-1 text-right">
                  <Button
                    onClick={() => {
                      setEditKey(field.key);
                      setEditValue(field.value);
                    }}
                  >
                    {t("historical.edit")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {editKey && (
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void historical.correct(document.id, editKey, editValue).then(() => {
                setEditKey(null);
                return reload();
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
          <p className="text-[13px]">
            {t("historical.linkedCustomer")}: {linkedCustomer}
          </p>
        )}
        <ul className="mt-2 space-y-2">
          {customerMatch.map((match) => (
            <li key={match.id} className="flex items-center justify-between text-[13px]">
              <span>{match.name}</span>
              <Button
                onClick={() => {
                  void link("customer", match.id, match.name);
                }}
              >
                {t("historical.link")}
              </Button>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={t("historical.possibleProduct")}>
        {linkedProduct && (
          <p className="text-[13px]">
            {t("historical.linkedProduct")}: {linkedProduct}
          </p>
        )}
        <ul className="mt-2 space-y-2">
          {productMatch.map((match) => (
            <li key={match.id} className="flex items-center justify-between text-[13px]">
              <span>{match.name}</span>
              <Button
                onClick={() => {
                  void link("product", match.id, match.name);
                }}
              >
                {t("historical.link")}
              </Button>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={t("historical.prices")} description={t("historical.notApprovedPrice")}>
        {prices.length === 0 && <p className="text-[13px] text-zinc-500">{t("historical.noPrices")}</p>}
        <ul className="space-y-1 text-[13px]">
          {prices.map((price) => (
            <li key={`${price.filename}-${String(price.pricePaise)}`}>
              {format.money(price.pricePaise)}
              {price.observedOn ? ` · ${price.observedOn}` : ""} · {price.filename}
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
