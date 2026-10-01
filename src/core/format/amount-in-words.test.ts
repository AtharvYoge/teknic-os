import { describe, expect, it } from "vitest";
import { amountInWords } from "./amount-in-words";

describe("amount in words (Indian system)", () => {
  it.each([
    [100_300_000, "Rupees Ten Lakh Three Thousand Only"],
    [15_300_000, "Rupees One Lakh Fifty Three Thousand Only"],
    [60_300_000, "Rupees Six Lakh Three Thousand Only"],
    [0, "Rupees Zero Only"],
    [100, "Rupees One Only"],
    [1_150, "Rupees Eleven and Fifty Paise Only"],
    [10_000_000_000, "Rupees Ten Crore Only"],
    [12_345_678_901, "Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine and One Paise Only"],
  ])("English %i paise", (paise, words) => {
    expect(amountInWords(paise, "en")).toBe(words);
  });

  it.each([
    [100_300_000, "दहा लाख तीन हजार रुपये फक्त"],
    [15_300_000, "एक लाख त्रेपन्न हजार रुपये फक्त"],
    [10_000, "शंभर रुपये फक्त"],
    [25_000, "दोनशे पन्नास रुपये फक्त"],
    [0, "शून्य रुपये फक्त"],
    [1_150, "अकरा रुपये आणि पन्नास पैसे फक्त"],
    [10_000_000_000, "दहा कोटी रुपये फक्त"],
  ])("Marathi %i paise", (paise, words) => {
    expect(amountInWords(paise, "mr")).toBe(words);
  });

  it("refuses a negative or fractional amount", () => {
    expect(() => amountInWords(-1, "en")).toThrow(RangeError);
    expect(() => amountInWords(1.5, "en")).toThrow(RangeError);
  });
});
