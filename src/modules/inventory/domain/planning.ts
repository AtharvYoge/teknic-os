import { scaledQuantity } from "./math";

export type ConsumeMode = "CONSUME" | "EXPLODE";

export interface BomComponent {
  itemId: string;
  quantityMilli: number;
  wastageBp: number;
  consumeMode: ConsumeMode;
}

/**
 * Explodes a bill of materials.
 * CONSUME counts that item only. EXPLODE walks the child's active bill and does not also count the parent.
 * A component is never counted both as a stocked subassembly and as its children.
 */
export function explodeRequirements(
  rootItemId: string,
  orderMilli: number,
  linesOf: (itemId: string) => readonly BomComponent[] | null,
): Map<string, number> {
  const totals = new Map<string, number>();

  function add(itemId: string, quantityMilli: number): void {
    totals.set(itemId, (totals.get(itemId) ?? 0) + quantityMilli);
  }

  function walk(itemId: string, multiplierMilli: number, stack: readonly string[]): void {
    if (stack.includes(itemId)) {
      throw new Error(`cycle:${itemId}`);
    }
    const lines = linesOf(itemId);
    if (!lines) throw new Error(`missing:${itemId}`);
    const next = [...stack, itemId];
    for (const line of lines) {
      if (line.itemId === itemId) throw new Error(`cycle:${itemId}`);
      const quantity = scaledQuantity(multiplierMilli, line.quantityMilli, line.wastageBp);
      if (line.consumeMode === "EXPLODE") walk(line.itemId, quantity, next);
      else add(line.itemId, quantity);
    }
  }

  walk(rootItemId, orderMilli, []);
  return totals;
}

export function canTransition(from: string, to: string, allowed: Readonly<Record<string, readonly string[]>>): boolean {
  return (allowed[from] ?? []).includes(to);
}
