import type { LineCalculation } from "./calculate";
import { nonNegativePaise } from "./rounding";

export interface HsnSummaryRow {
  readonly hsnSac: string | null;
  readonly gstRateBp: number;
  readonly taxablePaise: number;
  readonly cgstPaise: number;
  readonly sgstPaise: number;
  readonly igstPaise: number;
  readonly taxPaise: number;
}

interface LineAmounts {
  hsnSac: string | null;
  gstRateBp: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
}

/**
 * Tax summary by HSN/SAC and rate, from line amounts the engine already produced.
 * Only adds them up, so the rows always total the document's taxable value and tax.
 * Ordered by HSN/SAC (blank last), then rate.
 */
export function summarizeByHsn(lines: readonly (LineCalculation | LineAmounts)[]): readonly HsnSummaryRow[] {
  const groups = new Map<string, { hsnSac: string | null; gstRateBp: number; sums: [bigint, bigint, bigint, bigint, bigint] }>();
  for (const line of lines) {
    const key = `${line.hsnSac ?? "\uffff"}|${String(line.gstRateBp).padStart(5, "0")}`;
    const group = groups.get(key) ?? { hsnSac: line.hsnSac, gstRateBp: line.gstRateBp, sums: [0n, 0n, 0n, 0n, 0n] };
    group.sums = [
      group.sums[0] + BigInt(line.taxablePaise),
      group.sums[1] + BigInt(line.cgstPaise),
      group.sums[2] + BigInt(line.sgstPaise),
      group.sums[3] + BigInt(line.igstPaise),
      group.sums[4] + BigInt(line.taxPaise),
    ];
    groups.set(key, group);
  }
  const detail = "An HSN summary amount is too large to store exactly.";
  return Object.freeze(
    [...groups.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, group]) =>
        Object.freeze({
          hsnSac: group.hsnSac,
          gstRateBp: group.gstRateBp,
          taxablePaise: nonNegativePaise(group.sums[0], detail),
          cgstPaise: nonNegativePaise(group.sums[1], detail),
          sgstPaise: nonNegativePaise(group.sums[2], detail),
          igstPaise: nonNegativePaise(group.sums[3], detail),
          taxPaise: nonNegativePaise(group.sums[4], detail),
        }),
      ),
  );
}
