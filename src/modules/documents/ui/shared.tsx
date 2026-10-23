import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "@/app/use-format";
import { amountInWords } from "@/core/format";
import { asLanguage, resources, type Language } from "@/i18n";
import type { DocumentStatus, DocumentTotals } from "../domain/model";
import type { DocumentValidationCode, FieldError } from "../domain/validation";

export const controlClass = (invalid: boolean) =>
  `h-8 w-full rounded border bg-white px-2 outline-none ${invalid ? "border-red-600" : "border-zinc-300"}`;

export const textareaClass = "min-h-20 w-full rounded border border-zinc-300 bg-white px-2 py-1 outline-none";

export const linkButtonClass =
  "inline-flex h-8 items-center rounded border border-zinc-300 bg-white px-3 text-[13px] font-medium text-zinc-800 hover:bg-zinc-50";

type ValidationKey = `documents.validation.${DocumentValidationCode}`;

export function validationMessage(t: (key: ValidationKey) => string, code: DocumentValidationCode): string {
  switch (code) {
    case "required":
      return t("documents.validation.required");
    case "tooLong":
      return t("documents.validation.tooLong");
    case "tooMany":
      return t("documents.validation.tooMany");
    case "date":
      return t("documents.validation.date");
    case "quantity":
      return t("documents.validation.quantity");
    case "price":
      return t("documents.validation.price");
    case "discount":
      return t("documents.validation.discount");
    case "gstRate":
      return t("documents.validation.gstRate");
    case "advance":
      return t("documents.validation.advance");
    case "rounding":
      return t("documents.validation.rounding");
    case "placeOfSupply":
      return t("documents.validation.placeOfSupply");
    case "customerRequired":
      return t("documents.validation.customerRequired");
    case "customerInactive":
      return t("documents.validation.customerInactive");
    case "productInactive":
      return t("documents.validation.productInactive");
    case "customerState":
      return t("documents.validation.customerState");
    case "issuerRequired":
      return t("documents.validation.issuerRequired");
    case "issuerState":
      return t("documents.validation.issuerState");
    case "issuerGstin":
      return t("documents.validation.issuerGstin");
    case "noLines":
      return t("documents.validation.noLines");
    case "overConverted":
      return t("documents.validation.overConverted");
    case "total":
      return t("documents.validation.total");
    case "prefix":
      return t("documents.validation.prefix");
    case "digits":
      return t("documents.validation.digits");
    case "sequence":
      return t("documents.validation.sequence");
    case "sequenceInUse":
      return t("documents.validation.sequenceInUse");
    case "numberRequired":
      return t("documents.validation.numberRequired");
    case "renumberTaken":
      return t("documents.validation.renumberTaken");
    case "termsTooLongForQr":
      return t("documents.validation.termsTooLongForQr");
    case "revisionCustomer":
      return t("documents.validation.revisionCustomer");
    case "revisionFiscalYear":
      return t("documents.validation.revisionFiscalYear");
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

export function errorsByPath(fields: readonly FieldError[]): ReadonlyMap<string, DocumentValidationCode> {
  const map = new Map<string, DocumentValidationCode>();
  for (const field of fields) if (!map.has(field.path)) map.set(field.path, field.code);
  return map;
}

export function Field({
  id,
  label,
  error,
  children,
  className = "",
}: {
  id: string;
  label: string;
  error?: string | undefined;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-zinc-600">
        {label}
      </label>
      {children}
      {error && <p className="mt-1 text-red-700">{error}</p>}
    </div>
  );
}

/** The product unit label in the UI language. The stored code does not change. */
export function unitText(language: Language, unit: string | null): string {
  if (unit === null) return "";
  return Object.entries(resources[language].translation.products.units).find(([code]) => code === unit)?.[1] ?? unit;
}

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const { t } = useTranslation();
  const tone =
    status === "FINALIZED"
      ? "border-brand-200 bg-brand-50 text-brand-700"
      : status === "CANCELLED"
        ? "border-red-200 bg-red-50 text-red-700"
        : "border-zinc-300 bg-zinc-50 text-zinc-700";
  return <span className={`inline-flex rounded border px-1.5 py-0.5 text-xs font-medium ${tone}`}>{t(`documents.statuses.${status}`)}</span>;
}

/** Totals exactly as the engine returned them (editor) or as stored on the version (finalized). */
export function TotalsTable({ totals, taxType }: { totals: DocumentTotals; taxType: "INTRA" | "INTER" | null }) {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const language = asLanguage(i18n.resolvedLanguage);
  const row = (label: string, paise: number, strong = false) => (
    <div key={label} className={`flex justify-between gap-6 py-0.5 ${strong ? "font-semibold text-zinc-900" : "text-zinc-700"}`}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{format.money(paise)}</dd>
    </div>
  );
  return (
    <div>
      <dl className="ml-auto max-w-sm">
        {row(t("documents.summary.subtotal"), totals.subtotalPaise)}
        {totals.discountPaise > 0 && row(t("documents.summary.discount"), totals.discountPaise)}
        {row(t("documents.summary.taxable"), totals.taxablePaise)}
        {taxType === "INTRA" && row(t("documents.summary.cgst"), totals.cgstPaise)}
        {taxType === "INTRA" && row(t("documents.summary.sgst"), totals.sgstPaise)}
        {taxType === "INTER" && row(t("documents.summary.igst"), totals.igstPaise)}
        {row(t("documents.summary.totalTax"), totals.totalTaxPaise)}
        {totals.roundingAdjustmentPaise !== 0 && row(t("documents.summary.roundOff"), totals.roundingAdjustmentPaise)}
        {row(t("documents.summary.grandTotal"), totals.grandTotalPaise, true)}
        {totals.totalAdvancePaise > 0 && row(t("documents.summary.totalAdvance"), totals.totalAdvancePaise)}
        {totals.totalAdvancePaise > 0 && row(t("documents.summary.balanceDue"), totals.balanceDuePaise, true)}
      </dl>
      <p className="mt-2 text-right text-zinc-600">
        {t("documents.summary.amountInWords")}: <span className="text-zinc-900">{amountInWords(totals.grandTotalPaise, language)}</span>
      </p>
    </div>
  );
}
