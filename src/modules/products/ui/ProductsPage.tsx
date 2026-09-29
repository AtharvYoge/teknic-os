import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Package, Plus } from "lucide-react";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { PageHeader } from "@/components/ui/PageHeader";
import { toAppError, type AppError } from "@/core/errors";
import type { ProductListItem } from "../domain/model";

/** Product list. Search covers the canonical name, aliases, HSN/SAC and description. */
export function ProductsPage() {
  const { t } = useTranslation();
  const format = useFormat();
  const { products } = useServices();
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<readonly ProductListItem[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const request = useRef(0);

  useEffect(() => {
    const id = ++request.current;
    let active = true;
    void products.listProductCandidates(query).then(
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
  }, [products, query]);

  const money = (paise: number | null) =>
    paise === null ? t("products.noValue") : format.money(paise, { paise: "whenNonZero" });

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title={t("products.title")}
        actions={
          <Link
            to="/products/new"
            className="inline-flex h-8 items-center gap-2 rounded bg-brand-600 px-3 text-[13px] font-medium text-white hover:bg-brand-700"
          >
            <Plus className="size-4" aria-hidden />
            {t("products.add")}
          </Link>
        }
      />

      <div className="mb-4">
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          aria-label={t("products.search")}
          placeholder={t("products.search")}
          className="h-8 w-full max-w-md rounded border border-zinc-300 bg-white px-2 outline-none"
        />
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
            <Package className="size-4" aria-hidden />
            <span>{query.trim() === "" ? t("products.empty") : t("products.noMatches")}</span>
          </div>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-zinc-200 text-zinc-500">
              <tr>
                <th className="px-4 py-2 font-medium">{t("products.columns.machine")}</th>
                <th className="px-4 py-2 font-medium">{t("products.columns.hsn")}</th>
                <th className="px-4 py-2 font-medium">{t("products.columns.gst")}</th>
                <th className="px-4 py-2 font-medium">{t("products.columns.price")}</th>
                <th className="px-4 py-2 font-medium">{t("products.columns.status")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} className="border-t border-zinc-100">
                  <td className="px-4 py-2">
                    <Link to={`/products/${item.id}`} className="font-medium text-zinc-900 hover:text-brand-700">
                      {item.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2 font-mono text-zinc-700">{item.hsnSac ?? t("products.noValue")}</td>
                  <td className="px-4 py-2 text-zinc-700">
                    {item.gstRateBp === null ? t("products.noValue") : format.percent(item.gstRateBp)}
                  </td>
                  <td className="px-4 py-2 text-zinc-800">{money(item.currentPricePaise)}</td>
                  <td className={`px-4 py-2 ${item.isActive ? "text-zinc-800" : "text-zinc-400"}`}>
                    {item.isActive ? t("products.active") : t("products.inactive")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
