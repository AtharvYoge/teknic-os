const HISTORICAL_WORDS = [
  "historical",
  "history",
  "quoted",
  "quotation",
  "previous",
  "before",
  "earlier",
  "last time",
  "ऐतिहासिक",
  "आधी",
  "जुनी",
  "जुन्या",
  "कोट",
];

const CURRENT_WORDS = ["current", "approved", "today", "master", "सध्या", "मंजूर"];

const RANK: Record<string, number> = {
  VERIFIED: 0,
  REVIEW_REQUIRED: 1,
  IMPORTED: 2,
  REJECTED: 3,
};

/** How a price question should be answered. This does not read or write business data. */
export function priceIntent(text: string): "current" | "historical" | "ambiguous" {
  const folded = text.toLowerCase();
  const historical = HISTORICAL_WORDS.some((word) => folded.includes(word));
  const current = CURRENT_WORDS.some((word) => folded.includes(word));
  if (historical && !current) return "historical";
  if (current && !historical) return "current";
  return "ambiguous";
}

/** Verified evidence first. Rejected evidence stays out unless the caller asked to inspect it. */
export function selectEvidence<T extends { evidenceStatus: string }>(rows: readonly T[], includeRejected: boolean): T[] {
  const visible = includeRejected ? [...rows] : rows.filter((row) => row.evidenceStatus !== "REJECTED");
  return visible.sort((left, right) => (RANK[left.evidenceStatus] ?? 9) - (RANK[right.evidenceStatus] ?? 9));
}

function compact(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

function sameText(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** Basis points for a printed rate such as 12% or 18. Returns null when the text is not a rate. */
export function printedRateBp(value: string): number | null {
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?\s*%?$/.exec(value.trim());
  if (!match) return null;
  const whole = Number(match[1] ?? "0");
  const fraction = Number((match[2] ?? "").padEnd(2, "0") || "0");
  if (!Number.isInteger(whole) || !Number.isInteger(fraction)) return null;
  return whole * 100 + fraction;
}

export interface DiscrepancyInput {
  historicalGstin: string | null;
  currentGstin: string | null;
  historicalAddress: string | null;
  currentAddress: string | null;
  historicalDescription: string | null;
  currentDescription: string | null;
  historicalPricePaise: number | null;
  currentPricePaise: number | null;
  historicalTax: string | null;
  currentTaxBp: number | null;
}

/** Names the facts that differ. It does not choose a winner and it does not write either side. */
export function masterDiscrepancy(input: DiscrepancyInput): string | null {
  const codes: string[] = [];
  if (input.historicalGstin && input.currentGstin && compact(input.historicalGstin) !== compact(input.currentGstin)) codes.push("gstin");
  if (input.historicalAddress && input.currentAddress && !sameText(input.historicalAddress, input.currentAddress)) codes.push("address");
  if (input.historicalDescription && input.currentDescription && !sameText(input.historicalDescription, input.currentDescription)) {
    codes.push("description");
  }
  if (input.historicalPricePaise !== null && input.currentPricePaise !== null && input.historicalPricePaise !== input.currentPricePaise) {
    codes.push("price");
  }
  const historicalTax = input.historicalTax ? printedRateBp(input.historicalTax) : null;
  if (historicalTax !== null && input.currentTaxBp !== null && historicalTax !== input.currentTaxBp) codes.push("tax");
  return codes.length === 0 ? null : codes.join(",");
}
