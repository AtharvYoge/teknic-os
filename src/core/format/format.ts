import { LANGUAGE_LOCALES, type Language } from "@/i18n/languages";

/**
 * The only place that turns numbers and dates into display text (UI and, later, documents).
 *
 * - Western Arabic digits in every language, including Marathi (₹10,03,000, never ₹१०,०३,०००).
 * - Indian digit grouping (lakh/crore): 1,00,00,000.
 * - Money, quantities and rates are formatted from their stored integers (paise, milli-units,
 *   basis points) with integer arithmetic; no floating-point rounding is involved.
 * - Timestamps are shown in the business time zone; calendar dates (YYYY-MM-DD) never shift.
 */

export const BUSINESS_TIME_ZONE = "Asia/Kolkata";

/** BCP 47 locale with the Latin numbering system forced (`-u-nu-latn`). */
export function intlLocale(language: Language): string {
  return `${LANGUAGE_LOCALES[language]}-u-nu-latn`;
}

function assertSafeInteger(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${what} must be a safe integer, got ${String(value)}`);
  }
}

/** Groups a string of digits the Indian way: last three, then pairs. "1003000" → "10,03,000". */
export function groupIndian(digits: string): string {
  if (!/^\d+$/.test(digits)) throw new RangeError(`Not a digit string: "${digits}"`);
  if (digits.length <= 3) return digits;
  const head = digits.slice(0, -3);
  const tail = digits.slice(-3);
  return `${head.replace(/\B(?=(\d{2})+$)/g, ",")},${tail}`;
}

/** Splits a scaled integer into sign, grouped whole part and zero-padded fraction digits. */
function splitScaled(value: number, scaleDigits: number): { negative: boolean; whole: string; fraction: string } {
  const digits = Math.abs(value).toString().padStart(scaleDigits + 1, "0");
  return {
    negative: value < 0,
    whole: groupIndian(digits.slice(0, -scaleDigits)),
    fraction: digits.slice(-scaleDigits),
  };
}

export interface MoneyFormatOptions {
  /** Prefix with ₹ (default true). */
  symbol?: boolean;
  /** "always" → ₹10,03,000.00 (default); "whenNonZero" → ₹10,03,000 but ₹10,03,000.50. */
  paise?: "always" | "whenNonZero";
}

/** 100300000 paise → "₹10,03,000.00". Same output in every UI language. */
export function formatMoney(paise: number, options: MoneyFormatOptions = {}): string {
  assertSafeInteger(paise, "Money (paise)");
  const { symbol = true, paise: paiseMode = "always" } = options;
  const { negative, whole, fraction } = splitScaled(paise, 2);
  const amount = paiseMode === "whenNonZero" && fraction === "00" ? whole : `${whole}.${fraction}`;
  return `${negative ? "-" : ""}${symbol ? "₹" : ""}${amount}`;
}

/** 2500 milli-units → "2.5"; 1000 → "1"; 12345678 → "12,345.678". */
export function formatQuantity(milli: number): string {
  assertSafeInteger(milli, "Quantity (milli-units)");
  const { negative, whole, fraction } = splitScaled(milli, 3);
  const trimmed = fraction.replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${trimmed ? `.${trimmed}` : ""}`;
}

/** 1800 basis points → "18%"; 1250 → "12.5%"; 5 → "0.05%". */
export function formatPercent(basisPoints: number): string {
  assertSafeInteger(basisPoints, "Rate (basis points)");
  const { negative, whole, fraction } = splitScaled(basisPoints, 2);
  const trimmed = fraction.replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${trimmed ? `.${trimmed}` : ""}%`;
}

/** Plain counts and ordinary numbers (not money, quantities or rates). */
export function formatNumber(value: number, language: Language, maximumFractionDigits = 0): string {
  return new Intl.NumberFormat(intlLocale(language), {
    numberingSystem: "latn",
    maximumFractionDigits,
  }).format(value);
}

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A calendar date string (YYYY-MM-DD) is a business date: it is displayed as written, in any time
 * zone. Anything else (Date, ISO timestamp) is an instant, displayed in the business time zone.
 */
function toInstant(value: Date | string): { date: Date; timeZone: string } {
  if (typeof value === "string") {
    const match = CALENDAR_DATE.exec(value);
    if (match) {
      const [, y, m, d] = match;
      return { date: new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))), timeZone: "UTC" };
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw new RangeError(`Not a date: "${value}"`);
    return { date: parsed, timeZone: BUSINESS_TIME_ZONE };
  }
  if (Number.isNaN(value.getTime())) throw new RangeError("Invalid Date");
  return { date: value, timeZone: BUSINESS_TIME_ZONE };
}

export type DateStyle = "document" | "medium" | "long";

/**
 * - document: 27/09/2026 (as printed on Teknic documents)
 * - medium:   27 Sept 2026 / 27 सप्टें, 2026
 * - long:     Sunday, 27 September 2026 / रविवार, 27 सप्टेंबर, 2026
 */
export function formatDate(value: Date | string, language: Language, style: DateStyle = "document"): string {
  const { date, timeZone } = toInstant(value);
  if (style === "document") {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
    return `${part("day")}/${part("month")}/${part("year")}`;
  }
  const options: Intl.DateTimeFormatOptions =
    style === "long"
      ? { weekday: "long", day: "numeric", month: "long", year: "numeric" }
      : { day: "numeric", month: "short", year: "numeric" };
  return new Intl.DateTimeFormat(intlLocale(language), { ...options, timeZone, numberingSystem: "latn" }).format(date);
}

/** An instant as date and time in the business time zone: "27/09/2026, 2:05 pm". */
export function formatDateTime(value: Date | string, language: Language): string {
  const { date } = toInstant(value);
  const time = new Intl.DateTimeFormat(intlLocale(language), {
    timeZone: BUSINESS_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
    numberingSystem: "latn",
  }).format(date);
  return `${formatDate(date, language, "document")}, ${time}`;
}
