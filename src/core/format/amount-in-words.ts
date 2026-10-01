import type { Language } from "@/i18n/languages";

/**
 * Amount in words, Indian system (thousand, lakh, crore), from integer paise.
 *
 * It only spells a number it is given. Callers pass the stored grand total from the calculation
 * result; this module never computes an amount.
 *
 * English: 100300000 → "Rupees Ten Lakh Three Thousand Only".
 * Marathi: 100300000 → "दहा लाख तीन हजार रुपये फक्त".
 */

const EN_ONES = [
  "Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const EN_TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

/** 0–99 in Marathi. The words are irregular, so each is listed. */
const MR_UPTO_99 = [
  "शून्य", "एक", "दोन", "तीन", "चार", "पाच", "सहा", "सात", "आठ", "नऊ",
  "दहा", "अकरा", "बारा", "तेरा", "चौदा", "पंधरा", "सोळा", "सतरा", "अठरा", "एकोणीस",
  "वीस", "एकवीस", "बावीस", "तेवीस", "चोवीस", "पंचवीस", "सव्वीस", "सत्तावीस", "अठ्ठावीस", "एकोणतीस",
  "तीस", "एकतीस", "बत्तीस", "तेहेतीस", "चौतीस", "पस्तीस", "छत्तीस", "सदतीस", "अडतीस", "एकोणचाळीस",
  "चाळीस", "एक्केचाळीस", "बेचाळीस", "त्रेचाळीस", "चव्वेचाळीस", "पंचेचाळीस", "सेहेचाळीस", "सत्तेचाळीस", "अठ्ठेचाळीस", "एकोणपन्नास",
  "पन्नास", "एक्कावन्न", "बावन्न", "त्रेपन्न", "चोपन्न", "पंचावन्न", "छप्पन्न", "सत्तावन्न", "अठ्ठावन्न", "एकोणसाठ",
  "साठ", "एकसष्ट", "बासष्ट", "त्रेसष्ट", "चौसष्ट", "पासष्ट", "सहासष्ट", "सदुसष्ट", "अडुसष्ट", "एकोणसत्तर",
  "सत्तर", "एकाहत्तर", "बाहत्तर", "त्र्याहत्तर", "चौऱ्याहत्तर", "पंच्याहत्तर", "शहात्तर", "सत्याहत्तर", "अठ्ठ्याहत्तर", "एकोणऐंशी",
  "ऐंशी", "एक्क्याऐंशी", "ब्याऐंशी", "त्र्याऐंशी", "चौऱ्याऐंशी", "पंच्याऐंशी", "शहाऐंशी", "सत्त्याऐंशी", "अठ्ठ्याऐंशी", "एकोणनव्वद",
  "नव्वद", "एक्क्याण्णव", "ब्याण्णव", "त्र्याण्णव", "चौऱ्याण्णव", "पंच्याण्णव", "शहाण्णव", "सत्त्याण्णव", "अठ्ठ्याण्णव", "नव्व्याण्णव",
];
const MR_HUNDREDS = ["", "एकशे", "दोनशे", "तीनशे", "चारशे", "पाचशे", "सहाशे", "सातशे", "आठशे", "नऊशे"];

function word(list: readonly string[], index: number): string {
  const value = list[index];
  if (value === undefined) throw new RangeError(`No word for ${String(index)}`);
  return value;
}

function english(n: number): string[] {
  if (n === 0) return [];
  if (n < 20) return [word(EN_ONES, n)];
  if (n < 100) return [word(EN_TENS, Math.trunc(n / 10)), ...english(n % 10)];
  if (n < 1000) return [word(EN_ONES, Math.trunc(n / 100)), "Hundred", ...english(n % 100)];
  if (n < 100_000) return [...english(Math.trunc(n / 1000)), "Thousand", ...english(n % 1000)];
  if (n < 10_000_000) return [...english(Math.trunc(n / 100_000)), "Lakh", ...english(n % 100_000)];
  return [...english(Math.trunc(n / 10_000_000)), "Crore", ...english(n % 10_000_000)];
}

function marathi(n: number): string[] {
  if (n === 0) return [];
  if (n < 100) return [word(MR_UPTO_99, n)];
  if (n < 1000) {
    const rest = n % 100;
    if (Math.trunc(n / 100) === 1 && rest === 0) return ["शंभर"];
    return [word(MR_HUNDREDS, Math.trunc(n / 100)), ...marathi(rest)];
  }
  if (n < 100_000) return [...marathi(Math.trunc(n / 1000)), "हजार", ...marathi(n % 1000)];
  if (n < 10_000_000) return [...marathi(Math.trunc(n / 100_000)), "लाख", ...marathi(n % 100_000)];
  return [...marathi(Math.trunc(n / 10_000_000)), "कोटी", ...marathi(n % 10_000_000)];
}

export function amountInWords(paise: number, language: Language): string {
  if (!Number.isSafeInteger(paise) || paise < 0) {
    throw new RangeError(`Amount in words needs non-negative integer paise, got ${String(paise)}`);
  }
  const rupees = Math.trunc(paise / 100);
  const fraction = paise % 100;
  if (language === "mr") {
    const rupeeWords = rupees === 0 ? word(MR_UPTO_99, 0) : marathi(rupees).join(" ");
    const paiseWords = fraction === 0 ? "" : ` आणि ${marathi(fraction).join(" ")} पैसे`;
    return `${rupeeWords} रुपये${paiseWords} फक्त`;
  }
  const rupeeWords = rupees === 0 ? "Zero" : english(rupees).join(" ");
  const paiseWords = fraction === 0 ? "" : ` and ${english(fraction).join(" ")} Paise`;
  return `Rupees ${rupeeWords}${paiseWords} Only`;
}
