import type { HistoricalClassification } from "../domain/model";

export interface Classification {
  kind: HistoricalClassification;
  confidence: number;
}

const RULES: readonly { kind: Exclude<HistoricalClassification, "UNKNOWN" | "OTHER">; needles: readonly string[] }[] = [
  { kind: "PROFORMA_INVOICE", needles: ["proforma", "प्रोफॉर्मा"] },
  { kind: "TAX_INVOICE", needles: ["tax invoice", "कर बीजक"] },
  { kind: "QUOTATION", needles: ["quotation", "कोटेशन"] },
  { kind: "PURCHASE_ORDER", needles: ["purchase order", "खरेदी आदेश"] },
];

/** Keyword classification. Two competing types stay UNKNOWN instead of a forced pick. */
export function classifyDocument(filename: string, text: string): Classification {
  const haystack = `${filename}\n${text}`.normalize("NFC").toLowerCase();
  const hits = RULES.filter((rule) => rule.needles.some((needle) => haystack.includes(needle)));
  if (hits.length > 1) return { kind: "UNKNOWN", confidence: 4000 };
  const hit = hits[0];
  if (!hit) {
    if (haystack.includes("invoice")) return { kind: "TAX_INVOICE", confidence: 7500 };
    if (haystack.includes("other") || haystack.includes("इतर")) return { kind: "OTHER", confidence: 8000 };
    return { kind: "UNKNOWN", confidence: 0 };
  }
  const filenameHit = hit.needles.some((needle) => filename.toLowerCase().includes(needle));
  return { kind: hit.kind, confidence: filenameHit ? 9700 : 9200 };
}
