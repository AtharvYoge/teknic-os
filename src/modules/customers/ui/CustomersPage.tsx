import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Plus, Users } from "lucide-react";
import { useServices } from "@/app/app-context";
import { PageHeader } from "@/components/ui/PageHeader";
import { toAppError, type AppError } from "@/core/errors";
import { asLanguage, companyStateName } from "@/i18n";
import type { CustomerListItem } from "../domain/model";

/** Customer list. Search covers the canonical name, aliases, GSTIN, PAN and contact person. */
export function CustomersPage() {
  const { t, i18n } = useTranslation();
  const { customers } = useServices();
  const language = asLanguage(i18n.resolvedLanguage);
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<readonly CustomerListItem[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const request = useRef(0);

  useEffect(() => {
    const id = ++request.current;
    let active = true;
    void customers.search(query).then(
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
  }, [customers, query]);

  const stateText = (item: CustomerListItem): string => {
    if (item.billingState) return item.billingState;
    if (item.stateCode) return companyStateName(language, item.stateCode);
    return t("customers.noValue");
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title={t("customers.title")}
        actions={
          <Link
            to="/customers/new"
            className="inline-flex h-8 items-center gap-2 rounded bg-brand-600 px-3 text-[13px] font-medium text-white hover:bg-brand-700"
          >
            <Plus className="size-4" aria-hidden />
            {t("customers.add")}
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
          aria-label={t("customers.search")}
          placeholder={t("customers.search")}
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
            <Users className="size-4" aria-hidden />
            <span>{query.trim() === "" ? t("customers.empty") : t("customers.noMatches")}</span>
          </div>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-zinc-200 text-zinc-500">
              <tr>
                <th className="px-4 py-2 font-medium">{t("customers.columns.name")}</th>
                <th className="px-4 py-2 font-medium">{t("customers.columns.gstin")}</th>
                <th className="px-4 py-2 font-medium">{t("customers.columns.state")}</th>
                <th className="px-4 py-2 font-medium">{t("customers.columns.status")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} className="border-t border-zinc-100">
                  <td className="px-4 py-2">
                    <Link to={`/customers/${item.id}`} className="font-medium text-zinc-900 hover:text-brand-700">
                      {item.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2 font-mono text-zinc-700">{item.gstin ?? t("customers.noValue")}</td>
                  <td className="px-4 py-2 text-zinc-700">{stateText(item)}</td>
                  <td className={`px-4 py-2 ${item.isActive ? "text-zinc-800" : "text-zinc-400"}`}>
                    {item.isActive ? t("customers.active") : t("customers.inactive")}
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
