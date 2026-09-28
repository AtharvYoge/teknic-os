import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatPercent,
  formatQuantity,
  groupIndian,
} from "./format";

const DEVANAGARI_DIGITS = /[०-९]/;

describe("groupIndian", () => {
  it.each([
    ["0", "0"],
    ["999", "999"],
    ["1000", "1,000"],
    ["85000", "85,000"],
    ["100000", "1,00,000"],
    ["1003000", "10,03,000"],
    ["10000000", "1,00,00,000"],
    ["123456789012", "1,23,45,67,89,012"],
  ])("%s → %s", (digits, expected) => {
    expect(groupIndian(digits)).toBe(expected);
  });
});

describe("formatMoney", () => {
  it("formats the synthetic reference fixture from paise", () => {
    expect(formatMoney(85000000)).toBe("₹8,50,000.00");
    expect(formatMoney(15300000)).toBe("₹1,53,000.00");
    expect(formatMoney(100300000)).toBe("₹10,03,000.00");
    expect(formatMoney(60300000, { paise: "whenNonZero" })).toBe("₹6,03,000");
  });

  it("keeps paise exact without floating-point rounding", () => {
    expect(formatMoney(1)).toBe("₹0.01");
    expect(formatMoney(99)).toBe("₹0.99");
    expect(formatMoney(100300050, { paise: "whenNonZero" })).toBe("₹10,03,000.50");
    expect(formatMoney(Number.MAX_SAFE_INTEGER)).toBe("₹9,00,71,99,25,47,409.91");
  });

  it("formats zero, negatives and amounts without the symbol", () => {
    expect(formatMoney(0)).toBe("₹0.00");
    expect(formatMoney(-150000)).toBe("-₹1,500.00");
    expect(formatMoney(100300000, { symbol: false })).toBe("10,03,000.00");
  });

  it("refuses non-integer paise instead of guessing", () => {
    expect(() => formatMoney(1.5)).toThrow(RangeError);
    expect(() => formatMoney(Number.NaN)).toThrow(RangeError);
  });
});

describe("formatQuantity and formatPercent", () => {
  it.each([
    [1000, "1"],
    [2500, "2.5"],
    [1, "0.001"],
    [12345678, "12,345.678"],
  ])("quantity %i milli → %s", (milli, expected) => {
    expect(formatQuantity(milli)).toBe(expected);
  });

  it.each([
    [1800, "18%"],
    [1250, "12.5%"],
    [5, "0.05%"],
    [0, "0%"],
  ])("rate %i bp → %s", (bp, expected) => {
    expect(formatPercent(bp)).toBe(expected);
  });
});

describe("Marathi uses Western digits", () => {
  it("formats numbers with Indian grouping and Latin digits", () => {
    expect(formatNumber(1003000, "mr")).toBe("10,03,000");
    expect(formatNumber(1003000, "en")).toBe("10,03,000");
    expect(formatNumber(3, "mr")).toBe("3");
  });

  it("formats dates with Marathi month names but Latin digits", () => {
    const long = formatDate("2030-04-05", "mr", "long");
    expect(long).toMatch(/एप्रिल/);
    expect(long).toMatch(/5/);
    expect(long).toMatch(/2030/);
    expect(long).not.toMatch(DEVANAGARI_DIGITS);
    expect(formatDateTime("2030-04-05T08:30:00Z", "mr")).not.toMatch(DEVANAGARI_DIGITS);
  });
});

describe("dates", () => {
  it("prints document dates as DD/MM/YYYY in every language", () => {
    expect(formatDate("2030-04-05", "en")).toBe("05/04/2030");
    expect(formatDate("2030-04-05", "mr")).toBe("05/04/2030");
  });

  it("never shifts a calendar date, whatever the time zone", () => {
    expect(formatDate("2030-01-01", "en", "long")).toBe("Tuesday, 1 January 2030");
  });

  it("shows instants in India time", () => {
    // 20:00 UTC is 01:30 the next day in India.
    expect(formatDate("2030-04-05T20:00:00Z", "en")).toBe("06/04/2030");
    expect(formatDateTime("2030-04-05T20:00:00Z", "en")).toBe("06/04/2030, 1:30 am");
  });

  it("rejects unparseable dates", () => {
    expect(() => formatDate("not a date", "en")).toThrow(RangeError);
  });
});
