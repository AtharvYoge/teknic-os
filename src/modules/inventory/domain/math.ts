import { divideRoundHalfUp, nonNegativePaise } from "@/core/money/rounding";

/**
 * Inventory quantities are milli-units and money is paise, the same integers the rest of TEKNIC OS uses.
 * Weighted average: on-hand value is integer paise. An issue takes a half-up share of that value.
 * The last unit out takes whatever value remains, so a zero balance never keeps a leftover paise.
 */

export function mulMilli(left: number, right: number): number {
  return nonNegativePaise(divideRoundHalfUp(BigInt(left) * BigInt(right), 1000n), "Quantity is too large.");
}

export function shareBasisPoints(amount: number, basisPoints: number): number {
  return nonNegativePaise(divideRoundHalfUp(BigInt(amount) * BigInt(basisPoints), 10000n), "Amount is too large.");
}

/** Quantity for `parentMilli` parents, including optional wastage in basis points. */
export function scaledQuantity(parentMilli: number, perMilli: number, wastageBp: number): number {
  const base = mulMilli(parentMilli, perMilli);
  return base + shareBasisPoints(base, wastageBp);
}

/** Paise for a quantity at a per-unit price. 1 unit = 1000 milli. */
export function extendedCost(unitCostPaise: number, quantityMilli: number): number {
  return nonNegativePaise(
    divideRoundHalfUp(BigInt(unitCostPaise) * BigInt(quantityMilli), 1000n),
    "Cost is too large.",
  );
}

/** Paise per 1.000 unit from an on-hand value. Zero when nothing is on hand. */
export function averageUnitCost(valuePaise: number, onHandMilli: number): number {
  if (onHandMilli <= 0) return 0;
  return nonNegativePaise(divideRoundHalfUp(BigInt(valuePaise) * 1000n, BigInt(onHandMilli)), "Cost is too large.");
}

/**
 * Value removed from stock for an issue.
 * Issuing the entire remainder takes the entire remaining value.
 */
export function consumeValue(onHandValue: number, onHandMilli: number, issueMilli: number): number {
  if (issueMilli <= 0 || onHandMilli <= 0 || onHandValue <= 0) return 0;
  if (issueMilli >= onHandMilli) return onHandValue;
  const share = nonNegativePaise(
    divideRoundHalfUp(BigInt(onHandValue) * BigInt(issueMilli), BigInt(onHandMilli)),
    "Cost is too large.",
  );
  return Math.min(share, onHandValue);
}

/**
 * Material cost assigned to a partial completion.
 * The last remaining machines receive whatever cost has not yet been assigned.
 */
export function allocateCompletionCost(unallocatedPaise: number, thisMilli: number, remainingMilli: number): number {
  if (thisMilli <= 0 || remainingMilli <= 0 || thisMilli > remainingMilli) {
    throw new Error("Completion quantity is outside the remaining order.");
  }
  if (thisMilli === remainingMilli) return unallocatedPaise;
  return nonNegativePaise(
    divideRoundHalfUp(BigInt(unallocatedPaise) * BigInt(thisMilli), BigInt(remainingMilli)),
    "Cost is too large.",
  );
}

export function suggestOrder(needMilli: number, moqMilli: number, multipleMilli: number): number {
  if (needMilli <= 0) return 0;
  let quantity = Math.max(needMilli, moqMilli);
  if (multipleMilli > 0) {
    const units = (BigInt(quantity) + BigInt(multipleMilli) - 1n) / BigInt(multipleMilli);
    quantity = nonNegativePaise(units * BigInt(multipleMilli), "Order quantity is too large.");
  }
  return quantity;
}

export function availableQuantity(onHandMilli: number, reservedMilli: number): number {
  return Math.max(0, onHandMilli - reservedMilli);
}

/** Shortage against unreserved stock. Incoming stock is not treated as available. */
export function manufacturingShortage(uncoveredMilli: number, availableMilli: number): number {
  return Math.max(0, uncoveredMilli - availableMilli);
}

/**
 * Purchase quantity before order multiples.
 * Covers uncovered manufacturing demand and restores the unreserved target, after incoming orders.
 */
export function netPurchaseNeed(
  uncoveredMilli: number,
  targetMilli: number,
  availableMilli: number,
  incomingMilli: number,
): number {
  return Math.max(0, uncoveredMilli + targetMilli - availableMilli - incomingMilli);
}
