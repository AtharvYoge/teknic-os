import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { FileText, Plus } from "lucide-react";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { toAppError, type AppError } from "@/core/errors";
import { DOCUMENT_TYPES } from "@/modules/company";
import { DOCUMENT_STATUSES, emptySearch, type DocumentListItem, type DocumentSearch } from "../domain/model";
import { DraftPreviewViewer } from "./DraftPreview";
import { StatusBadge } from "./shared";

/** One list for every document type. Deterministic search: number, customer name, customer GSTIN. */
export function DocumentsPage() {
  const { t } = useTranslation();
  const format = useFormat();
  const { documents } = useServices();
  const [filters, setFilters] = useState<DocumentSearch>(emptySearch);
  const [rows, setRows] = useState<readonly DocumentListItem[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const navigate = useNavigate();
  const request = useRef(0);

  useEffect(() => {
    const id = ++request.current;
    let active = true;
    void documents.search(filters).then(
      (found) => {
        if (active && request.current === id) {
          setRows(found);
          setError(null);
        }
      },
      (cause: unknown) => {
        if (active && request.current === id) setError(toAppError(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [documents, filters]);

  const filtered =
    filters.query.trim() !== "" || filters.type !== null || filters.status !== null || (filters.spiral ?? null) !== null || (filters.layout ?? null) !== null || filters.dateFrom !== "" || filters.dateTo !== "";

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title={t("documents.title")}
        subtitle={t("documents.subtitle")}
        actions={DOCUMENT_TYPES.map((type) => (
          <Link
            key={type}
            to={`/documents/new/${type}`}
            className="inline-flex h-8 items-center gap-2 rounded bg-brand-600 px-3 text-[13px] font-medium text-white hover:bg-brand-700"
          >
            <Plus className="size-4" aria-hidden />
            {t(`documents.new.${type}`)}
          </Link>
        ))}
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <input
          type="search"
          value={filters.query}
          onChange={(event) => {
            setFilters((current) => ({ ...current, query: event.target.value }));
          }}
          aria-label={t("documents.search")}
          placeholder={t("documents.search")}
          className="h-8 w-full max-w-sm rounded border border-zinc-300 bg-white px-2 outline-none"
        />
        <label className="flex flex-col text-zinc-600">
          {t("documents.filterType")}
          <select
            value={filters.type ?? ""}
            onChange={(event) => {
              const value = DOCUMENT_TYPES.find((type) => type === event.target.value) ?? null;
              setFilters((current) => ({ ...current, type: value }));
            }}
            className="h-8 rounded border border-zinc-300 bg-white px-2"
          >
            <option value="">{t("documents.filterAll")}</option>
            {DOCUMENT_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`documents.types.${type}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-zinc-600">
          {t("documents.filterStatus")}
          <select
            value={filters.status ?? ""}
            onChange={(event) => {
              const value = DOCUMENT_STATUSES.find((status) => status === event.target.value) ?? null;
              setFilters((current) => ({ ...current, status: value }));
            }}
            className="h-8 rounded border border-zinc-300 bg-white px-2"
          >
            <option value="">{t("documents.filterAll")}</option>
            {DOCUMENT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`documents.statuses.${status}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-zinc-600">
          {t("documents.spiral.layout")}
          <select
            value={filters.layout ?? (filters.spiral === true ? "SPIRAL" : filters.spiral === false ? "STANDARD" : "")}
            onChange={(event) => {
              const value = event.target.value;
              const layout = value === "SPIRAL" || value === "SLICER" || value === "STANDARD" ? value : null;
              setFilters((current) => ({ ...current, spiral: null, layout }));
            }}
            className="h-8 rounded border border-zinc-300 bg-white px-2"
          >
            <option value="">{t("documents.spiral.filterAll")}</option>
            <option value="SPIRAL">{t("documents.spiral.filterSpiral")}</option>
            <option value="SLICER">{t("documents.spiral.filterSlicer")}</option>
            <option value="STANDARD">{t("documents.spiral.filterStandard")}</option>
          </select>
        </label>
        <label className="flex flex-col text-zinc-600">
          {t("documents.filterFrom")}
          <input
            type="date"
            value={filters.dateFrom}
            onChange={(event) => {
              setFilters((current) => ({ ...current, dateFrom: event.target.value }));
            }}
            className="h-8 rounded border border-zinc-300 bg-white px-2"
          />
        </label>
        <label className="flex flex-col text-zinc-600">
          {t("documents.filterTo")}
          <input
            type="date"
            value={filters.dateTo}
            onChange={(event) => {
              setFilters((current) => ({ ...current, dateTo: event.target.value }));
            }}
            className="h-8 rounded border border-zinc-300 bg-white px-2"
          />
        </label>
      </div>

      {error && (
        <p role="alert" className="mb-4 text-red-700">
          {t(error.messageKey, error.params)}
        </p>
      )}

      <div className="overflow-hidden rounded-md border border-zinc-200 bg-white">
        {rows === null ? (
          <p className="px-4 py-6 text-zinc-500">{t("common.loading")}</p>
        ) : rows.length === 0 ? (
          <div className="flex items-center gap-3 px-4 py-6 text-zinc-500">
            <FileText className="size-4" aria-hidden />
            <span>{filtered ? t("documents.noMatches") : t("documents.empty")}</span>
          </div>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-zinc-200 text-zinc-500">
              <tr>
                <th className="px-4 py-2 font-medium">{t("documents.columns.number")}</th>
                <th className="px-4 py-2 font-medium">{t("documents.columns.type")}</th>
                <th className="px-4 py-2 font-medium">{t("documents.columns.customer")}</th>
                <th className="px-4 py-2 font-medium">{t("documents.columns.date")}</th>
                <th className="px-4 py-2 text-right font-medium">{t("documents.columns.total")}</th>
                <th className="px-4 py-2 font-medium">{t("documents.columns.status")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} className="border-t border-zinc-100">
                  <td className="px-4 py-2">
                    <Link to={`/documents/${item.id}`} className="font-medium text-zinc-900 hover:text-brand-700">
                      {item.displayNumber ?? t("documents.draftNumber")}
                    </Link>
                    {item.spiral && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                        {t("documents.spiral.badge")}
                      </span>
                    )}
                    {item.slicer && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                        {t("documents.spiral.badgeSlicer")}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-zinc-700">{t(`documents.types.${item.type}`)}</td>
                  <td className="px-4 py-2 text-zinc-700">{item.customerName ?? t("documents.noValue")}</td>
                  <td className="px-4 py-2 text-zinc-700">{format.date(item.documentDate)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-zinc-900">
                    {item.grandTotalPaise === null ? t("documents.noValue") : format.money(item.grandTotalPaise)}
                  </td>
                  <td className="px-4 py-2">
                    <span className="flex items-center gap-2">
                      <StatusBadge status={item.status} />
                      {item.status === "DRAFT" && (
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setPreviewing(item.id);
                          }}
                        >
                          {t("preview.button")}
                        </Button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {previewing && (
        <DraftPreviewViewer
          documentId={previewing}
          onBack={() => {
            setPreviewing(null);
          }}
          onFinalize={() => {
            const id = previewing;
            setPreviewing(null);
            void navigate(`/documents/${id}`);
          }}
        />
      )}
    </div>
  );
}
