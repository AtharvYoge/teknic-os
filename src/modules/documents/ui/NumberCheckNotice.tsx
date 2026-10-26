import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import type { NumberCheck, NumberCheckRequest } from "../application/numbering";
import type { DocumentType, DuplicateNumber } from "../domain/model";

/** The folders on disk (customers.rs), shown as they are named there. */
const TYPE_FOLDERS: Readonly<Record<DocumentType, string>> = {
  QUOTATION: "Quotations",
  PROFORMA_INVOICE: "Proforma Invoices",
  TAX_INVOICE: "Tax Invoices",
};

function folderOf(item: DuplicateNumber): string {
  return [item.customerName ?? "—", ...(item.spiral ? ["Spiral Machinery"] : item.slicer ? ["Slicer Machinery"] : []), TYPE_FOLDERS[item.type]].join(" / ");
}

/**
 * Live check of a document number while it is typed: what the number will be, whether it is a new
 * independent document (a part with letters), and every other document that already has it. Repeated
 * numbers are allowed (schema 24); this only warns, more strongly for a tax invoice.
 */
export function NumberCheckNotice({ request, describe = false }: { request: NumberCheckRequest | null; describe?: boolean }) {
  const { t } = useTranslation();
  const format = useFormat();
  const { documents } = useServices();
  // The result is kept with the request it answers, so a stale answer is never shown.
  const [answer, setAnswer] = useState<{ key: string; check: NumberCheck | null } | null>(null);
  const key = request === null ? null : JSON.stringify(request);

  useEffect(() => {
    if (key === null) return;
    let active = true;
    const parsed = JSON.parse(key) as NumberCheckRequest;
    void documents.checkNumber(parsed).then(
      (result) => {
        if (active) setAnswer({ key, check: result });
      },
      () => {
        if (active) setAnswer({ key, check: null });
      },
    );
    return () => {
      active = false;
    };
  }, [documents, key]);

  const check = answer !== null && answer.key === key ? answer.check : null;
  if (check === null || check.displayNumber === null || request === null) return null;
  const number = check.displayNumber;
  return (
    <div className="flex flex-col gap-1">
      {describe && (
        <p className="text-zinc-600">
          {check.provisional ? t("documents.number.provisional", { number }) : t("documents.number.chosen", { number })}
        </p>
      )}
      {describe && check.alphanumeric && <p className="text-zinc-700">{t("documents.number.alphanumeric", { number })}</p>}
      {check.duplicates.length > 0 && (
        <div
          role="alert"
          className={
            request.type === "TAX_INVOICE"
              ? "rounded-md border-2 border-red-400 bg-red-50 px-3 py-2 text-red-900"
              : "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950"
          }
        >
          <p className="font-medium">
            {request.type === "TAX_INVOICE"
              ? t("documents.number.duplicateTaxInvoice", { number })
              : t("documents.number.duplicate", { number })}
          </p>
          <ul className="mt-1 flex flex-col gap-1">
            {check.duplicates.map((item) => (
              <li key={item.id}>
                <span>
                  {t("documents.number.existing", {
                    type: t(`documents.types.${item.type}`),
                    number: item.displayNumber ?? "",
                    customer: item.customerName ?? "—",
                    date: format.date(item.documentDate),
                    status: item.trashed ? t("documents.number.inTrash") : t(`documents.statuses.${item.status}`),
                  })}
                </span>{" "}
                <span className="text-zinc-600">{t("documents.number.folder", { folder: folderOf(item) })}</span>{" "}
                <Link to={`/documents/${item.id}`} className="font-medium underline">
                  {t("documents.number.open")}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
