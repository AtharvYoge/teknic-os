import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatPercent,
  formatQuantity,
  type DateStyle,
} from "@/core/format";
import { asLanguage } from "@/i18n";

/** The formatting module bound to the current UI language. Components format only through this. */
export function useFormat() {
  const { i18n } = useTranslation();
  const language = asLanguage(i18n.resolvedLanguage);
  return useMemo(
    () => ({
      money: formatMoney,
      quantity: formatQuantity,
      percent: formatPercent,
      number: (value: number, maximumFractionDigits?: number) => formatNumber(value, language, maximumFractionDigits),
      date: (value: Date | string, style?: DateStyle) => formatDate(value, language, style),
      dateTime: (value: Date | string) => formatDateTime(value, language),
    }),
    [language],
  );
}
